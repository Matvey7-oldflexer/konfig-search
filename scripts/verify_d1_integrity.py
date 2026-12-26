"""Verify and optionally repair SQLite / local Wrangler D1 catalog integrity (K24).

Checks:
  1. Zero visible non-trap catalog_items without at least one positive-price active store_offer.
  2. Zero mismatches between catalog_items materialized best_price/offers_count/best_store_id
     and active store_offers.
  3. Zero duplicate active (store_id, url) rows across distinct item_id entries.
  4. Zero canonical PC builder offers violating validate_canonical_specs (K01).
  5. Exact 1:1 parity between catalog_fts and active catalog_items (in_stock = 1).
  6. Zero decorative middle-dot separators in stores/catalog text columns.
  7. Every core PC builder category has at least 3 active non-trap items.
"""

from __future__ import annotations

import argparse
import collections
import json
import os
import re
import sqlite3
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.live_stores import _normalize_match_title, canonical_specificity, validate_canonical_specs  # noqa: E402
from engine.methodology import normalize_sqlite_catalog  # noqa: E402
from engine.price_stats import compute_weighted_median_90d  # noqa: E402
from scripts.d1_budget import DEFAULT_DAILY_CEILING, D1BudgetExceededError, D1DailyBudget, abort_on_budget  # noqa: E402
from scripts.reconcile_d1_migrations import (  # noqa: E402
    find_local_wrangler_sqlite,
    wrangler_exec_file,
    wrangler_query_json,
)

PC_CATS = ("cpu", "gpu", "mobo", "ram", "ssd", "psu", "cooler", "case")
DECORATIVE_DOT_RE = re.compile(r"\s*[\u00b7\u2022\u2219\u22c5\u2027]\s*")
HAS_DECORATIVE_DOT_RE = re.compile(r"[\u00b7\u2022\u2219\u22c5\u2027]")


def _sql_str(val: Any) -> str:
    return "'" + str(val if val is not None else "").replace("'", "''") + "'"


def _offer_winner_key(item_id: str, canon_by_id: dict[str, dict[str, Any]]) -> tuple[int, float, float, str]:
    m = canon_by_id.get(item_id)
    if m:
        sp_t = canonical_specificity(m)
        return (0, -sp_t[0], -sp_t[1], sp_t[2])
    return (1, 0.0, 0.0, item_id)


def _clean_dots(val: str | None) -> str:
    if not val:
        return ""
    cleaned = DECORATIVE_DOT_RE.sub(", ", str(val))
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" ,")
    return cleaned


def load_canonical_models(hw_catalog_path: Path | None = None) -> dict[str, dict[str, Any]]:
    path = hw_catalog_path or (ROOT / "data" / "hardware_catalog.json")
    raw = json.loads(path.read_text(encoding="utf-8"))
    return {str(c["id"]): c for c in raw.get("components", []) if c.get("id")}


