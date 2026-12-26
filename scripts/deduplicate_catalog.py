"""KONFIG v4.4 — Cross-Store & Intra-Store Catalog Deduplicator.

Detects and merges duplicate PC component entries across CompDay, KNS, DNS, and
canonical PC builder models:
  1. CPU duplicates (OEM vs BOX vs WOF vs WOZ, cross-store CompDay/KNS/DNS SKUs,
     canonical alias mapping).
  2. GPU duplicates (canonical RTX 5060/5070/5080/5090/RX 9070 matches, plus exact
     AIB MPN/model duplicates).
  3. Exact-SKU duplicates in mobo, ram, ssd, hdd, cooler, psu, case (by real
     normalized MPN or identical normalized brand+title+core specs without MPN conflicts).

Can run:
  - In-memory on any sqlite3.Connection (called by generate_static_snapshot.py).
  - Against remote Cloudflare D1 (--generate-from-remote) to emit minimal SQL delta
    batches in data/dedup_batches/ and apply them safely within D1 daily write limits
    (--apply-local / --apply-remote --max-remote-rows-written).
"""

from __future__ import annotations

import argparse
import collections
import json
import re
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.d1_budget import D1BudgetExceededError, D1DailyBudget, abort_on_budget  # noqa: E402
from scripts.import_dnsight_db import (  # noqa: E402
    build_compact_search_text,
    cpu_chip_key,
    delta_hash,
    exact_sku_spec_sig,
    get_windows_proxy_env,
    is_synth_mpn,
    match_dns_canonical,
    non_canon_gpu_sig,
    norm_mpn,
    safe_json,
    sql_str,
)

DATA_DIR = ROOT / "data"
DEDUP_BATCH_DIR = DATA_DIR / "dedup_batches"
PC_CATEGORIES: tuple[str, ...] = ("cpu", "gpu", "mobo", "ram", "ssd", "hdd", "cooler", "psu", "case")


def _clean_match_name(name: str) -> str:
    return re.sub(r"\s*\[[^\]]{12,}\]\s*$", "", (name or "").strip()).strip()


def _union_find_components(n: int, pairs: list[tuple[int, int]]) -> list[list[int]]:
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    for a, b in pairs:
        union(a, b)

    comps: dict[int, list[int]] = collections.defaultdict(list)
    for i in range(n):
        comps[find(i)].append(i)
    return [idxs for idxs in comps.values() if len(idxs) >= 2]


