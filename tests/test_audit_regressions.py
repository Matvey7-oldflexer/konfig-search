"""Cross-module audit regression tests (K01, K11, K18, K19, K20, K24, K25, K30)."""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.live_stores import RawStoreListing, select_best_canonical_model, validate_canonical_specs, _normalize_match_title
from engine.price_stats import compute_weighted_median_90d
from scripts.d1_budget import D1BudgetExceededError, D1DailyBudget
from scripts.generate_static_snapshot import build_snapshot
from scripts.reconcile_d1_migrations import (
    build_reference_schema_db,
    inspect_sqlite_schema,
    is_transient_network_error,
    parse_wrangler_json,
    plan_reconciliation,
    wrangler_query_json,
)
from scripts.verify_d1_integrity import (
    _clean_dots,
    _offer_winner_key,
    audit_sqlite_integrity,
    build_surgical_repair_sql,
    load_canonical_models,
    repair_remote_d1_integrity,
    repair_sqlite_integrity,
)
from scripts.verify_fresh_db import verify_fresh_db

FIXTURE_PATH = ROOT / "tests" / "fixtures" / "audit_catalog_fixture.json"


class TestAuditRegressionsPy(unittest.TestCase):
    def test_fixture_canonical_matching_and_k01_specs(self) -> None:
        fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
        hw = json.loads((ROOT / "data" / "hardware_catalog.json").read_text(encoding="utf-8"))
        canon_by_id = {c["id"]: c for c in hw["components"]}
        canon_by_cat: dict[str, list[dict]] = {}
        for c in hw["components"]:
            canon_by_cat.setdefault(c["category"], []).append(c)

        for row in fixture["sample_listings"]:
            model = canon_by_id[row["target_model_id"]]
            cat = model["category"]
            norm_t = _normalize_match_title(cat, row["raw_title"])
            spec_ok = validate_canonical_specs(cat, norm_t, model)
            if row["expected_canonical"]:
                self.assertTrue(spec_ok, f"Expected valid canonical spec for {row['id']}")
                picked = select_best_canonical_model(
                    RawStoreListing(
                        store_id=row["store_id"],
                        store_name=row["store_id"].upper(),
                        category=cat,
                        raw_title=row["raw_title"],
                        price=row["price"],
                        in_stock=True,
                        url=row["url"],
                    ),
                    canon_by_cat[cat],
                )
                self.assertIsNotNone(picked, f"Expected canonical match for {row['id']}")
            else:
                # Bad sample must NEVER match its target canonical model
                picked = select_best_canonical_model(
                    RawStoreListing(
                        store_id=row["store_id"],
                        store_name=row["store_id"].upper(),
                        category=cat,
                        raw_title=row["raw_title"],
                        price=row["price"],
                        in_stock=True,
                        url=row["url"],
                    ),
                    [model],
                )
                self.assertIsNone(picked, f"Bad listing {row['id']} falsely matched {model['id']}")

    def test_k11_weighted_median_90d_time_weighting(self) -> None:
        # 80 days at 12000 RUB, then 10 days at 9000 RUB -> weighted median must be 12000
        pts = [
            {"day_key": "2026-09-20", "min_price": 12000},
            {"day_key": "2026-12-09", "min_price": 9000},
        ]
        res = compute_weighted_median_90d(pts, 9000, now_day_key="2026-12-18")
        self.assertEqual(res["median_90d"], 12000)
        self.assertEqual(res["min_90d"], 9000)
        self.assertEqual(res["max_90d"], 12000)
        self.assertEqual(res["prev_price"], 12000)
        self.assertEqual(res["history_drop_rub"], 3000)
        self.assertEqual(res["points_count"], 2)

        # Single constant historical price == current price -> no fabricated prev_price
        single = compute_weighted_median_90d([{"day_key": "2026-12-18", "min_price": 10000}], 10000, now_day_key="2026-12-18")
        self.assertIsNone(single["prev_price"])

    def test_k20_shared_daily_d1_budget(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            b1 = D1DailyBudget(ceiling=1000, budget_dir=tmp, day_key="2026-12-18")
            self.assertEqual(b1.remaining(), 1000)
            b1.check_can_write(600)
            b1.record("script_a", 600, "batch_001.sql")

            b2 = D1DailyBudget(ceiling=1000, budget_dir=tmp, day_key="2026-12-18")
            self.assertEqual(b2.total_rows_written, 600)
            self.assertEqual(b2.remaining(), 400)
            with self.assertRaises(D1BudgetExceededError):
                b2.check_can_write(500)
            b2.record("script_b", 400, "batch_002.sql")
            with self.assertRaises(D1BudgetExceededError):
                b2.check_can_write(1)

    def test_k18_k19_fresh_db_and_reconcile_idempotency(self) -> None:
        summary = verify_fresh_db()
        self.assertGreater(summary["visible_items"], 0)
        self.assertGreater(summary["fts_docs"], 0)

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "reconcile_test.sqlite"
            # Simulate legacy partially-migrated DB (0001 + 0003 applied manually, no d1_migrations records)
            conn = sqlite3.connect(str(db_path))
            conn.executescript((ROOT / "migrations" / "0001_init.sql").read_text(encoding="utf-8"))
            conn.executescript((ROOT / "migrations" / "0003_v4_schema.sql").read_text(encoding="utf-8"))
            conn.commit()
            conn.close()

            ref_conn = build_reference_schema_db()
            ref_schema = inspect_sqlite_schema(ref_conn)

            conn = sqlite3.connect(str(db_path))
            actual1 = inspect_sqlite_schema(conn)
            first_plan = plan_reconciliation(actual1, ref_schema)
            self.assertGreater(len(first_plan["statements"]), 0)
            conn.executescript("\n".join(first_plan["statements"]))
            conn.commit()
            actual2 = inspect_sqlite_schema(conn)
            second_plan = plan_reconciliation(actual2, ref_schema)
            self.assertEqual(len(second_plan["statements"]), 0)
            self.assertEqual(len(second_plan["remaining_diff"]["missing_tables"]), 0)
            self.assertEqual(len(second_plan["remaining_diff"]["missing_columns"]), 0)
            self.assertEqual(len(second_plan["remaining_diff"]["missing_indexes"]), 0)
            conn.close()
            ref_conn.close()

    def test_k24_verify_and_repair_d1_integrity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "integrity.sqlite"
            conn = sqlite3.connect(str(db_path))
            for mf in sorted((ROOT / "migrations").glob("[0-9][0-9][0-9][0-9]_*.sql")):
                conn.executescript(mf.read_text(encoding="utf-8"))
            # Inject dirty conditions: decorative middle dot, bad canonical offer, duplicate URL, wrong best_price
            conn.execute("UPDATE catalog_items SET best_price = 12345 WHERE id = 'cpu_r5_5600'")
            conn.execute("UPDATE catalog_items SET description = 'AMD Ryzen \u00b7 AM4' WHERE id = 'cpu_r5_5600'")
            conn.execute(
                "INSERT OR REPLACE INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) "
                "VALUES ('ssd_1tb_nvme', 'dns', 'DNS', 3990, 1, 'https://www.dns-shop.ru/bad-sata/', 'Crucial BX500 480 GB SATA 2.5', '', '3990|1', 1.0)"
            )
            conn.commit()

            dirty_audit = audit_sqlite_integrity(conn)
            self.assertFalse(dirty_audit["ok"])
            self.assertGreater(dirty_audit["k01_mismatches"], 0)
            self.assertGreater(dirty_audit["dot_violations"], 0)
            self.assertGreater(dirty_audit["aggregate_mismatch"], 0)

            repair_sqlite_integrity(conn)
            clean_audit = audit_sqlite_integrity(conn)
            self.assertTrue(clean_audit["ok"], f"Remaining issues after repair: {clean_audit['issues']}")
            conn.close()

    def test_k25_snapshot_regression_gate_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            db_path = tmp_dir / "sparse.sqlite"
            out_dir = tmp_dir / "_snap_out"
            out_dir.mkdir()
            sentinel = out_dir / "meta.json"
            sentinel.write_text('{"totalInStock": 5000, "counts": {"cpu": 50}}', encoding="utf-8")

            # Empty DB fails missing PC categories & min_items without overwriting out_dir/meta.json
            conn = sqlite3.connect(str(db_path))
            conn.executescript((ROOT / "migrations" / "0001_init.sql").read_text(encoding="utf-8"))
            conn.executescript((ROOT / "migrations" / "0003_v4_schema.sql").read_text(encoding="utf-8"))
            conn.executescript((ROOT / "migrations" / "0005_admin_telemetry.sql").read_text(encoding="utf-8"))
            conn.executescript((ROOT / "migrations" / "0006_d1_read_optimization.sql").read_text(encoding="utf-8"))
            conn.executescript((ROOT / "migrations" / "0009_audit_hardening.sql").read_text(encoding="utf-8"))
            conn.commit()
            conn.close()

            with self.assertRaises(RuntimeError):
                build_snapshot(source_sqlite=db_path, out_dir=out_dir, allow_drop=False, min_items=100)
            # Existing sentinel must remain untouched when regression gate aborts
            self.assertEqual(sentinel.read_text(encoding="utf-8"), '{"totalInStock": 5000, "counts": {"cpu": 50}}')

    def test_remote_reconcile_json_and_shadow_tables_ignored(self) -> None:
        noisy = 'Wrangler notice banner line\n[{"results": [{"ok": 1}], "meta": {"rows_written": 3}}]\nTrailing note'
        parsed = parse_wrangler_json(noisy)
        self.assertIsInstance(parsed, list)
        self.assertEqual(parsed[0]["meta"]["rows_written"], 3)

        ref_conn = build_reference_schema_db()
        ref_schema = inspect_sqlite_schema(ref_conn)

        conn = build_reference_schema_db()
        try:
            # Simulate Cloudflare internal shadow tables, index, and d1_migrations table
            conn.execute("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)")
            conn.execute("CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)")
            conn.execute("CREATE TABLE _cf_METADATA (id INTEGER PRIMARY KEY)")
            conn.execute("CREATE INDEX _cf_meta_idx ON _cf_KV(value)")
            for mf in sorted((ROOT / "migrations").glob("[0-9][0-9][0-9][0-9]_*.sql")):
                conn.execute("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)", (mf.name,))
            conn.commit()

            actual = inspect_sqlite_schema(conn)
            self.assertNotIn("_cf_KV", actual["tables"])
            self.assertNotIn("_cf_METADATA", actual["tables"])
            self.assertNotIn("_cf_meta_idx", actual["indexes"])
            plan = plan_reconciliation(actual, ref_schema)
            self.assertEqual(plan["statements"], [])
        finally:
            conn.close()
            ref_conn.close()

    def test_surgical_repair_sql_fixes_defects_without_touching_clean_rows(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "surgical.sqlite"
            conn = sqlite3.connect(str(db_path))
            try:
                conn.row_factory = sqlite3.Row
                for mf in sorted((ROOT / "migrations").glob("[0-9][0-9][0-9][0-9]_*.sql")):
                    conn.executescript(mf.read_text(encoding="utf-8"))
                repair_sqlite_integrity(conn)
                self.assertTrue(audit_sqlite_integrity(conn)["ok"])

                canon_by_id = load_canonical_models()
                active_rows = [str(r["id"]) for r in conn.execute("SELECT id FROM catalog_items WHERE in_stock = 1 ORDER BY id ASC").fetchall()]
                other_offer = None
                for iid in active_rows:
                    if iid in ("cpu_r5_5600", "ssd_1tb_nvme") or iid not in canon_by_id:
                        continue
                    row_o = conn.execute(
                        "SELECT item_id, price, raw_title FROM store_offers WHERE item_id = ? AND in_stock = 1 AND raw_title != '' LIMIT 1",
                        (iid,),
                    ).fetchone()
                    if row_o:
                        other_offer = row_o
                        break
                self.assertIsNotNone(other_offer)
                other_canon = str(other_offer["item_id"])
                other_title = str(other_offer["raw_title"])
                other_price = int(other_offer["price"])
                untouched_id = next((iid for iid in active_rows if iid not in ("cpu_r5_5600", "ssd_1tb_nvme", other_canon)), None)
                self.assertIsNotNone(untouched_id)

                # Inject: K01 bad offer, K07 dup URL, dirty middle dot, wrong best_price, orphan FTS entry
                conn.execute("UPDATE catalog_items SET best_price = 12345, description = 'AMD Ryzen \u00b7 AM4' WHERE id = 'cpu_r5_5600'")
                conn.execute(
                    "INSERT OR REPLACE INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) "
                    "VALUES ('ssd_1tb_nvme', 'dns', 'DNS', 3990, 1, 'https://www.dns-shop.ru/bad-sata-sur/', 'Crucial BX500 480 GB SATA 2.5', '', '3990|1', 1.0)"
                )
                shared_url = "https://www.regard.ru/product/shared-dup-ssd/"
                conn.execute(
                    "INSERT OR REPLACE INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) "
                    "VALUES ('ssd_1tb_nvme', 'regard', 'Регард', 12990, 1, ?, 'Kingston NV3 1TB PCIe 4.0', '', '12990|1', 1.0)",
                    (shared_url,),
                )
                conn.execute(
                    "INSERT OR REPLACE INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) "
                    "VALUES (?, 'regard', 'Регард', ?, 1, ?, ?, '', ?, 1.0)",
                    (other_canon, other_price, shared_url, other_title, f"{other_price}|1"),
                )
                conn.execute(
                    "INSERT INTO catalog_fts (item_id, name, brand, category, search_text) VALUES ('ghost_orphan_id', 'Ghost', 'No', 'cpu', 'ghost')"
                )
                conn.commit()

                bad_offer_map: dict[tuple[str, str], int] = {
                    ("ssd_1tb_nvme", "dns"): 3990,
                }
                dup_group = [
                    {"item_id": "ssd_1tb_nvme", "store_id": "regard", "price": 12990},
                    {"item_id": other_canon, "store_id": "regard", "price": other_price},
                ]
                dup_ranked = sorted(dup_group, key=lambda r: _offer_winner_key(str(r["item_id"]), canon_by_id))
                for loser in dup_ranked[1:]:
                    bad_offer_map[(str(loser["item_id"]), str(loser["store_id"]))] = int(loser["price"])

                dirty_row = conn.execute("SELECT id, name, description, search_text FROM catalog_items WHERE id = 'cpu_r5_5600'").fetchone()
                findings = {
                    "dirty_stores": [],
                    "dirty_items": [
                        {
                            "id": str(dirty_row["id"]),
                            "name": _clean_dots(dirty_row["name"]),
                            "description": _clean_dots(dirty_row["description"]),
                            "search_text": _clean_dots(dirty_row["search_text"]),
                        }
                    ],
                    "bad_offer_map": bad_offer_map,
                    "visible_without_offer_ids": set(),
                    "agg_mismatch_ids": {"cpu_r5_5600", "ssd_1tb_nvme", str(other_canon)},
                    "fts_missing_ids": [],
                    "fts_orphan_ids": ["ghost_orphan_id"],
                    "fts_dup_ids": [],
                }
                affected = sorted({iid for iid, _ in bad_offer_map} | findings["agg_mismatch_ids"])
                offers_ctx: dict[str, list[dict]] = {}
                hist_ctx: dict[str, list[dict]] = {}
                items_ctx: dict[str, dict] = {}
                for iid in affected:
                    offers_ctx[iid] = [dict(r) for r in conn.execute("SELECT * FROM store_offers WHERE item_id = ? AND in_stock = 1 AND price > 0", (iid,)).fetchall()]
                    hist_ctx[iid] = [dict(r) for r in conn.execute("SELECT * FROM price_history WHERE item_id = ? ORDER BY day_key ASC", (iid,)).fetchall()]
                    items_ctx[iid] = dict(conn.execute("SELECT * FROM catalog_items WHERE id = ?", (iid,)).fetchone())

                stmts = build_surgical_repair_sql(findings, offers_ctx, hist_ctx, items_ctx)
                self.assertGreater(len(stmts), 0)
                # Clean untouched item must not appear in any UPDATE/DELETE statement
                self.assertFalse(any(str(untouched_id) in s for s in stmts))
                # Never emits full-table FTS wipe
                self.assertFalse(any(s.strip().upper() == "DELETE FROM CATALOG_FTS;" for s in stmts))

                conn.executescript("\n".join(stmts))
                conn.commit()
                clean_audit = audit_sqlite_integrity(conn)
                self.assertTrue(clean_audit["ok"], f"Remaining issues after surgical repair: {clean_audit['issues']}")

                # Re-running builder on zero findings yields 0 SQL statements
                noop_stmts = build_surgical_repair_sql(
                    {
                        "dirty_stores": [],
                        "dirty_items": [],
                        "bad_offer_map": {},
                        "visible_without_offer_ids": set(),
                        "agg_mismatch_ids": set(),
                        "fts_missing_ids": [],
                        "fts_orphan_ids": [],
                        "fts_dup_ids": [],
                    },
                    {},
                    {},
                    {},
                )
                self.assertEqual(noop_stmts, [])
            finally:
                conn.close()

    def test_remote_repair_aborts_before_write_when_d1_budget_exceeded(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            budget = D1DailyBudget(ceiling=100, budget_dir=tmp)
            budget.record("prior_sync", 90, "b1")
            findings = {
                "dirty_stores": [],
                "dirty_items": [],
                "bad_offer_map": {("ssd_1tb_nvme", "dns"): 3990},
                "visible_without_offer_ids": set(),
                "agg_mismatch_ids": {"ssd_1tb_nvme"},
                "fts_missing_ids": [],
                "fts_orphan_ids": [],
                "fts_dup_ids": [],
            }
            fake_summary = {"ok": False, "issues": ["canonical_spec_mismatch=1"]}
            fake_ctx = (
                {"ssd_1tb_nvme": []},
                {"ssd_1tb_nvme": []},
                {"ssd_1tb_nvme": {"id": "ssd_1tb_nvme", "best_price": 3990, "offers_count": 1, "in_stock": 1}},
            )
            with (
                mock.patch("scripts.verify_d1_integrity._collect_remote_findings", return_value=(fake_summary, findings)),
                mock.patch("scripts.verify_d1_integrity._fetch_remote_repair_context", return_value=fake_ctx),
                mock.patch("scripts.verify_d1_integrity.D1DailyBudget", return_value=budget),
                mock.patch("scripts.verify_d1_integrity.wrangler_exec_file") as exec_mock,
            ):
                with self.assertRaises(D1BudgetExceededError):
                    repair_remote_d1_integrity(max_remote_rows_written=100)
                exec_mock.assert_not_called()

    def test_wrangler_query_json_retries_transient_network_errors(self) -> None:
        self.assertTrue(is_transient_network_error("TypeError: fetch failed ECONNRESET socket disconnected"))
        self.assertFalse(is_transient_network_error("sqlite3.OperationalError: duplicate column name: owner_key"))

        calls = 0

        def fake_run_transient(*_args, **_kwargs):
            nonlocal calls
            calls += 1
            if calls < 3:
                return mock.Mock(returncode=1, stdout="", stderr="ERROR: fetch failed ECONNRESET")
            return mock.Mock(returncode=0, stdout='[{"results": [{"ok": 1}]}]', stderr="")

        with (
            mock.patch("scripts.reconcile_d1_migrations.subprocess.run", side_effect=fake_run_transient),
            mock.patch("scripts.reconcile_d1_migrations.time.sleep") as sleep_mock,
        ):
            rows = wrangler_query_json("SELECT 1 AS ok;", local=False, remote=True)
            self.assertEqual(rows, [{"ok": 1}])
            self.assertEqual(calls, 3)
            self.assertEqual(sleep_mock.call_count, 2)

        def fake_run_sql_err(*_args, **_kwargs):
            return mock.Mock(returncode=1, stdout="", stderr="duplicate column name: owner_key")

        with (
            mock.patch("scripts.reconcile_d1_migrations.subprocess.run", side_effect=fake_run_sql_err) as run_mock,
            mock.patch("scripts.reconcile_d1_migrations.time.sleep") as sleep_mock,
        ):
            with self.assertRaises(RuntimeError):
                wrangler_query_json("SELECT 1;", local=False, remote=True)
            self.assertEqual(run_mock.call_count, 1)
            sleep_mock.assert_not_called()


if __name__ == "__main__":
    unittest.main()