def repair_sqlite_integrity(
    conn: sqlite3.Connection,
    hw_catalog_path: Path | None = None,
    recompute_normalization: bool = True,
) -> dict[str, Any]:
    """Repairs decorative dots, K01 spec mismatches, duplicate URLs, aggregates, and FTS5 parity."""
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    canon_by_id = load_canonical_models(hw_catalog_path)

    # 1. Remove decorative middle dots in stores & catalog_items text columns
    store_dot_fixes = 0
    for sr in cur.execute("SELECT id, delivery, warranty_note FROM stores").fetchall():
        d_new = _clean_dots(sr["delivery"])
        w_new = _clean_dots(sr["warranty_note"])
        if d_new != (sr["delivery"] or "") or w_new != (sr["warranty_note"] or ""):
            cur.execute("UPDATE stores SET delivery = ?, warranty_note = ? WHERE id = ?", (d_new, w_new, sr["id"]))
            store_dot_fixes += 1

    item_dot_fixes = 0
    for ir in cur.execute("SELECT id, name, description, search_text FROM catalog_items").fetchall():
        n_new = _clean_dots(ir["name"])
        d_new = _clean_dots(ir["description"])
        s_new = _clean_dots(ir["search_text"])
        if n_new != (ir["name"] or "") or d_new != (ir["description"] or "") or s_new != (ir["search_text"] or ""):
            cur.execute(
                "UPDATE catalog_items SET name = ?, description = ?, search_text = ? WHERE id = ?",
                (n_new, d_new, s_new, ir["id"]),
            )
            item_dot_fixes += 1

    # 2. Deactivate canonical offers violating K01 spec validation
    k01_deactivated = 0
    active_offers = cur.execute(
        "SELECT item_id, store_id, store_name, price, url, raw_title FROM store_offers WHERE in_stock = 1 AND price > 0"
    ).fetchall()
    bad_pairs: list[tuple[str, str, str]] = []
    for o in active_offers:
        iid = str(o["item_id"])
        model = canon_by_id.get(iid)
        if not model:
            continue
        title = str(o["raw_title"] or "")
        cat = str(model.get("category") or "")
        if title and not validate_canonical_specs(cat, _normalize_match_title(cat, title), model):
            bad_pairs.append((f"{int(o['price'])}|0", iid, str(o["store_id"])))
    if bad_pairs:
        cur.executemany(
            "UPDATE store_offers SET in_stock = 0, delta_hash = ? WHERE item_id = ? AND store_id = ?",
            bad_pairs,
        )
        k01_deactivated = len(bad_pairs)

    # 3. Deactivate duplicate active (store_id, url) across multiple item_id entries
    dup_url_deactivated = 0
    by_store_url: dict[tuple[str, str], list[sqlite3.Row]] = collections.defaultdict(list)
    for o in cur.execute(
        "SELECT item_id, store_id, price, url, raw_title FROM store_offers WHERE in_stock = 1 AND price > 0 AND url != ''"
    ).fetchall():
        by_store_url[(str(o["store_id"]), str(o["url"]))].append(o)

    dup_updates: list[tuple[str, str, str]] = []
    for (_sid, _url), group in by_store_url.items():
        if len(group) <= 1:
            continue

        ranked = sorted(group, key=lambda r: _offer_winner_key(str(r["item_id"]), canon_by_id))
        for loser in ranked[1:]:
            dup_updates.append((f"{int(loser['price'])}|0", str(loser["item_id"]), str(loser["store_id"])))
    if dup_updates:
        cur.executemany(
            "UPDATE store_offers SET in_stock = 0, delta_hash = ? WHERE item_id = ? AND store_id = ?",
            dup_updates,
        )
        dup_url_deactivated = len(dup_updates)

    # 4. Recompute materialized aggregates on ALL catalog_items using active offers + weighted 90d median
    offers_by_item: dict[str, list[sqlite3.Row]] = collections.defaultdict(list)
    for o in cur.execute(
        "SELECT item_id, store_id, store_name, price, url FROM store_offers WHERE in_stock = 1 AND price > 0 ORDER BY price ASC, store_id ASC"
    ).fetchall():
        offers_by_item[str(o["item_id"])].append(o)

    hist_by_item: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for h in cur.execute(
        "SELECT item_id, day_key, min_price, avg_price, max_price, recorded_at FROM price_history ORDER BY day_key ASC"
    ).fetchall():
        hist_by_item[str(h["item_id"])].append(dict(h))

    item_updates: list[tuple[Any, ...]] = []
    for ir in cur.execute("SELECT id, best_price FROM catalog_items").fetchall():
        iid = str(ir["id"])
        olist = offers_by_item.get(iid, [])
        hist = hist_by_item.get(iid, [])
        if olist:
            best = olist[0]
            min_p = int(best["price"])
            max_p = int(olist[-1]["price"])
            spread_rub = max(0, max_p - min_p) if len(olist) >= 2 else 0
            spread_pct = round((spread_rub * 100.0) / max_p, 1) if spread_rub > 0 and max_p > 0 else 0.0
            stats = compute_weighted_median_90d(hist, min_p)
            item_updates.append(
                (
                    min_p,
                    str(best["store_id"]),
                    str(best["store_name"]),
                    str(best["url"] or ""),
                    len(olist),
                    1,
                    spread_rub,
                    spread_pct,
                    stats["min_90d"],
                    stats["max_90d"],
                    stats["median_90d"],
                    stats["history_drop_rub"],
                    stats["history_drop_pct"],
                    iid,
                )
            )
        else:
            ref_price = int(ir["best_price"] or 0)
            stats = compute_weighted_median_90d(hist, ref_price) if (hist or ref_price > 0) else {
                "min_90d": 0,
                "max_90d": 0,
                "median_90d": 0,
                "history_drop_rub": 0,
                "history_drop_pct": 0.0,
            }
            item_updates.append(
                (
                    ref_price,
                    "",
                    "Нет в наличии",
                    "",
                    0,
                    0,
                    0,
                    0.0,
                    stats["min_90d"],
                    stats["max_90d"],
                    stats["median_90d"],
                    0,
                    0.0,
                    iid,
                )
            )

    if item_updates:
        cur.executemany(
            """
            UPDATE catalog_items SET
              best_price = ?, best_store_id = ?, best_store_name = ?, best_url = ?,
              offers_count = ?, in_stock = ?, store_spread_rub = ?, store_spread_pct = ?,
              min_90d = ?, max_90d = ?, median_90d = ?, history_drop_rub = ?, history_drop_pct = ?
            WHERE id = ?
            """,
            item_updates,
        )

    norm_count = 0
    if recompute_normalization:
        norm_count = normalize_sqlite_catalog(conn).get("items_normalized", 0)

    # 5. Rebuild catalog_fts to exact 1:1 parity with active catalog_items
    cur.execute("DELETE FROM catalog_fts;")
    cur.execute(
        "INSERT INTO catalog_fts (item_id, name, brand, category, search_text) "
        "SELECT id, name, brand, category, search_text FROM catalog_items WHERE in_stock = 1;"
    )
    conn.commit()
    return {
        "store_dot_fixes": store_dot_fixes,
        "item_dot_fixes": item_dot_fixes,
        "k01_deactivated": k01_deactivated,
        "dup_url_deactivated": dup_url_deactivated,
        "items_recomputed": len(item_updates),
        "items_normalized": norm_count,
    }