def find_duplicate_groups(
    rows: list[dict[str, Any]],
    canon_by_cat: dict[str, list[dict[str, Any]]],
    canon_ids: set[str],
    categories: tuple[str, ...] = PC_CATEGORIES,
) -> list[dict[str, Any]]:
    """Identifies deterministic duplicate groups (winner + losers) across PC categories."""
    by_cat: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for r in rows:
        cat = str(r.get("category") or "")
        if cat in categories:
            by_cat[cat].append(r)

    groups_out: list[dict[str, Any]] = []

    for cat in categories:
        cat_rows = by_cat.get(cat, [])
        n = len(cat_rows)
        if n < 2:
            continue

        pairs: list[tuple[int, int]] = []
        canon_buckets: dict[str, list[int]] = collections.defaultdict(list)
        cpu_buckets: dict[str, list[int]] = collections.defaultdict(list)
        mpn_buckets: dict[str, list[int]] = collections.defaultdict(list)
        gpu_sig_buckets: dict[tuple[str, str, int], list[int]] = collections.defaultdict(list)
        sku_sig_buckets: dict[tuple[str, str, tuple[Any, ...]], list[int]] = collections.defaultdict(list)

        for idx, it in enumerate(cat_rows):
            iid = str(it["id"])
            sp = it.get("specs") if isinstance(it.get("specs"), dict) else safe_json(it.get("specs_json"), {})
            raw_title = str(it.get("raw_title") or it.get("name") or "")
            cname = _clean_match_name(str(it.get("name") or raw_title))
            brand = str(it.get("brand") or "")
            price = int(it.get("best_price") or 0)
            in_stock = int(it.get("in_stock") or 0)
            url = str(it.get("best_url") or "")
            mpn = str(it.get("mpn") or "")
            nmpn = norm_mpn(mpn) if not is_synth_mpn(mpn) else ""

            if cat in ("cpu", "gpu"):
                if iid in canon_ids:
                    canon_buckets[iid].append(idx)
                    continue
                cid, _ = match_dns_canonical(
                    cat,
                    cname,
                    raw_title if raw_title else cname,
                    brand,
                    price if price > 0 else 1000,
                    in_stock,
                    url,
                    sp,
                    canon_by_cat,
                )
                if cid:
                    canon_buckets[cid].append(idx)
                    continue

            if iid in canon_ids:
                continue

            if cat == "cpu":
                cpu_buckets[cpu_chip_key(brand, cname)].append(idx)
            elif len(nmpn) >= 6:
                mpn_buckets[nmpn].append(idx)

            if cat == "gpu":
                gpu_sig_buckets[non_canon_gpu_sig(brand, cname, sp)].append(idx)
            elif cat in ("mobo", "ram", "ssd", "hdd", "cooler", "psu", "case"):
                sku_sig_buckets[exact_sku_spec_sig(cat, brand, cname, sp)].append(idx)

        for idxs in canon_buckets.values():
            if len(idxs) >= 2:
                # Ensure canonical ID is bucket root
                idxs_sorted = sorted(idxs, key=lambda i: (0 if cat_rows[i]["id"] in canon_ids else 1, i))
                root = idxs_sorted[0]
                for other in idxs_sorted[1:]:
                    pairs.append((root, other))

        for idxs in cpu_buckets.values():
            if len(idxs) >= 2:
                for other in idxs[1:]:
                    pairs.append((idxs[0], other))

        for idxs in mpn_buckets.values():
            if len(idxs) >= 2:
                for other in idxs[1:]:
                    pairs.append((idxs[0], other))

        for idxs in gpu_sig_buckets.values():
            if len(idxs) >= 2:
                real_mpns = {
                    norm_mpn(str(cat_rows[i].get("mpn") or ""))
                    for i in idxs
                    if not is_synth_mpn(cat_rows[i].get("mpn")) and len(norm_mpn(str(cat_rows[i].get("mpn") or ""))) >= 6
                }
                if len(real_mpns) <= 1:
                    for other in idxs[1:]:
                        pairs.append((idxs[0], other))

        for idxs in sku_sig_buckets.values():
            if len(idxs) >= 2:
                real_mpns = {
                    norm_mpn(str(cat_rows[i].get("mpn") or ""))
                    for i in idxs
                    if not is_synth_mpn(cat_rows[i].get("mpn")) and len(norm_mpn(str(cat_rows[i].get("mpn") or ""))) >= 5
                }
                if len(real_mpns) <= 1:
                    for other in idxs[1:]:
                        pairs.append((idxs[0], other))

        for comp_idxs in _union_find_components(n, pairs):
            cands = [cat_rows[i] for i in comp_idxs]
            # Never accidentally collapse two distinct canonical items together
            canons_here = [c for c in cands if c["id"] in canon_ids]
            if len(canons_here) > 1:
                continue

            def _win_rank(c: dict[str, Any]) -> tuple[Any, ...]:
                cid_str = str(c["id"])
                bp = int(c.get("best_price") or 0)
                return (
                    0 if cid_str in canon_ids else 1,
                    0 if ("_cd_" in cid_str or "_kns_" in cid_str) else 1,
                    0 if int(c.get("in_stock") or 0) == 1 else 1,
                    0 if str(c.get("image_url") or "") else 1,
                    bp if bp > 0 else 10**9,
                    cid_str,
                )

            cands.sort(key=_win_rank)
            winner = cands[0]
            losers = cands[1:]
            groups_out.append({"category": cat, "winner": winner, "losers": losers})

    return groups_out


