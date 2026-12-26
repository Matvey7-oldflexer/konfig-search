"""Reconciles Cloudflare D1 / SQLite migration history and missing schema effects (K18).

Compares an existing database (local SQLite, Wrangler local D1, or remote D1) against a
cleanly migrated reference schema (`migrations/0001..0010`), computes only missing DDL/index
changes without failing on duplicate columns, verifies all effects of each migration file,
and only then records reconciled entries in `d1_migrations`.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.d1_budget import D1BudgetExceededError, D1DailyBudget, abort_on_budget  # noqa: E402

MIGRATIONS_DIR = ROOT / "migrations"
TRANSIENT_NET_ERROR_MARKERS = (
    "fetch failed",
    "econnreset",
    "socket disconnected",
    "etimedout",
    "eai_again",
    "connectivity issue",
    "enotfound",
    "econnrefused",
    "undici",
    "502 bad gateway",
    "503 service unavailable",
    "504 gateway timeout",
)


def is_transient_network_error(text: str) -> bool:
    """Returns True when stdout/stderr indicates a transient network/TLS failure."""
    low = (text or "").lower()
    return any(marker in low for marker in TRANSIENT_NET_ERROR_MARKERS)


def is_internal_shadow_table(name: str) -> bool:
    """Returns True for Cloudflare internal or FTS5 shadow tables skipped by PRAGMA inspection."""
    return name.startswith("_cf_") or name.startswith("catalog_fts_")


def parse_wrangler_json(raw: str) -> Any:
    """Parses JSON from wrangler stdout, stripping leading/trailing non-JSON banner lines."""
    text = (raw or "").strip()
    if not text:
        return []
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        decoder = json.JSONDecoder()
        for idx, ch in enumerate(text):
            if ch in "[{":
                try:
                    parsed, _end = decoder.raw_decode(text, idx)
                    return parsed
                except json.JSONDecodeError:
                    continue
        raise


def list_migration_files() -> list[Path]:
    return sorted(MIGRATIONS_DIR.glob("[0-9][0-9][0-9][0-9]_*.sql"))


def strip_sql_comments(sql: str) -> str:
    lines = []
    for line in sql.splitlines():
        if line.strip().startswith("--"):
            continue
        lines.append(line)
    return "\n".join(lines)


def parse_migration_expectations(mig_path: Path) -> dict[str, Any]:
    text = strip_sql_comments(mig_path.read_text(encoding="utf-8"))
    tables: list[str] = []
    virtual_tables: list[str] = []
    columns: list[tuple[str, str]] = []
    create_indexes: list[tuple[str, str]] = []
    drop_indexes: list[str] = []

    for m in re.finditer(r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)", text, re.I):
        tables.append(m.group(1))
    for m in re.finditer(r"CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)", text, re.I):
        virtual_tables.append(m.group(1))
    for m in re.finditer(
        r"ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+ADD\s+COLUMN\s+([a-zA-Z0-9_]+)\s+([^;]+);",
        text,
        re.I,
    ):
        columns.append((m.group(1), m.group(2)))
    for m in re.finditer(
        r"(CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+ON\s+[^;]+;)",
        text,
        re.I | re.S,
    ):
        create_indexes.append((m.group(2), m.group(1).strip()))
    for m in re.finditer(r"DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_]+)", text, re.I):
        drop_indexes.append(m.group(1))

    return {
        "name": mig_path.name,
        "tables": tables,
        "virtual_tables": virtual_tables,
        "columns": columns,
        "create_indexes": create_indexes,
        "drop_indexes": drop_indexes,
        "raw": text,
    }


def extract_statements(sql: str) -> list[str]:
    stmts: list[str] = []
    buf: list[str] = []
    in_str = False
    i = 0
    s = strip_sql_comments(sql)
    while i < len(s):
        ch = s[i]
        buf.append(ch)
        if ch == "'":
            if i + 1 < len(s) and s[i + 1] == "'":
                buf.append("'")
                i += 1
            else:
                in_str = not in_str
        elif ch == ";" and not in_str:
            stmt = "".join(buf).strip()
            if stmt and stmt != ";":
                stmts.append(stmt)
            buf = []
        i += 1
    rem = "".join(buf).strip()
    if rem:
        stmts.append(rem + ";")
    return stmts


def build_reference_schema_db() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    for mf in list_migration_files():
        if mf.name == "0002_seed_catalog.sql":
            # Schema only; skip data rows to keep reference build fast
            continue
        conn.executescript(mf.read_text(encoding="utf-8"))
    return conn


def norm_index_sql(sql: str) -> str:
    s = " ".join(sql.rstrip(";").split())
    s = re.sub(r"\bIF\s+NOT\s+EXISTS\s+", "", s, flags=re.I)
    return s.strip()


def inspect_sqlite_schema(conn: sqlite3.Connection) -> dict[str, Any]:
    tables: dict[str, set[str]] = {}
    indexes: dict[str, str] = {}
    for row in conn.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall():
        typ, name, sql = row[0], row[1], row[2] or ""
        if typ == "table":
            if is_internal_shadow_table(name):
                continue
            cols = {c[1] for c in conn.execute(f'PRAGMA table_info("{name}")').fetchall()}
            tables[name] = cols
        elif typ == "index":
            if name.startswith("_cf_"):
                continue
            indexes[name] = norm_index_sql(sql)
    recorded: list[str] = []
    if "d1_migrations" in tables:
        recorded = [r[0] for r in conn.execute("SELECT name FROM d1_migrations ORDER BY id ASC").fetchall()]
    return {"tables": tables, "indexes": indexes, "recorded_migrations": recorded}


def wrangler_cmd_prefix() -> list[str]:
    wrangler_js = ROOT / "node_modules" / "wrangler" / "bin" / "wrangler.js"
    retry_preload = ROOT / "scripts" / "cf-fetch-retry.cjs"
    if wrangler_js.exists():
        cmd = ["node"]
        if retry_preload.exists():
            cmd.extend(["--require", str(retry_preload)])
        cmd.append(str(wrangler_js))
        return cmd
    npx = "npx.cmd" if os.name == "nt" else "npx"
    return [npx, "wrangler"]


def wrangler_query_json(sql: str, *, local: bool, remote: bool) -> list[dict[str, Any]]:
    cmd = [*wrangler_cmd_prefix(), "d1", "execute", "konfig-db"]
    if remote:
        cmd.append("--remote")
    else:
        cmd.append("--local")
    cmd.extend(["--command", sql, "--json"])
    run_env = {**os.environ, "WRANGLER_SEND_METRICS": "false"}
    max_attempts = 6 if remote else 1
    proc: subprocess.CompletedProcess[str] | None = None
    for attempt in range(1, max_attempts + 1):
        proc = subprocess.run(cmd, cwd=str(ROOT), env=run_env, capture_output=True, text=True, encoding="utf-8")
        if proc.returncode == 0:
            break
        err_text = (proc.stderr or "") + "\n" + (proc.stdout or "")
        if remote and attempt < max_attempts and is_transient_network_error(err_text):
            delay = min(attempt * 1.5, 5.0)
            print(
                f"Transient Wrangler network error ({attempt}/{max_attempts}); retrying in {delay:.1f}s...",
                file=sys.stderr,
                flush=True,
            )
            time.sleep(delay)
            continue
        raise RuntimeError(f"wrangler command failed: {proc.stderr or proc.stdout}")
    assert proc is not None
    payload = parse_wrangler_json(proc.stdout)
    if isinstance(payload, list) and payload:
        return payload[0].get("results", [])
    if isinstance(payload, dict):
        return payload.get("results", [])
    return []


def wrangler_exec_file(sql_file: Path, *, local: bool, remote: bool) -> int:
    """Executes an SQL file via wrangler and returns total D1 meta.rows_written."""
    cmd = [*wrangler_cmd_prefix(), "d1", "execute", "konfig-db"]
    if remote:
        cmd.append("--remote")
    else:
        cmd.append("--local")
    cmd.extend(["--file", str(sql_file)])
    if remote:
        cmd.append("-y")
    cmd.append("--json")
    run_env = {**os.environ, "WRANGLER_SEND_METRICS": "false"}
    max_attempts = 6 if remote else 1
    proc: subprocess.CompletedProcess[str] | None = None
    for attempt in range(1, max_attempts + 1):
        proc = subprocess.run(cmd, cwd=str(ROOT), env=run_env, capture_output=True, text=True, encoding="utf-8")
        if proc.returncode == 0:
            break
        err_text = (proc.stderr or "") + "\n" + (proc.stdout or "")
        if remote and attempt < max_attempts and is_transient_network_error(err_text):
            delay = min(attempt * 1.5, 5.0)
            print(
                f"Transient Wrangler file exec network error ({attempt}/{max_attempts}); retrying in {delay:.1f}s...",
                file=sys.stderr,
                flush=True,
            )
            time.sleep(delay)
            continue
        raise RuntimeError(f"wrangler file exec failed: {proc.stderr or proc.stdout}")
    assert proc is not None
    payload = parse_wrangler_json(proc.stdout)
    items = payload if isinstance(payload, list) else ([payload] if isinstance(payload, dict) else [])
    total_written = 0
    for item in items:
        if isinstance(item, dict):
            meta = item.get("meta")
            if isinstance(meta, dict):
                total_written += int(meta.get("rows_written") or 0)
    return total_written


def inspect_wrangler_schema(*, local: bool, remote: bool) -> dict[str, Any]:
    master = wrangler_query_json(
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%';",
        local=local,
        remote=remote,
    )
    tables: dict[str, set[str]] = {}
    indexes: dict[str, str] = {}
    table_names: list[str] = []
    for row in master:
        typ = row.get("type")
        name = str(row.get("name") or "")
        sql = str(row.get("sql") or "")
        if typ == "table" and name:
            if is_internal_shadow_table(name):
                continue
            table_names.append(name)
            tables[name] = set()
        elif typ == "index" and name:
            if name.startswith("_cf_"):
                continue
            indexes[name] = norm_index_sql(sql)

    if table_names:
        bulk_ok = False
        try:
            col_rows = wrangler_query_json(
                "SELECT m.name AS table_name, p.name AS col_name "
                "FROM sqlite_master m JOIN pragma_table_info(m.name) p "
                "WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' "
                "AND m.name NOT LIKE '_cf_%' AND m.name NOT LIKE 'catalog_fts_%';",
                local=local,
                remote=remote,
            )
            for cr in col_rows:
                tname = str(cr.get("table_name") or "")
                cname = str(cr.get("col_name") or "")
                if tname in tables and cname:
                    tables[tname].add(cname)
            bulk_ok = True
        except RuntimeError as exc:
            if is_transient_network_error(str(exc)):
                raise
        if not bulk_ok:
            for tname in table_names:
                cols_rows = wrangler_query_json(f'PRAGMA table_info("{tname}");', local=local, remote=remote)
                tables[tname] = {str(c.get("name")) for c in cols_rows if c.get("name")}
    recorded: list[str] = []
    if "d1_migrations" in tables:
        mrows = wrangler_query_json("SELECT name FROM d1_migrations ORDER BY id ASC;", local=local, remote=remote)
        recorded = [str(r.get("name")) for r in mrows if r.get("name")]
    return {"tables": tables, "indexes": indexes, "recorded_migrations": recorded}


def plan_reconciliation(actual: dict[str, Any], ref: dict[str, Any]) -> dict[str, Any]:
    tables: dict[str, set[str]] = {k: set(v) for k, v in actual["tables"].items()}
    indexes: dict[str, str] = dict(actual["indexes"])
    recorded = set(actual["recorded_migrations"])

    # Determine indexes that MUST exist at the end (from reference schema)
    ref_indexes = ref["indexes"]
    ref_tables = ref["tables"]

    stmts: list[str] = []
    if "d1_migrations" not in tables:
        stmts.append(
            "CREATE TABLE IF NOT EXISTS d1_migrations ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "name TEXT UNIQUE, "
            "applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);"
        )
        tables["d1_migrations"] = {"id", "name", "applied_at"}

    # Walk migrations in order and check / fix each one's effects safely
    migs = list_migration_files()
    all_dropped_later: set[str] = set()
    parsed_migs = [parse_migration_expectations(mf) for mf in migs]
    for pm in parsed_migs:
        all_dropped_later.update(pm["drop_indexes"])

    # Only keep index drops for legacy indexes no longer in reference schema
    stale_drops = [
        idx
        for idx in sorted(indexes)
        if idx not in ref_indexes
        and not idx.startswith("sqlite_")
        and not idx.startswith("_cf_")
        and idx != "idx_admin_devices_hash"
        and idx in all_dropped_later
    ]
    for idx in stale_drops:
        stmts.append(f"DROP INDEX IF EXISTS {idx};")
        indexes.pop(idx, None)

    migrations_to_record: list[str] = []
    for mf, pm in zip(migs, parsed_migs):
        if mf.name == "0002_seed_catalog.sql":
            # Never re-run seed catalog onto an existing populated DB; record if catalog_items exists & has rows
            if mf.name not in recorded and "catalog_items" in tables:
                migrations_to_record.append(mf.name)
            continue

        file_stmts = extract_statements(mf.read_text(encoding="utf-8"))
        # Apply only missing structural statements from this migration
        for st in file_stmts:
            m_tbl = re.match(r"^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)", st, re.I)
            m_vtbl = re.match(r"^CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)", st, re.I)
            m_col = re.match(r"^ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+ADD\s+COLUMN\s+([a-zA-Z0-9_]+)\s+", st, re.I)
            m_idx = re.match(r"^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+ON\s+", st, re.I)
            m_drop = re.match(r"^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_]+)", st, re.I)

            if m_tbl:
                tname = m_tbl.group(1)
                if tname not in tables:
                    stmts.append(st)
                    tables[tname] = set(ref_tables.get(tname, set()))
            elif m_vtbl:
                tname = m_vtbl.group(1)
                if tname not in tables:
                    stmts.append(st)
                    tables[tname] = set(ref_tables.get(tname, set()))
            elif m_col:
                tname, cname = m_col.group(1), m_col.group(2)
                if tname in tables and cname not in tables[tname]:
                    stmts.append(st)
                    tables[tname].add(cname)
            elif m_idx:
                iname = m_idx.group(1)
                if iname in ref_indexes:
                    stmt_norm = norm_index_sql(st)
                    # Only emit when this migration holds the final definition (not superseded by a later DROP/CREATE)
                    if stmt_norm == ref_indexes[iname] and indexes.get(iname) != ref_indexes[iname]:
                        if iname in indexes:
                            stmts.append(f"DROP INDEX IF EXISTS {iname};")
                        stmts.append(st)
                        indexes[iname] = ref_indexes[iname]
            elif m_drop:
                iname = m_drop.group(1)
                # Only drop if not recreated to final ref state, or if current definition is obsolete
                if iname in indexes and indexes[iname] != ref_indexes.get(iname, ""):
                    stmts.append(st)
                    indexes.pop(iname, None)
            elif mf.name in ("0009_audit_hardening.sql", "0010_bootstrap_materialized.sql"):
                # Safe conditional DML from 0009/0010 (both have WHERE guards for 0 writes when unneeded)
                if mf.name not in recorded:
                    stmts.append(st)

        # After verifying/planning all effects of this migration, record it if missing
        if mf.name not in recorded:
            migrations_to_record.append(mf.name)

    for mname in migrations_to_record:
        safe = mname.replace("'", "''")
        stmts.append(f"INSERT OR IGNORE INTO d1_migrations (name) VALUES ('{safe}');")

    missing_tables = sorted(t for t in ref_tables if t not in tables and not t.startswith("catalog_fts_"))
    missing_cols = {
        t: sorted(c for c in cols if c not in tables.get(t, set()))
        for t, cols in ref_tables.items()
        if not t.startswith("catalog_fts_")
    }
    missing_cols = {k: v for k, v in missing_cols.items() if v}
    missing_idx = sorted(i for i in ref_indexes if i not in indexes)
    extra_idx = sorted(i for i in indexes if i not in ref_indexes and not i.startswith("sqlite_") and not i.startswith("_cf_"))

    return {
        "statements": stmts,
        "migrations_to_record": migrations_to_record,
        "remaining_diff": {
            "missing_tables": missing_tables,
            "missing_columns": missing_cols,
            "missing_indexes": missing_idx,
            "extra_indexes": extra_idx,
        },
    }


def find_local_wrangler_sqlite() -> Path | None:
    d1_dir = ROOT / ".wrangler" / "state" / "v3" / "d1" / "miniflare-D1DatabaseObject"
    if not d1_dir.exists():
        return None
    candidates = [
        p for p in d1_dir.glob("*.sqlite")
        if p.name != "metadata.sqlite"
    ]
    if not candidates:
        return None
    # Pick the largest sqlite file (the active D1 database)
    candidates.sort(key=lambda p: p.stat().st_size, reverse=True)
    return candidates[0]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sqlite", type=Path, help="Path to SQLite file to reconcile")
    ap.add_argument("--local", action="store_true", help="Reconcile local Wrangler D1 (konfig-db)")
    ap.add_argument("--remote", action="store_true", help="Reconcile remote Cloudflare D1 (dry-run unless --apply)")
    ap.add_argument("--apply", action="store_true", help="Actually execute planned SQL")
    args = ap.parse_args()

    if not (args.sqlite or args.local or args.remote):
        ap.error("Specify one of --sqlite, --local, or --remote")

    ref_conn = build_reference_schema_db()
    ref_schema = inspect_sqlite_schema(ref_conn)

    sqlite_target = args.sqlite
    if args.local and not sqlite_target:
        sqlite_target = find_local_wrangler_sqlite()

    if sqlite_target:
        conn = sqlite3.connect(str(sqlite_target))
        actual = inspect_sqlite_schema(conn)
        plan = plan_reconciliation(actual, ref_schema)
        print(json.dumps({
            "target": str(sqlite_target),
            "recorded_before": actual["recorded_migrations"],
            "plan_count": len(plan["statements"]),
            **plan,
        }, ensure_ascii=False, indent=2))
        if args.apply and plan["statements"]:
            conn.executescript("\n".join(plan["statements"]))
            conn.commit()
            after = inspect_sqlite_schema(conn)
            after_plan = plan_reconciliation(after, ref_schema)
            print("Applied. Post-check remaining statements:", len(after_plan["statements"]))
            if after_plan["statements"]:
                conn.close()
                return 1
        conn.close()
        return 0

    actual = inspect_wrangler_schema(local=not args.remote, remote=args.remote)
    plan = plan_reconciliation(actual, ref_schema)
    print(
        json.dumps(
            {
                "target": "remote" if args.remote else "local",
                "recorded_before": actual["recorded_migrations"],
                "plan_count": len(plan["statements"]),
                "migrations_to_record": plan["migrations_to_record"],
                "remaining_diff_after_plan": plan["remaining_diff"],
                "statements": plan["statements"],
            },
            ensure_ascii=False,
            indent=2,
        )
    )

    if args.apply and plan["statements"]:
        if args.remote and os.environ.get("KONFIG_CONFIRM_REMOTE_MIGRATE") != "1":
            print("Refusing remote apply without KONFIG_CONFIRM_REMOTE_MIGRATE=1", file=sys.stderr)
            return 2
        budget = D1DailyBudget() if args.remote else None
        if budget is not None:
            estimated_rows = max(len(plan["statements"]) * 10, 50)
            try:
                budget.check_can_write(estimated_rows)
            except D1BudgetExceededError as exc:
                abort_on_budget(exc)
        with tempfile.NamedTemporaryFile("w", suffix=".sql", delete=False, encoding="utf-8") as tf:
            tf.write("\n".join(plan["statements"]) + "\n")
            tmp_path = Path(tf.name)
        try:
            rows_written = wrangler_exec_file(tmp_path, local=not args.remote, remote=args.remote)
        finally:
            tmp_path.unlink(missing_ok=True)
        if budget is not None:
            budget.record("reconcile_d1_migrations", rows_written, batch="remote_reconcile")
        after = inspect_wrangler_schema(local=not args.remote, remote=args.remote)
        after_plan = plan_reconciliation(after, ref_schema)
        print("Applied! Rows written:", rows_written)
        print("Recorded migrations now:", after["recorded_migrations"])
        print("Post-check remaining statements:", len(after_plan["statements"]))
        if after_plan["statements"]:
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