def audit_sqlite_integrity(
    conn: sqlite3.Connection,
    hw_catalog_path: Path | None = None,
    min_per_pc_cat: int = 3,
) -> dict[str, Any]:
    """Audits SQLite/D1 catalog consistency; returns summary and non-empty issues list on errors."""
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    canon_by_id = load_canonical_models(hw_catalog_path)

    active_by_item: dict[str, list[sqlite3.Row]] = collections.defaultdict(list)
    for o in cur.execute(
        "SELECT item_id, store_id, price, url, raw_title FROM store_offers WHERE in_stock = 1 AND price > 0"
    ).fetchall():
        active_by_item[str(o["item_id"])].append(o)

    visible_without_offer = 0
    aggregate_mismatch = 0
    for r in cur.execute(
        "SELECT id, category, is_trap, in_stock, best_price, best_store_id, offers_count, name, description, search_text FROM catalog_items"
    ).fetchall():
        iid = str(r["id"])
        olist = active_by_item.get(iid, [])
        if int(r["in_stock"] or 0) == 1:
            if not olist:
                visible_without_offer += 1
            else:
                min_p = min(int(o["price"]) for o in olist)
                has_best_store = any(
                    str(o["store_id"]) == str(r["best_store_id"] or "") and int(o["price"]) == int(r["best_price"] or 0)
                    for o in olist
                )
                if int(r["best_price"] or 0) != min_p or int(r["offers_count"] or 0) != len(olist) or not has_best_store:
                    aggregate_mismatch += 1
        elif olist:
            aggregate_mismatch += 1

    # Duplicate active (store_id, url)
    dup_urls = cur.execute(
        "SELECT store_id, url, COUNT(*) AS cnt FROM store_offers "
        "WHERE in_stock = 1 AND price > 0 AND url != '' GROUP BY store_id, url HAVING cnt > 1"
    ).fetchall()

    # K01 canonical contradictions
    k01_mismatches = 0
    for iid, olist in active_by_item.items():
        m = canon_by_id.get(iid)
        if not m:
            continue
        for o in olist:
            rt = str(o["raw_title"] or "")
            cat = str(m.get("category") or "")
            if rt and not validate_canonical_specs(cat, _normalize_match_title(cat, rt), m):
                k01_mismatches += 1

    # FTS parity
    active_ids = {r[0] for r in cur.execute("SELECT id FROM catalog_items WHERE in_stock = 1").fetchall()}
    fts_rows = [r[0] for r in cur.execute("SELECT item_id FROM catalog_fts").fetchall()]
    fts_set = set(fts_rows)
    fts_missing = len(active_ids - fts_set)
    fts_orphan = len(fts_set - active_ids) + max(0, len(fts_rows) - len(fts_set))

    # Decorative middle dots
    dot_violations = 0
    for sr in cur.execute("SELECT delivery, warranty_note FROM stores").fetchall():
        if HAS_DECORATIVE_DOT_RE.search(sr["delivery"] or "") or HAS_DECORATIVE_DOT_RE.search(sr["warranty_note"] or ""):
            dot_violations += 1
    for ir in cur.execute("SELECT name, description, search_text FROM catalog_items").fetchall():
        if (
            HAS_DECORATIVE_DOT_RE.search(ir["name"] or "")
            or HAS_DECORATIVE_DOT_RE.search(ir["description"] or "")
            or HAS_DECORATIVE_DOT_RE.search(ir["search_text"] or "")
        ):
            dot_violations += 1

    # PC builder category population
    pc_counts = {
        r[0]: int(r[1])
        for r in cur.execute(
            "SELECT category, COUNT(*) FROM catalog_items "
            "WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0 GROUP BY category"
        ).fetchall()
    }
    underpopulated = {c: pc_counts.get(c, 0) for c in PC_CATS if pc_counts.get(c, 0) < min_per_pc_cat}

    issues: list[str] = []
    if visible_without_offer:
        issues.append(f"visible_without_offer={visible_without_offer}")
    if aggregate_mismatch:
        issues.append(f"aggregate_mismatch={aggregate_mismatch}")
    if dup_urls:
        issues.append(f"duplicate_active_url={len(dup_urls)}")
    if k01_mismatches:
        issues.append(f"canonical_spec_mismatch={k01_mismatches}")
    if fts_missing or fts_orphan:
        issues.append(f"fts_drift=missing:{fts_missing},orphan:{fts_orphan}")
    if dot_violations:
        issues.append(f"decorative_dots={dot_violations}")
    if underpopulated:
        issues.append(f"underpopulated_pc_cats={underpopulated}")

    return {
        "ok": len(issues) == 0,
        "issues": issues,
        "active_items": len(active_ids),
        "fts_docs": len(fts_rows),
        "visible_without_offer": visible_without_offer,
        "aggregate_mismatch": aggregate_mismatch,
        "duplicate_active_urls": len(dup_urls),
        "k01_mismatches": k01_mismatches,
        "fts_missing": fts_missing,
        "fts_orphan": fts_orphan,
        "dot_violations": dot_violations,
        "pc_counts": {c: pc_counts.get(c, 0) for c in PC_CATS},
    }