def _merge_group_payload(
    winner: dict[str, Any],
    losers: list[dict[str, Any]],
    offers_by_item: dict[str, list[dict[str, Any]]],
    history_by_item: dict[str, list[dict[str, Any]]],
    canon_ids: set[str],
) -> dict[str, Any]:
    """Computes merged specs, benchmarks, offers, history, and item aggregates for winner."""
    wid = str(winner["id"])
    cat = str(winner["category"])
    is_canon = wid in canon_ids
    all_members = [winner, *losers]

    w_sp = dict(safe_json(winner.get("specs_json"), {}) if not isinstance(winner.get("specs"), dict) else winner["specs"])
    w_bm = dict(safe_json(winner.get("benchmarks_json"), {}) if not isinstance(winner.get("benchmarks"), dict) else winner["benchmarks"])
    w_mpn = str(winner.get("mpn") or "")
    w_desc = str(winner.get("description") or "")
    w_img = str(winner.get("image_url") or "")

    for l in losers:
        lsp = safe_json(l.get("specs_json"), {}) if not isinstance(l.get("specs"), dict) else l["specs"]
        lbm = safe_json(l.get("benchmarks_json"), {}) if not isinstance(l.get("benchmarks"), dict) else l["benchmarks"]
        l_sp_clean = {k: v for k, v in (lsp or {}).items() if v is not None and v != ""}
        if is_canon:
            # Canonical core specs stay authoritative; enrich only missing keys
            w_sp = {**l_sp_clean, **w_sp}
            w_bm = {**(lbm or {}), **w_bm}
        else:
            w_sp = {**w_sp, **l_sp_clean}
            w_bm = {**w_bm, **(lbm or {})}
        l_mpn = str(l.get("mpn") or "")
        if is_synth_mpn(w_mpn) and not is_synth_mpn(l_mpn):
            w_mpn = l_mpn
        l_desc = str(l.get("description") or "")
        if not w_desc and l_desc:
            w_desc = l_desc
        elif l_desc and len(l_desc) > len(w_desc) and "_dns_" in str(l["id"]) and not is_canon:
            w_desc = l_desc
        l_img = str(l.get("image_url") or "")
        if not w_img and l_img:
            w_img = l_img

    # Merge offers by store_id (cheapest in-stock wins; fallback cheapest inactive)
    best_by_store: dict[str, dict[str, Any]] = {}
    for m in all_members:
        mid = str(m["id"])
        for o in offers_by_item.get(mid, []):
            sid = str(o["store_id"])
            oprice = int(o.get("price") or 0)
            if oprice <= 0:
                continue
            oin = int(o.get("in_stock") or 0)
            cand_rank = (0 if oin == 1 else 1, oprice, 0 if mid == wid else 1)
            prev = best_by_store.get(sid)
            if prev is None or cand_rank < prev["_rank"]:
                best_by_store[sid] = {**o, "_rank": cand_rank}

    merged_offers: list[dict[str, Any]] = []
    for o in best_by_store.values():
        cleaned = {k: v for k, v in o.items() if k != "_rank"}
        cleaned["item_id"] = wid
        merged_offers.append(cleaned)

    # Merge price_history by day_key
    hist_by_day: dict[str, dict[str, Any]] = {}
    for m in all_members:
        mid = str(m["id"])
        for h in history_by_item.get(mid, []):
            dk = str(h["day_key"])
            mn = int(h.get("min_price") or 0)
            av = int(h.get("avg_price") or mn)
            mx = int(h.get("max_price") or mn)
            if mn <= 0:
                continue
            prev = hist_by_day.get(dk)
            if prev is None:
                hist_by_day[dk] = {
                    "item_id": wid,
                    "day_key": dk,
                    "min_price": mn,
                    "avg_price": av,
                    "max_price": mx,
                    "best_store_id": str(h.get("best_store_id") or ""),
                    "best_store_name": str(h.get("best_store_name") or ""),
                    "offer_count": int(h.get("offer_count") or 1),
                    "recorded_at": float(h.get("recorded_at") or 0.0),
                }
            else:
                new_mn = min(prev["min_price"], mn)
                if mn <= prev["min_price"] and h.get("best_store_id"):
                    prev["best_store_id"] = str(h["best_store_id"])
                    prev["best_store_name"] = str(h.get("best_store_name") or prev["best_store_name"])
                prev["min_price"] = new_mn
                prev["avg_price"] = min(prev["avg_price"], av)
                prev["max_price"] = max(prev["max_price"], mx)
                prev["offer_count"] = max(prev["offer_count"], int(h.get("offer_count") or 1))
                prev["recorded_at"] = max(prev["recorded_at"], float(h.get("recorded_at") or 0.0))

    # Recompute item aggregates
    active_offers = sorted([o for o in merged_offers if int(o.get("in_stock") or 0) == 1 and int(o.get("price") or 0) > 0], key=lambda x: int(x["price"]))
    all_valid_offers = sorted([o for o in merged_offers if int(o.get("price") or 0) > 0], key=lambda x: int(x["price"]))

    if active_offers:
        best = active_offers[0]
        bp = int(best["price"])
        max_op = int(active_offers[-1]["price"])
        bsid = str(best["store_id"])
        bsname = str(best["store_name"])
        burl = str(best.get("url") or "")
        ocnt = len(active_offers)
        in_stock = 1
        spread_rub = max(0, max_op - bp) if ocnt >= 2 else 0
        spread_pct = round((spread_rub * 100.0) / max_op, 1) if spread_rub > 0 else 0.0
    elif all_valid_offers:
        best = all_valid_offers[0]
        bp = int(best["price"])
        max_op = int(all_valid_offers[-1]["price"])
        bsid = ""
        bsname = "Нет в наличии"
        burl = str(best.get("url") or "")
        ocnt = 0
        in_stock = 0
        spread_rub = 0
        spread_pct = 0.0
    else:
        bp = int(winner.get("best_price") or 0)
        max_op = bp
        bsid = str(winner.get("best_store_id") or "")
        bsname = str(winner.get("best_store_name") or "")
        burl = str(winner.get("best_url") or "")
        ocnt = int(winner.get("offers_count") or 0)
        in_stock = int(winner.get("in_stock") or 0)
        spread_rub = int(winner.get("store_spread_rub") or 0)
        spread_pct = float(winner.get("store_spread_pct") or 0.0)

    if hist_by_day:
        day_mins = [h["min_price"] for h in hist_by_day.values()]
        day_maxs = [h["max_price"] for h in hist_by_day.values()]
        mn90 = min(day_mins + ([bp] if bp > 0 else []))
        mx90 = max(day_maxs + ([max_op] if max_op > 0 else []))
        md90 = int(round(sum(day_mins) / len(day_mins)))
    else:
        mn90 = int(winner.get("min_90d") or bp)
        mx90 = int(winner.get("max_90d") or bp)
        md90 = int(winner.get("median_90d") or bp)
    drop_rub = max(0, md90 - bp) if bp > 0 and md90 > bp else 0
    drop_pct = round((drop_rub * 100.0) / md90, 1) if drop_rub > 0 and md90 > 0 else 0.0

    # Keep concise search_text
    stext = str(winner.get("search_text") or "")
    if not is_canon or not stext:
        stext = build_compact_search_text(str(winner.get("name") or ""), str(winner.get("brand") or ""), w_mpn, cat, w_sp)

    return {
        "winner_id": wid,
        "loser_ids": [str(l["id"]) for l in losers],
        "mpn": w_mpn,
        "specs_json": json.dumps(w_sp, ensure_ascii=False),
        "benchmarks_json": json.dumps(w_bm, ensure_ascii=False),
        "description": w_desc,
        "image_url": w_img,
        "search_text": stext,
        "best_price": bp,
        "best_store_id": bsid,
        "best_store_name": bsname,
        "best_url": burl,
        "offers_count": ocnt,
        "in_stock": in_stock,
        "store_spread_rub": spread_rub,
        "store_spread_pct": spread_pct,
        "min_90d": mn90,
        "max_90d": mx90,
        "median_90d": md90,
        "history_drop_rub": drop_rub,
        "history_drop_pct": drop_pct,
        "merged_offers": merged_offers,
        "merged_history": list(hist_by_day.values()),
    }