def _collect_remote_findings(
    hw_catalog_path: Path | None = None,
    min_per_pc_cat: int = 3,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Audits remote Cloudflare D1 via single-pass O(N) queries and returns (summary, findings)."""
    canon_by_id = load_canonical_models(hw_catalog_path)

    # 1. Decorative middle dots in stores & catalog_items
    dirty_stores: list[dict[str, str]] = []
    for sr in wrangler_query_json("SELECT id, delivery, warranty_note FROM stores;", local=False, remote=True):
        d_old = str(sr.get("delivery") or "")
        w_old = str(sr.get("warranty_note") or "")
        if HAS_DECORATIVE_DOT_RE.search(d_old) or HAS_DECORATIVE_DOT_RE.search(w_old):
            dirty_stores.append(
                {
                    "id": str(sr["id"]),
                    "delivery": _clean_dots(d_old),
                    "warranty_note": _clean_dots(w_old),
                }
            )

    dot_codes = (183, 8226, 8729, 8901, 8231)
    dot_preds = []
    for code in dot_codes:
        for col in ("name", "description", "search_text"):
            dot_preds.append(f"instr(COALESCE({col}, ''), char({code})) > 0")
    dirty_items: list[dict[str, str]] = []
    for ir in wrangler_query_json(
        f"SELECT id, name, description, search_text FROM catalog_items WHERE {' OR '.join(dot_preds)};",
        local=False,
        remote=True,
    ):
        dirty_items.append(
            {
                "id": str(ir["id"]),
                "name": _clean_dots(ir.get("name")),
                "description": _clean_dots(ir.get("description")),
                "search_text": _clean_dots(ir.get("search_text")),
            }
        )
    dot_violations = len(dirty_stores) + len(dirty_items)

    # 2. K01 canonical spec validation (chunked PK/index lookup)
    bad_offer_map: dict[tuple[str, str], int] = {}
    k01_mismatches = 0
    canon_ids = sorted(canon_by_id.keys())
    for i in range(0, len(canon_ids), 80):
        chunk = canon_ids[i : i + 80]
        in_sql = ", ".join(_sql_str(cid) for cid in chunk)
        rows = wrangler_query_json(
            "SELECT item_id, store_id, store_name, price, url, raw_title "
            f"FROM store_offers WHERE in_stock = 1 AND price > 0 AND item_id IN ({in_sql});",
            local=False,
            remote=True,
        )
        for o in rows:
            iid = str(o.get("item_id") or "")
            model = canon_by_id.get(iid)
            if not model:
                continue
            rt = str(o.get("raw_title") or "")
            cat = str(model.get("category") or "")
            if rt and not validate_canonical_specs(cat, _normalize_match_title(cat, rt), model):
                k01_mismatches += 1
                bad_offer_map[(iid, str(o.get("store_id") or ""))] = int(o.get("price") or 0)

    # 3. K07 duplicate active (store_id, url) via single-pass window function
    dup_rows = wrangler_query_json(
        "WITH ranked AS ("
        "  SELECT item_id, store_id, price, url, raw_title, "
        "         COUNT(*) OVER (PARTITION BY store_id, url) AS url_cnt "
        "  FROM store_offers WHERE in_stock = 1 AND price > 0 AND url != ''"
        ") SELECT item_id, store_id, price, url, raw_title FROM ranked WHERE url_cnt > 1;",
        local=False,
        remote=True,
    )
    by_store_url: dict[tuple[str, str], list[dict[str, Any]]] = collections.defaultdict(list)
    for o in dup_rows:
        by_store_url[(str(o.get("store_id") or ""), str(o.get("url") or ""))].append(o)
    dup_url_groups = 0
    for (_sid, _url), group in by_store_url.items():
        if len(group) <= 1:
            continue
        dup_url_groups += 1
        ranked = sorted(group, key=lambda r: _offer_winner_key(str(r.get("item_id") or ""), canon_by_id))
        for loser in ranked[1:]:
            bad_offer_map[(str(loser["item_id"]), str(loser["store_id"]))] = int(loser.get("price") or 0)

    # 4. Materialized aggregate & visibility parity + best_store verification
    agg_rows = wrangler_query_json(
        "WITH agg AS ("
        "  SELECT item_id, MIN(price) AS min_p, COUNT(*) AS cnt "
        "  FROM store_offers WHERE in_stock = 1 AND price > 0 GROUP BY item_id"
        ") "
        "SELECT c.id, c.in_stock, c.best_price, c.best_store_id, c.offers_count, "
        "       COALESCE(a.min_p, 0) AS calc_min, COALESCE(a.cnt, 0) AS calc_cnt "
        "FROM catalog_items c LEFT JOIN agg a ON a.item_id = c.id "
        "WHERE (c.in_stock = 1 AND COALESCE(a.cnt, 0) = 0) "
        "   OR (c.in_stock = 0 AND COALESCE(a.cnt, 0) > 0) "
        "   OR (c.in_stock = 1 AND (c.best_price != COALESCE(a.min_p, 0) OR c.offers_count != COALESCE(a.cnt, 0)));",
        local=False,
        remote=True,
    )
    visible_without_offer_ids: set[str] = set()
    agg_mismatch_ids: set[str] = set()
    for r in agg_rows:
        iid = str(r["id"])
        if int(r.get("in_stock") or 0) == 1 and int(r.get("calc_cnt") or 0) == 0:
            visible_without_offer_ids.add(iid)
        else:
            agg_mismatch_ids.add(iid)

    best_store_bad_rows = wrangler_query_json(
        "SELECT c.id FROM catalog_items c "
        "WHERE c.in_stock = 1 AND NOT EXISTS ("
        "  SELECT 1 FROM store_offers o "
        "  WHERE o.item_id = c.id AND o.store_id = c.best_store_id AND o.in_stock = 1 AND o.price = c.best_price"
        ");",
        local=False,
        remote=True,
    )
    best_store_bad_ids = {str(r["id"]) for r in best_store_bad_rows if r.get("id")} - visible_without_offer_ids
    agg_mismatch_ids |= best_store_bad_ids

    # 5. FTS parity
    fts_missing_ids = [
        str(r["id"])
        for r in wrangler_query_json(
            "SELECT id FROM catalog_items WHERE in_stock = 1 AND id NOT IN (SELECT item_id FROM catalog_fts);",
            local=False,
            remote=True,
        )
    ]
    fts_orphan_ids = [
        str(r["item_id"])
        for r in wrangler_query_json(
            "SELECT item_id FROM catalog_fts WHERE item_id NOT IN (SELECT id FROM catalog_items WHERE in_stock = 1);",
            local=False,
            remote=True,
        )
    ]
    fts_dup_rows = wrangler_query_json(
        "SELECT item_id, COUNT(*) AS cnt FROM catalog_fts GROUP BY item_id HAVING cnt > 1;",
        local=False,
        remote=True,
    )
    fts_dup_ids = [str(r["item_id"]) for r in fts_dup_rows]
    extra_dups = sum(max(0, int(r.get("cnt") or 1) - 1) for r in fts_dup_rows)

    active_cnt_row = wrangler_query_json("SELECT COUNT(*) AS cnt FROM catalog_items WHERE in_stock = 1;", local=False, remote=True)
    fts_cnt_row = wrangler_query_json("SELECT COUNT(*) AS cnt FROM catalog_fts;", local=False, remote=True)
    active_items_count = int(active_cnt_row[0]["cnt"]) if active_cnt_row else 0
    fts_docs_count = int(fts_cnt_row[0]["cnt"]) if fts_cnt_row else 0

    # 6. PC builder category counts
    pc_rows = wrangler_query_json(
        "SELECT category, COUNT(*) AS cnt FROM catalog_items "
        "WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0 GROUP BY category;",
        local=False,
        remote=True,
    )
    pc_counts = {str(r["category"]): int(r["cnt"]) for r in pc_rows if r.get("category")}
    underpopulated = {c: pc_counts.get(c, 0) for c in PC_CATS if pc_counts.get(c, 0) < min_per_pc_cat}

    fts_missing = len(fts_missing_ids)
    fts_orphan = len(fts_orphan_ids) + extra_dups
    visible_without_offer = len(visible_without_offer_ids)
    aggregate_mismatch = len(agg_mismatch_ids)

    issues: list[str] = []
    if visible_without_offer:
        issues.append(f"visible_without_offer={visible_without_offer}")
    if aggregate_mismatch:
        issues.append(f"aggregate_mismatch={aggregate_mismatch}")
    if dup_url_groups:
        issues.append(f"duplicate_active_url={dup_url_groups}")
    if k01_mismatches:
        issues.append(f"canonical_spec_mismatch={k01_mismatches}")
    if fts_missing or fts_orphan:
        issues.append(f"fts_drift=missing:{fts_missing},orphan:{fts_orphan}")
    if dot_violations:
        issues.append(f"decorative_dots={dot_violations}")
    if underpopulated:
        issues.append(f"underpopulated_pc_cats={underpopulated}")

    summary = {
        "ok": len(issues) == 0,
        "issues": issues,
        "active_items": active_items_count,
        "fts_docs": fts_docs_count,
        "visible_without_offer": visible_without_offer,
        "aggregate_mismatch": aggregate_mismatch,
        "duplicate_active_urls": dup_url_groups,
        "k01_mismatches": k01_mismatches,
        "fts_missing": fts_missing,
        "fts_orphan": fts_orphan,
        "dot_violations": dot_violations,
        "pc_counts": {c: pc_counts.get(c, 0) for c in PC_CATS},
    }
    findings = {
        "dirty_stores": dirty_stores,
        "dirty_items": dirty_items,
        "bad_offer_map": bad_offer_map,
        "visible_without_offer_ids": visible_without_offer_ids,
        "agg_mismatch_ids": agg_mismatch_ids,
        "fts_missing_ids": fts_missing_ids,
        "fts_orphan_ids": fts_orphan_ids,
        "fts_dup_ids": fts_dup_ids,
    }
    return summary, findings


def audit_remote_d1_integrity(
    hw_catalog_path: Path | None = None,
    min_per_pc_cat: int = 3,
) -> dict[str, Any]:
    """Read-only remote Cloudflare D1 integrity audit."""
    summary, _findings = _collect_remote_findings(hw_catalog_path=hw_catalog_path, min_per_pc_cat=min_per_pc_cat)
    return summary


def build_surgical_repair_sql(
    findings: dict[str, Any],
    offers_by_affected_item: dict[str, list[dict[str, Any]]],
    hist_by_affected_item: dict[str, list[dict[str, Any]]],
    current_items_by_id: dict[str, dict[str, Any]],
) -> list[str]:
    """Builds minimal delta-guarded SQL statements affecting only defective rows."""
    stmts: list[str] = []

    for st in findings.get("dirty_stores", []):
        sid_sql = _sql_str(st["id"])
        d_sql = _sql_str(st["delivery"])
        w_sql = _sql_str(st["warranty_note"])
        stmts.append(
            f"UPDATE stores SET delivery = {d_sql}, warranty_note = {w_sql} "
            f"WHERE id = {sid_sql} AND (COALESCE(delivery, '') != {d_sql} OR COALESCE(warranty_note, '') != {w_sql});"
        )

    dirty_item_ids: set[str] = set()
    for it in findings.get("dirty_items", []):
        iid = str(it["id"])
        dirty_item_ids.add(iid)
        iid_sql = _sql_str(iid)
        n_sql = _sql_str(it["name"])
        d_sql = _sql_str(it["description"])
        s_sql = _sql_str(it["search_text"])
        stmts.append(
            f"UPDATE catalog_items SET name = {n_sql}, description = {d_sql}, search_text = {s_sql} "
            f"WHERE id = {iid_sql} AND (COALESCE(name, '') != {n_sql} OR COALESCE(description, '') != {d_sql} OR COALESCE(search_text, '') != {s_sql});"
        )

    bad_offer_map: dict[tuple[str, str], int] = dict(findings.get("bad_offer_map") or {})
    for (iid, sid), price in sorted(bad_offer_map.items()):
        dh_sql = _sql_str(f"{int(price)}|0")
        stmts.append(
            f"UPDATE store_offers SET in_stock = 0, delta_hash = {dh_sql} "
            f"WHERE item_id = {_sql_str(iid)} AND store_id = {_sql_str(sid)} "
            f"AND (in_stock != 0 OR COALESCE(delta_hash, '') != {dh_sql});"
        )

    affected_item_ids: set[str] = (
        {iid for (iid, _sid) in bad_offer_map}
        | set(findings.get("visible_without_offer_ids") or ())
        | set(findings.get("agg_mismatch_ids") or ())
    )

    for iid in sorted(affected_item_ids):
        cur = current_items_by_id.get(iid)
        if not cur:
            continue
        bad_stores = {sid for (biid, sid) in bad_offer_map if biid == iid}
        olist = [
            o
            for o in offers_by_affected_item.get(iid, [])
            if str(o.get("store_id") or "") not in bad_stores
            and int(o.get("in_stock", 1) or 0) == 1
            and int(o.get("price") or 0) > 0
        ]
        olist.sort(key=lambda o: (int(o["price"]), str(o["store_id"])))
        hist = hist_by_affected_item.get(iid, [])

        if olist:
            best = olist[0]
            min_p = int(best["price"])
            max_p = int(olist[-1]["price"])
            spread_rub = max(0, max_p - min_p) if len(olist) >= 2 else 0
            spread_pct = round((spread_rub * 100.0) / max_p, 1) if spread_rub > 0 and max_p > 0 else 0.0
            stats = compute_weighted_median_90d(hist, min_p)
            new_vals: dict[str, Any] = {
                "best_price": min_p,
                "best_store_id": str(best.get("store_id") or ""),
                "best_store_name": str(best.get("store_name") or ""),
                "best_url": str(best.get("url") or ""),
                "offers_count": len(olist),
                "in_stock": 1,
                "store_spread_rub": spread_rub,
                "store_spread_pct": spread_pct,
                "min_90d": int(stats["min_90d"]),
                "max_90d": int(stats["max_90d"]),
                "median_90d": int(stats["median_90d"]),
                "history_drop_rub": int(stats["history_drop_rub"]),
                "history_drop_pct": float(stats["history_drop_pct"]),
            }
        else:
            ref_price = int(cur.get("best_price") or 0)
            stats = (
                compute_weighted_median_90d(hist, ref_price)
                if (hist or ref_price > 0)
                else {"min_90d": 0, "max_90d": 0, "median_90d": 0, "history_drop_rub": 0, "history_drop_pct": 0.0}
            )
            new_vals = {
                "best_price": ref_price,
                "best_store_id": "",
                "best_store_name": "Нет в наличии",
                "best_url": "",
                "offers_count": 0,
                "in_stock": 0,
                "store_spread_rub": 0,
                "store_spread_pct": 0.0,
                "min_90d": int(stats["min_90d"]),
                "max_90d": int(stats["max_90d"]),
                "median_90d": int(stats["median_90d"]),
                "history_drop_rub": 0,
                "history_drop_pct": 0.0,
            }

        changed = (
            int(cur.get("best_price") or 0) != new_vals["best_price"]
            or str(cur.get("best_store_id") or "") != new_vals["best_store_id"]
            or str(cur.get("best_store_name") or "") != new_vals["best_store_name"]
            or str(cur.get("best_url") or "") != new_vals["best_url"]
            or int(cur.get("offers_count") or 0) != new_vals["offers_count"]
            or int(cur.get("in_stock") or 0) != new_vals["in_stock"]
            or int(cur.get("store_spread_rub") or 0) != new_vals["store_spread_rub"]
            or round(float(cur.get("store_spread_pct") or 0.0), 1) != new_vals["store_spread_pct"]
            or int(cur.get("min_90d") or 0) != new_vals["min_90d"]
            or int(cur.get("max_90d") or 0) != new_vals["max_90d"]
            or int(cur.get("median_90d") or 0) != new_vals["median_90d"]
            or int(cur.get("history_drop_rub") or 0) != new_vals["history_drop_rub"]
            or round(float(cur.get("history_drop_pct") or 0.0), 1) != round(float(new_vals["history_drop_pct"]), 1)
        )
        if not changed:
            continue

        iid_sql = _sql_str(iid)
        stmts.append(
            "UPDATE catalog_items SET "
            f"best_price = {new_vals['best_price']}, "
            f"best_store_id = {_sql_str(new_vals['best_store_id'])}, "
            f"best_store_name = {_sql_str(new_vals['best_store_name'])}, "
            f"best_url = {_sql_str(new_vals['best_url'])}, "
            f"offers_count = {new_vals['offers_count']}, "
            f"in_stock = {new_vals['in_stock']}, "
            f"store_spread_rub = {new_vals['store_spread_rub']}, "
            f"store_spread_pct = {new_vals['store_spread_pct']}, "
            f"min_90d = {new_vals['min_90d']}, "
            f"max_90d = {new_vals['max_90d']}, "
            f"median_90d = {new_vals['median_90d']}, "
            f"history_drop_rub = {new_vals['history_drop_rub']}, "
            f"history_drop_pct = {new_vals['history_drop_pct']} "
            f"WHERE id = {iid_sql};"
        )

    affected_fts_ids = sorted(
        affected_item_ids
        | dirty_item_ids
        | set(findings.get("fts_missing_ids") or ())
        | set(findings.get("fts_orphan_ids") or ())
        | set(findings.get("fts_dup_ids") or ())
    )
    for i in range(0, len(affected_fts_ids), 50):
        chunk_sql = ", ".join(_sql_str(fid) for fid in affected_fts_ids[i : i + 50])
        stmts.append(f"DELETE FROM catalog_fts WHERE item_id IN ({chunk_sql});")
        stmts.append(
            "INSERT INTO catalog_fts (item_id, name, brand, category, search_text) "
            "SELECT id, name, brand, category, search_text FROM catalog_items "
            f"WHERE id IN ({chunk_sql}) AND in_stock = 1;"
        )

    if stmts:
        meta_sql = _sql_str(
            json.dumps(
                {
                    "details": "surgical K01/K07/FTS/dot repair",
                    "items": len(affected_fts_ids),
                    "bad_offers": len(bad_offer_map),
                },
                ensure_ascii=False,
            )
        )
        stmts.append(
            "INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) "
            f"VALUES ('integrity_repair', {len(affected_fts_ids)}, {len(stmts)}, 0, 0, 0, {meta_sql}, strftime('%s','now') * 1.0);"
        )
        stmts.append("DELETE FROM catalog_cache;")

    return stmts


def _fetch_remote_repair_context(item_ids: list[str]) -> tuple[dict[str, list[dict[str, Any]]], dict[str, list[dict[str, Any]]], dict[str, dict[str, Any]]]:
    offers_by_item: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    hist_by_item: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    items_by_id: dict[str, dict[str, Any]] = {}

    for i in range(0, len(item_ids), 80):
        chunk = item_ids[i : i + 80]
        in_sql = ", ".join(_sql_str(iid) for iid in chunk)
        for o in wrangler_query_json(
            "SELECT item_id, store_id, store_name, price, url, in_stock "
            f"FROM store_offers WHERE item_id IN ({in_sql}) AND in_stock = 1 AND price > 0;",
            local=False,
            remote=True,
        ):
            offers_by_item[str(o["item_id"])].append(o)
        for h in wrangler_query_json(
            "SELECT item_id, day_key, min_price, avg_price, max_price, recorded_at "
            f"FROM price_history WHERE item_id IN ({in_sql}) ORDER BY day_key ASC;",
            local=False,
            remote=True,
        ):
            hist_by_item[str(h["item_id"])].append(h)
        for ir in wrangler_query_json(
            "SELECT id, best_price, best_store_id, best_store_name, best_url, offers_count, in_stock, "
            "store_spread_rub, store_spread_pct, min_90d, max_90d, median_90d, history_drop_rub, history_drop_pct "
            f"FROM catalog_items WHERE id IN ({in_sql});",
            local=False,
            remote=True,
        ):
            items_by_id[str(ir["id"])] = ir

    return offers_by_item, hist_by_item, items_by_id


def repair_remote_d1_integrity(
    max_remote_rows_written: int = DEFAULT_DAILY_CEILING,
    hw_catalog_path: Path | None = None,
) -> dict[str, Any]:
    """Surgically repairs defective rows in remote Cloudflare D1 within daily write budget."""
    summary_before, findings = _collect_remote_findings(hw_catalog_path=hw_catalog_path)
    affected_item_ids = sorted(
        {iid for (iid, _sid) in findings["bad_offer_map"]}
        | findings["visible_without_offer_ids"]
        | findings["agg_mismatch_ids"]
    )
    offers_ctx, hist_ctx, items_ctx = _fetch_remote_repair_context(affected_item_ids)
    stmts = build_surgical_repair_sql(findings, offers_ctx, hist_ctx, items_ctx)

    ceiling = min(max(1, int(max_remote_rows_written)), DEFAULT_DAILY_CEILING)
    budget = D1DailyBudget(ceiling=ceiling)
    rows_written = 0
    if stmts:
        estimated = max(len(stmts) * 8, 50)
        budget.check_can_write(estimated)
        with tempfile.NamedTemporaryFile("w", suffix=".sql", delete=False, encoding="utf-8") as tf:
            tf.write("\n".join(stmts) + "\n")
            tmp_path = Path(tf.name)
        try:
            rows_written = wrangler_exec_file(tmp_path, local=False, remote=True)
        finally:
            tmp_path.unlink(missing_ok=True)
        budget.record("verify_d1_integrity", rows_written, batch="remote_repair")

    audit_after = audit_remote_d1_integrity(hw_catalog_path=hw_catalog_path)
    return {
        "target": "remote",
        "before": summary_before,
        "repair": {
            "statements_executed": len(stmts),
            "rows_written": rows_written,
            "affected_items": len(affected_item_ids),
            "bad_offers_deactivated": len(findings["bad_offer_map"]),
            "store_dot_fixes": len(findings["dirty_stores"]),
            "item_dot_fixes": len(findings["dirty_items"]),
        },
        "audit": audit_after,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Verify (and optionally repair) SQLite/D1 catalog integrity.")
    ap.add_argument("--local", action="store_true", help="Auto-detect local Wrangler D1 SQLite database")
    ap.add_argument("--remote", action="store_true", help="Audit (and with --repair, fix) remote Cloudflare D1")
    ap.add_argument("--db", type=str, default="", help="Explicit path to local SQLite database")
    ap.add_argument("--repair", action="store_true", help="Repair detected inconsistencies")
    ap.add_argument(
        "--max-remote-rows-written",
        type=int,
        default=DEFAULT_DAILY_CEILING,
        help=f"UTC daily D1 write ceiling (capped at {DEFAULT_DAILY_CEILING})",
    )
    args = ap.parse_args()

    if args.remote:
        if args.repair:
            if os.environ.get("KONFIG_CONFIRM_REMOTE_REPAIR") != "1":
                print("ERROR: Refusing remote repair without KONFIG_CONFIRM_REMOTE_REPAIR=1", file=sys.stderr)
                return 2
            try:
                out = repair_remote_d1_integrity(max_remote_rows_written=args.max_remote_rows_written)
            except D1BudgetExceededError as exc:
                abort_on_budget(exc)
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0 if out["audit"]["ok"] else 1
        audit = audit_remote_d1_integrity()
        print(json.dumps({"target": "remote", "audit": audit}, ensure_ascii=False, indent=2))
        return 0 if audit["ok"] else 1

    db_path: Path | None = None
    if args.db:
        db_path = Path(args.db)
    elif args.local:
        db_path = find_local_wrangler_sqlite()
    if not db_path or not db_path.exists():
        print("ERROR: Could not locate local Wrangler D1 sqlite database (pass --local or --db).", file=sys.stderr)
        return 1

    conn = sqlite3.connect(str(db_path))
    try:
        repair_report: dict[str, Any] | None = None
        if args.repair:
            repair_report = repair_sqlite_integrity(conn)
        audit = audit_sqlite_integrity(conn)
        out: dict[str, Any] = {"db_path": str(db_path), "audit": audit}
        if repair_report is not None:
            out["repair"] = repair_report
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0 if audit["ok"] else 1
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