def deduplicate_sqlite_connection(
    conn: sqlite3.Connection,
    canon_by_cat: dict[str, list[dict[str, Any]]],
    canon_ids: set[str],
    categories: tuple[str, ...] = PC_CATEGORIES,
) -> dict[str, Any]:
    """Deduplicates PC categories directly inside an open SQLite connection."""
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    ph = ",".join("?" for _ in categories)
    raw_rows = cur.execute(
        f"""
        SELECT c.*,
               (SELECT raw_title FROM store_offers o WHERE o.item_id = c.id ORDER BY o.price ASC LIMIT 1) AS raw_title
        FROM catalog_items c
        WHERE c.category IN ({ph})
        """,
        categories,
    ).fetchall()
    rows = [dict(r) for r in raw_rows]

    groups = find_duplicate_groups(rows, canon_by_cat, canon_ids, categories=categories)
    if not groups:
        return {"groups_merged": 0, "rows_removed": 0, "by_category": {}}

    affected_ids = set()
    for g in groups:
        affected_ids.add(str(g["winner"]["id"]))
        for l in g["losers"]:
            affected_ids.add(str(l["id"]))

    offers_by_item: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    history_by_item: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    id_list = list(affected_ids)
    for i in range(0, len(id_list), 200):
        chunk = id_list[i : i + 200]
        cph = ",".join("?" for _ in chunk)
        for o in cur.execute(f"SELECT * FROM store_offers WHERE item_id IN ({cph})", chunk).fetchall():
            offers_by_item[str(o["item_id"])].append(dict(o))
        for h in cur.execute(f"SELECT * FROM price_history WHERE item_id IN ({cph})", chunk).fetchall():
            history_by_item[str(h["item_id"])].append(dict(h))

    removed_ids: list[str] = []
    by_cat_removed: dict[str, int] = {}
    has_fts = bool(cur.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='catalog_fts'").fetchone())

    for g in groups:
        merged = _merge_group_payload(g["winner"], g["losers"], offers_by_item, history_by_item, canon_ids)
        wid = merged["winner_id"]
        lids = merged["loser_ids"]
        cat = g["category"]
        by_cat_removed[cat] = by_cat_removed.get(cat, 0) + len(lids)
        removed_ids.extend(lids)

        cur.execute(
            """
            UPDATE catalog_items SET
                mpn=?, specs_json=?, benchmarks_json=?, description=?, image_url=?, search_text=?,
                best_price=?, best_store_id=?, best_store_name=?, best_url=?, offers_count=?, in_stock=?,
                store_spread_rub=?, store_spread_pct=?, min_90d=?, max_90d=?, median_90d=?,
                history_drop_rub=?, history_drop_pct=?
            WHERE id=?
            """,
            (
                merged["mpn"], merged["specs_json"], merged["benchmarks_json"], merged["description"],
                merged["image_url"], merged["search_text"], merged["best_price"], merged["best_store_id"],
                merged["best_store_name"], merged["best_url"], merged["offers_count"], merged["in_stock"],
                merged["store_spread_rub"], merged["store_spread_pct"], merged["min_90d"], merged["max_90d"],
                merged["median_90d"], merged["history_drop_rub"], merged["history_drop_pct"], wid,
            ),
        )
        for o in merged["merged_offers"]:
            dh = delta_hash(int(o["price"]), bool(o["in_stock"]), str(o["store_name"]), str(o.get("url") or ""))
            cur.execute(
                """
                INSERT INTO store_offers
                    (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id, store_id) DO UPDATE SET
                    price=excluded.price, in_stock=excluded.in_stock, url=excluded.url,
                    raw_title=excluded.raw_title, image_url=CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE store_offers.image_url END,
                    delta_hash=excluded.delta_hash, verified_at=excluded.verified_at
                """,
                (
                    wid, o["store_id"], o["store_name"], int(o["price"]), int(o["in_stock"]),
                    str(o.get("url") or ""), str(o.get("raw_title") or ""), str(o.get("image_url") or ""),
                    dh, float(o.get("verified_at") or 0.0),
                ),
            )
        for h in merged["merged_history"]:
            cur.execute(
                """
                INSERT INTO price_history
                    (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id, day_key) DO UPDATE SET
                    min_price=MIN(price_history.min_price, excluded.min_price),
                    avg_price=MIN(price_history.avg_price, excluded.avg_price),
                    max_price=MAX(price_history.max_price, excluded.max_price),
                    best_store_id=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_id ELSE price_history.best_store_id END,
                    best_store_name=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_name ELSE price_history.best_store_name END,
                    offer_count=MAX(price_history.offer_count, excluded.offer_count),
                    recorded_at=MAX(price_history.recorded_at, excluded.recorded_at)
                """,
                (
                    wid, h["day_key"], h["min_price"], h["avg_price"], h["max_price"],
                    h["best_store_id"], h["best_store_name"], h["offer_count"], h["recorded_at"],
                ),
            )

    for i in range(0, len(removed_ids), 200):
        chunk = removed_ids[i : i + 200]
        cph = ",".join("?" for _ in chunk)
        cur.execute(f"DELETE FROM store_offers WHERE item_id IN ({cph})", chunk)
        cur.execute(f"DELETE FROM price_history WHERE item_id IN ({cph})", chunk)
        if has_fts:
            cur.execute(f"DELETE FROM catalog_fts WHERE item_id IN ({cph})", chunk)
        cur.execute(f"DELETE FROM catalog_items WHERE id IN ({cph})", chunk)

    conn.commit()
    return {
        "groups_merged": len(groups),
        "rows_removed": len(removed_ids),
        "by_category": by_cat_removed,
    }


def _run_remote_json_query(sql: str, env: dict[str, str]) -> list[dict[str, Any]]:
    wrangler_js = ROOT / "node_modules" / "wrangler" / "bin" / "wrangler.js"
    cmd = ["node", str(wrangler_js), "d1", "execute", "konfig-db", "--remote", "--json", "--command", sql]
    res = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = res.stdout or ""
    if res.returncode != 0:
        raise RuntimeError(f"Remote D1 query failed:\n{out}\n{res.stderr}")
    # Parse the JSON array returned by --json (ignore any proxy warning prefix lines)
    m = re.search(r"(\[\s*\{.*\}\s*\])", out, re.S)
    if not m:
        raise RuntimeError(f"Unexpected --json output from wrangler:\n{out[:500]}")
    parsed = json.loads(m.group(1))
    return list((parsed[0] or {}).get("results") or [])


def _exec_wrangler_file(sql_file: Path, remote: bool, env: dict[str, str]) -> int:
    wrangler_js = ROOT / "node_modules" / "wrangler" / "bin" / "wrangler.js"
    flag = "--remote" if remote else "--local"
    cmd = ["node", str(wrangler_js), "d1", "execute", "konfig-db", flag, "--file", str(sql_file), "-y"]
    res = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = (res.stdout or "") + "\n" + (res.stderr or "")
    if res.returncode != 0:
        raise RuntimeError(f"Wrangler failed on {sql_file.name}:\n{out.strip()}")
    rw = 0
    for m in re.finditer(r'"rows_written":\s*(\d+)', out):
        rw += int(m.group(1))
    return rw


def _emit_phase_sql(
    groups: list[dict[str, Any]],
    offers_by_item: dict[str, list[dict[str, Any]]],
    history_by_item: dict[str, list[dict[str, Any]]],
    canon_ids: set[str],
    prefix_idx: int,
    phase_tag: str,
    batch_rows: int = 55,
) -> tuple[list[Path], int]:
    """Emits minimal D1 SQL delta batches (changed winner offers/history/items + loser deletes)."""
    stmts: list[str] = []
    loser_ids_all: list[str] = []
    offers_upserts = 0
    hist_upserts = 0
    winner_updates = 0

    for g in groups:
        w = g["winner"]
        merged = _merge_group_payload(w, g["losers"], offers_by_item, history_by_item, canon_ids)
        wid = merged["winner_id"]
        loser_ids_all.extend(merged["loser_ids"])

        # Only emit store_offers where winner lacks store_id or price/in_stock changed
        existing_w_offers = {str(o["store_id"]): o for o in offers_by_item.get(wid, [])}
        offer_tuples: list[str] = []
        for o in merged["merged_offers"]:
            sid = str(o["store_id"])
            old_o = existing_w_offers.get(sid)
            if (
                old_o is not None
                and int(old_o.get("price") or 0) == int(o["price"])
                and int(old_o.get("in_stock") or 0) == int(o["in_stock"])
                and str(old_o.get("url") or "") == str(o.get("url") or "")
            ):
                continue
            dh = delta_hash(int(o["price"]), bool(o["in_stock"]), str(o["store_name"]), str(o.get("url") or ""))
            offer_tuples.append(
                "("
                + ", ".join(
                    [
                        sql_str(wid),
                        sql_str(sid),
                        sql_str(o["store_name"]),
                        str(int(o["price"])),
                        str(int(o["in_stock"])),
                        sql_str(o.get("url") or ""),
                        sql_str(o.get("raw_title") or ""),
                        sql_str(o.get("image_url") or ""),
                        sql_str(dh),
                        f"{float(o.get('verified_at') or 0.0):.2f}",
                    ]
                )
                + ")"
            )
            offers_upserts += 1
        if offer_tuples:
            stmts.append(
                "INSERT INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) VALUES "
                + ", ".join(offer_tuples)
                + " ON CONFLICT(item_id, store_id) DO UPDATE SET price=excluded.price, in_stock=excluded.in_stock, "
                + "url=excluded.url, raw_title=excluded.raw_title, delta_hash=excluded.delta_hash, verified_at=excluded.verified_at;"
            )

        # Only emit price_history days where winner didn't already match min/max
        existing_w_hist = {str(h["day_key"]): h for h in history_by_item.get(wid, [])}
        hist_tuples: list[str] = []
        for h in merged["merged_history"]:
            dk = h["day_key"]
            old_h = existing_w_hist.get(dk)
            if old_h is not None and int(old_h.get("min_price") or 0) <= h["min_price"] and int(old_h.get("max_price") or 0) >= h["max_price"]:
                continue
            hist_tuples.append(
                "("
                + ", ".join(
                    [
                        sql_str(wid),
                        sql_str(dk),
                        str(int(h["min_price"])),
                        str(int(h["avg_price"])),
                        str(int(h["max_price"])),
                        sql_str(h["best_store_id"]),
                        sql_str(h["best_store_name"]),
                        str(int(h["offer_count"])),
                        f"{float(h['recorded_at']):.2f}",
                    ]
                )
                + ")"
            )
            hist_upserts += 1
        if hist_tuples:
            for j in range(0, len(hist_tuples), 25):
                stmts.append(
                    "INSERT INTO price_history (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at) VALUES "
                    + ", ".join(hist_tuples[j : j + 25])
                    + " ON CONFLICT(item_id, day_key) DO UPDATE SET min_price=MIN(price_history.min_price, excluded.min_price), "
                    + "avg_price=MIN(price_history.avg_price, excluded.avg_price), max_price=MAX(price_history.max_price, excluded.max_price), "
                    + "best_store_id=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_id ELSE price_history.best_store_id END, "
                    + "best_store_name=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_name ELSE price_history.best_store_name END, "
                    + "offer_count=MAX(price_history.offer_count, excluded.offer_count), recorded_at=MAX(price_history.recorded_at, excluded.recorded_at);"
                )

        # Update winner row ONLY if any persisted column actually changed
        changed = (
            str(w.get("mpn") or "") != merged["mpn"]
            or str(w.get("specs_json") or "{}") != merged["specs_json"]
            or str(w.get("benchmarks_json") or "{}") != merged["benchmarks_json"]
            or int(w.get("best_price") or 0) != merged["best_price"]
            or str(w.get("best_store_id") or "") != merged["best_store_id"]
            or int(w.get("offers_count") or 0) != merged["offers_count"]
            or int(w.get("in_stock") or 0) != merged["in_stock"]
            or int(w.get("min_90d") or 0) != merged["min_90d"]
            or int(w.get("max_90d") or 0) != merged["max_90d"]
            or int(w.get("history_drop_rub") or 0) != merged["history_drop_rub"]
            or int(w.get("store_spread_rub") or 0) != merged["store_spread_rub"]
        )
        if changed:
            winner_updates += 1
            stmts.append(
                "UPDATE catalog_items SET "
                f"mpn={sql_str(merged['mpn'])}, "
                f"specs_json={sql_str(merged['specs_json'])}, "
                f"benchmarks_json={sql_str(merged['benchmarks_json'])}, "
                f"description={sql_str(merged['description'])}, "
                f"image_url={sql_str(merged['image_url'])}, "
                f"best_price={int(merged['best_price'])}, "
                f"best_store_id={sql_str(merged['best_store_id'])}, "
                f"best_store_name={sql_str(merged['best_store_name'])}, "
                f"best_url={sql_str(merged['best_url'])}, "
                f"offers_count={int(merged['offers_count'])}, "
                f"in_stock={int(merged['in_stock'])}, "
                f"store_spread_rub={int(merged['store_spread_rub'])}, "
                f"store_spread_pct={float(merged['store_spread_pct']):.1f}, "
                f"min_90d={int(merged['min_90d'])}, "
                f"max_90d={int(merged['max_90d'])}, "
                f"median_90d={int(merged['median_90d'])}, "
                f"history_drop_rub={int(merged['history_drop_rub'])}, "
                f"history_drop_pct={float(merged['history_drop_pct']):.1f} "
                f"WHERE id={sql_str(wid)};"
            )

    # Chunk DELETE statements by 45 IDs per file to keep each batch small & quota-transparent
    delete_stmts: list[str] = []
    for i in range(0, len(loser_ids_all), 45):
        chunk = loser_ids_all[i : i + 45]
        in_sql = ", ".join(sql_str(x) for x in chunk)
        delete_stmts.append(
            "\n".join(
                [
                    f"DELETE FROM store_offers WHERE item_id IN ({in_sql});",
                    f"DELETE FROM price_history WHERE item_id IN ({in_sql});",
                    f"DELETE FROM catalog_fts WHERE item_id IN ({in_sql});",
                    f"DELETE FROM catalog_items WHERE id IN ({in_sql});",
                ]
            )
        )

    files: list[Path] = []
    idx = prefix_idx
    if stmts:
        for i in range(0, len(stmts), batch_rows):
            bf = DEDUP_BATCH_DIR / f"dedup_{idx:03d}_{phase_tag}_upserts.sql"
            bf.write_text("\n".join(stmts[i : i + batch_rows]) + "\n", encoding="utf-8")
            files.append(bf)
            idx += 1
    for ds in delete_stmts:
        bf = DEDUP_BATCH_DIR / f"dedup_{idx:03d}_{phase_tag}_deletes.sql"
        bf.write_text(ds + "\n", encoding="utf-8")
        files.append(bf)
        idx += 1

    print(
        f"  [{phase_tag}] groups={len(groups)}, losers={len(loser_ids_all)}, "
        f"winner_updates={winner_updates}, offer_upserts={offers_upserts}, hist_upserts={hist_upserts}, files={len(files)}",
        flush=True,
    )
    return files, idx


def generate_from_remote() -> None:
    t0 = time.perf_counter()
    env = get_windows_proxy_env()
    hw = json.loads((DATA_DIR / "hardware_catalog.json").read_text(encoding="utf-8"))
    canon_models = hw.get("components", [])
    canon_ids = {c["id"] for c in canon_models}
    canon_by_cat: dict[str, list[dict[str, Any]]] = {}
    for c in canon_models:
        canon_by_cat.setdefault(c["category"], []).append(c)

    print("Fetching remote pc_parts catalog state from D1...", flush=True)
    remote_rows: list[dict[str, Any]] = []
    for cat_chunk in (("cpu", "gpu"), ("mobo", "ram", "ssd", "hdd"), ("cooler", "psu", "case")):
        c_sql = ",".join(sql_str(c) for c in cat_chunk)
        extra_rt = ", (SELECT raw_title FROM store_offers o WHERE o.item_id = c.id ORDER BY o.price ASC LIMIT 1) AS raw_title" if "cpu" in cat_chunk else ""
        q = (
            "SELECT c.id, c.category, c.brand, c.name, c.mpn, c.specs_json, c.benchmarks_json, "
            "c.description, c.image_url, c.best_price, c.in_stock, c.tier, c.best_store_id, "
            "c.best_store_name, c.best_url, c.offers_count, c.store_spread_rub, c.store_spread_pct, "
            f"c.min_90d, c.max_90d, c.median_90d, c.history_drop_rub, c.history_drop_pct{extra_rt} "
            f"FROM catalog_items c WHERE c.category IN ({c_sql});"
        )
        remote_rows.extend(_run_remote_json_query(q, env))

    print(f"Fetched {len(remote_rows)} pc_parts rows from remote D1 in {time.perf_counter() - t0:.1f}s.", flush=True)
    groups = find_duplicate_groups(remote_rows, canon_by_cat, canon_ids)
    by_cat_cnt = collections.Counter(g["category"] for g in groups)
    by_cat_losers = collections.Counter()
    for g in groups:
        by_cat_losers[g["category"]] += len(g["losers"])
    print(f"Detected {len(groups)} duplicate groups ({sum(by_cat_losers.values())} duplicate rows) -> {dict(by_cat_losers)}", flush=True)

    affected_ids = sorted({str(g["winner"]["id"]) for g in groups} | {str(l["id"]) for g in groups for l in g["losers"]})
    offers_by_item: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    history_by_item: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    print(f"Fetching remote store_offers & price_history for {len(affected_ids)} affected IDs...", flush=True)
    for i in range(0, len(affected_ids), 180):
        chunk = affected_ids[i : i + 180]
        in_sql = ",".join(sql_str(x) for x in chunk)
        for o in _run_remote_json_query(
            f"SELECT item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, verified_at FROM store_offers WHERE item_id IN ({in_sql});",
            env,
        ):
            offers_by_item[str(o["item_id"])].append(o)
        for h in _run_remote_json_query(
            f"SELECT item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at FROM price_history WHERE item_id IN ({in_sql});",
            env,
        ):
            history_by_item[str(h["item_id"])].append(h)

    DEDUP_BATCH_DIR.mkdir(parents=True, exist_ok=True)
    for old in DEDUP_BATCH_DIR.glob("dedup_*.sql"):
        old.unlink()

    cpugpu_groups = [g for g in groups if g["category"] in ("cpu", "gpu")]
    other_groups = [g for g in groups if g["category"] not in ("cpu", "gpu")]

    _, next_idx = _emit_phase_sql(cpugpu_groups, offers_by_item, history_by_item, canon_ids, prefix_idx=1, phase_tag="cpugpu_merge")
    cache_file = DEDUP_BATCH_DIR / f"dedup_{max(50, next_idx):03d}_cache.sql"
    cache_file.write_text("DELETE FROM catalog_cache;\n", encoding="utf-8")

    if other_groups:
        other_start = max(60, next_idx + 1)
        _, end_idx = _emit_phase_sql(other_groups, offers_by_item, history_by_item, canon_ids, prefix_idx=other_start, phase_tag="other_pc_merge")
        (DEDUP_BATCH_DIR / f"dedup_{end_idx:03d}_cache_final.sql").write_text("DELETE FROM catalog_cache;\n", encoding="utf-8")

    all_files = sorted(DEDUP_BATCH_DIR.glob("dedup_*.sql"))
    print(f"Wrote {len(all_files)} dedup batch files to {DEDUP_BATCH_DIR} in {time.perf_counter() - t0:.1f}s.", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--generate-from-remote", action="store_true", help="Inspect live remote D1 and emit minimal dedup SQL batches")
    ap.add_argument("--apply-local", action="store_true", help="Apply data/dedup_batches/*.sql to local Wrangler D1")
    ap.add_argument("--apply-remote", action="store_true", help="Apply data/dedup_batches/*.sql to remote Cloudflare D1")
    ap.add_argument("--resume-from", type=str, default="", help="Resume applying from batch filename prefix")
    ap.add_argument("--max-remote-rows-written", type=int, default=15500, help="Quota safety ceiling for remote D1 rows_written")
    args = ap.parse_args()

    if args.generate_from_remote:
        generate_from_remote()

    if args.apply_local or args.apply_remote:
        env = get_windows_proxy_env()
        files = sorted(DEDUP_BATCH_DIR.glob("dedup_*.sql"))
        if not files:
            raise RuntimeError(f"No dedup SQL files found in {DEDUP_BATCH_DIR}")
        if args.resume_from:
            files = [f for f in files if f.name >= args.resume_from]

        for remote in ([False] if args.apply_local else []) + ([True] if args.apply_remote else []):
            mode = "REMOTE" if remote else "LOCAL"
            total_rw = 0
            stopped = False
            budget = D1DailyBudget(ceiling=max(1000, int(args.max_remote_rows_written))) if remote else None
            print(f"\nApplying {len(files)} dedup batches to {mode} D1...", flush=True)
            for idx, bf in enumerate(files, 1):
                if remote and "other_pc_merge" in bf.name and total_rw + 2500 > args.max_remote_rows_written:
                    print(
                        f"  [{mode}] Quota ceiling reached (total_rw={total_rw}, max={args.max_remote_rows_written}); "
                        f"stopping cleanly before {bf.name}.",
                        flush=True,
                    )
                    stopped = True
                    break
                if budget is not None:
                    try:
                        budget.check_can_write(1)
                    except D1BudgetExceededError as exc:
                        abort_on_budget(exc)
                rw = _exec_wrangler_file(bf, remote=remote, env=env)
                total_rw += rw
                if budget is not None:
                    budget.record("deduplicate_catalog", rw, bf.name)
                print(f"  [{mode}] {idx}/{len(files)} {bf.name}: rows_written={rw} (cum={total_rw})", flush=True)
            print(f"{mode} dedup {'PAUSED AT CEILING' if stopped else 'COMPLETE'}! Total rows_written={total_rw}", flush=True)


if __name__ == "__main__":
    main()
