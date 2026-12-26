"""Generate compact static JSON snapshot shards under static/_snap/ for zero-D1-read fallback.

Reads the latest verified SQL batches from data/v4_sync_batches/ (falling back to
migrations/0002_seed_catalog.sql if batches are absent) into an in-memory SQLite DB,
then writes small, fast-to-parse JSON shards used by the Cloudflare Worker whenever
Cloudflare D1 hits its daily free-tier quota or needs a zero-read edge fallback.
"""

from __future__ import annotations

import argparse
import datetime
import glob
import hashlib
import json
import re
import shutil
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.methodology import normalize_sqlite_catalog  # noqa: E402
from engine.spec_extractor import extract_rich_specs  # noqa: E402
from scripts.deduplicate_catalog import deduplicate_sqlite_connection  # noqa: E402
from scripts.verify_d1_integrity import (  # noqa: E402
    HAS_DECORATIVE_DOT_RE,
    PC_CATS,
    _clean_dots,
    audit_sqlite_integrity,
    repair_sqlite_integrity,
)

SNAP_DIR = ROOT / "static" / "_snap"
SNAPSHOT_APP_VERSION = "4.6.0"
SNAPSHOT_SCHEMA_VERSION = 12

ALLOWED_CATEGORIES = {"gpu", "cpu", "mobo", "ram", "ssd", "hdd", "psu", "cooler", "case", "monitor", "laptop"}

GROUP_TO_CATS: dict[str, list[str]] = {
    "pc_parts": ["gpu", "cpu", "mobo", "ram", "ssd", "hdd", "psu", "cooler", "case"],
    "monitors_laptops": ["monitor", "laptop"],
    "computers": ["laptop", "monitor"],
}

_PASSIVE_SERVER_GPU_RE = re.compile(
    r"\b(?:server\s+edition|tesla|h100|h200|a100|a30|l40s?|l4|b100|b200|mi\d{3})\b|quadro\s*p\d{4}\b",
    re.I,
)
_WORKSTATION_GPU_RE = re.compile(
    r"\b(?:rtx\s*pro|quadro|ada\s+generation|ai\s*pro|pro\s*ai|arc\s*pro|rtx\s*a\d{4})\b",
    re.I,
)
_FLAGSHIP_EXTRA_GPU_RE = re.compile(r"\brtx\s*(?:5090|4090|3090)\b", re.I)
_ATX3_12V_RE = re.compile(r"12vhpwr|12v-2x6|pcie\s*5|pcie5|atx\s*3|pg5", re.I)


def select_extra_builder_ids(
    rows: list[sqlite3.Row],
    offers_by_item: dict[str, list[dict[str, Any]]],
    canonical_ids: set[str],
) -> set[str]:
    """Selects non-canonical workstation GPUs, >=1300W ATX 3.x PSUs, and >=96GB DDR5 kits."""
    gpu_cands: list[tuple[int, int, str]] = []
    psu_cands: list[tuple[int, int, str, list[str]]] = []
    ram_cands: list[tuple[int, int, int, str, list[str]]] = []

    for row in rows:
        iid = row["id"]
        if iid in canonical_ids or int(row["is_trap"] or 0) == 1:
            continue
        offers = offers_by_item.get(iid, [])
        best_p = int(offers[0]["price"]) if offers else int(row["best_price"] or 0)
        if best_p <= 0:
            continue
        sp = safe_json(row["specs_json"], {})
        name = row["name"] or ""
        raw_t = offers[0]["raw_title"] if offers else ""
        title_txt = f"{name} {raw_t}".lower()
        cat = row["category"]

        if cat == "gpu":
            if _PASSIVE_SERVER_GPU_RE.search(title_txt):
                continue
            vram = int(sp.get("vram_gb") or 0)
            if vram < 20:
                continue
            if _WORKSTATION_GPU_RE.search(title_txt) or _FLAGSHIP_EXTRA_GPU_RE.search(name):
                gpu_cands.append((-vram, best_p, iid))
        elif cat == "psu":
            w = int(sp.get("wattage") or 0)
            ff = str(sp.get("form_factor") or "").upper()
            has_12v = sp.get("has_12vhpwr")
            eff_12v = bool(has_12v) if has_12v is not None else (bool(_ATX3_12V_RE.search(title_txt)) or w >= 1200)
            if w >= 1300 and eff_12v and ff not in ("SFX", "SFX-L") and not re.search(r"\bsfx(?:-l)?\b", title_txt):
                stores = [o["store_id"] for o in offers if o.get("store_id")]
                psu_cands.append((best_p, -w, iid, stores))
        elif cat == "ram":
            rt = str(sp.get("ram_type") or "").upper()
            gb = int(sp.get("gb") or 0)
            sticks = sp.get("sticks")
            ff = str(sp.get("form_factor") or "").upper()
            eff_sticks = int(sticks) if sticks is not None else (2 if gb >= 64 and ff != "SO-DIMM" else 1)
            is_srv = (
                ff in ("RDIMM", "LRDIMM")
                or bool(sp.get("is_rdimm"))
                or bool(sp.get("is_ecc"))
                or bool(re.search(r"\b(?:rdimm|lrdimm|ecc\s*reg|registered)\b|серверн", title_txt))
            )
            if (
                rt == "DDR5"
                and gb >= 96
                and eff_sticks >= 2
                and ff != "SO-DIMM"
                and not is_srv
                and "so-dimm" not in title_txt
                and "sodimm" not in title_txt
                and "ноутбук" not in title_txt
            ):
                stores = [o["store_id"] for o in offers if o.get("store_id")]
                os_score = int(row["overall_score"] or 50)
                ram_cands.append((best_p, -gb, -os_score, iid, stores))

    gpu_cands.sort()
    selected: set[str] = {iid for _, _, iid in gpu_cands[:24]}

    # Guarantee cheapest >=1300W ATX 3.x PSU per store, then fill remaining slots up to 10 by highest wattage
    psu_cands.sort()
    selected_psus: list[str] = []
    seen_psu_stores: set[str] = set()
    for _, _, iid, stores in psu_cands:
        if any(s not in seen_psu_stores for s in stores) and len(selected_psus) < 10:
            selected_psus.append(iid)
            seen_psu_stores.update(stores)
    for _, neg_w, iid, _ in sorted(psu_cands, key=lambda t: (t[1], t[0])):
        if len(selected_psus) >= 10:
            break
        if iid not in selected_psus:
            selected_psus.append(iid)
    selected.update(selected_psus)

    rams_128_by_price = sorted([r for r in ram_cands if -r[1] >= 128], key=lambda t: (t[0], t[1], t[3]))
    selected_rams: list[str] = []
    seen_ram_stores: set[str] = set()
    for _, _, _, iid, stores in rams_128_by_price:
        if len(selected_rams) >= 8:
            break
        if any(s not in seen_ram_stores for s in stores):
            selected_rams.append(iid)
            seen_ram_stores.update(stores)
    for _, _, _, iid, _ in sorted(rams_128_by_price, key=lambda t: (t[1], t[2], t[0], t[3])):
        if len(selected_rams) >= 5:
            break
        if iid not in selected_rams:
            selected_rams.append(iid)
    for _, _, _, iid, _ in sorted(ram_cands, key=lambda t: (t[0], t[1], t[3])):
        if len(selected_rams) >= 8:
            break
        if iid not in selected_rams:
            selected_rams.append(iid)
    selected.update(selected_rams)
    return selected


def safe_json(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


def write_json(path: Path, payload: Any) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text, encoding="utf-8")
    return len(text.encode("utf-8"))


def build_in_memory_db(source_sqlite: Path | None = None) -> tuple[sqlite3.Connection, str]:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    if source_sqlite is not None:
        src = sqlite3.connect(str(source_sqlite))
        try:
            src.backup(conn)
        finally:
            src.close()
        return conn, f"sqlite:{source_sqlite.name}"

    for mig in (
        "migrations/0001_init.sql",
        "migrations/0003_v4_schema.sql",
        "migrations/0005_admin_telemetry.sql",
        "migrations/0006_d1_read_optimization.sql",
        "migrations/0007_dns_store.sql",
        "migrations/0008_d1_write_optimization.sql",
        "migrations/0009_audit_hardening.sql",
        "migrations/0011_prune_categories_and_locations.sql",
    ):
        mig_path = ROOT / mig
        if mig_path.exists():
            conn.executescript(mig_path.read_text(encoding="utf-8"))

    batches = sorted(glob.glob(str(ROOT / "data" / "v4_sync_batches" / "batch_*.sql")))
    if batches:
        source_mode = "batches"
        for bf in batches:
            body = Path(bf).read_text(encoding="utf-8")
            conn.executescript("BEGIN;\n" + body + "\nCOMMIT;")
    else:
        source_mode = "seed_bootstrap"
        for fallback_mig in ("migrations/0002_seed_catalog.sql", "migrations/0010_bootstrap_materialized.sql"):
            fp = ROOT / fallback_mig
            if fp.exists():
                conn.executescript("BEGIN;\n" + fp.read_text(encoding="utf-8") + "\nCOMMIT;")

    dns_batches = sorted(glob.glob(str(ROOT / "data" / "dns_import_batches" / "dns_batch_*.sql")))
    for dbf in dns_batches:
        if dbf.endswith("_schema.sql"):
            continue
        body = Path(dbf).read_text(encoding="utf-8")
        conn.executescript("BEGIN;\n" + body + "\nCOMMIT;")

    dns_delta_batches = sorted(glob.glob(str(ROOT / "data" / "dns_delta_batches" / "dns_delta_*.sql")))
    for dbf in dns_delta_batches:
        if dbf.endswith("_schema.sql"):
            continue
        body = Path(dbf).read_text(encoding="utf-8")
        conn.executescript("BEGIN;\n" + body + "\nCOMMIT;")

    if source_sqlite is None:
        conn.execute(
            "DELETE FROM price_history WHERE item_id IN (SELECT id FROM catalog_items WHERE category IN ('smartphone','tv','tablet','headset','keyboard','mouse','webcam','microphone'))"
        )
        conn.execute(
            "DELETE FROM store_offers WHERE item_id IN (SELECT id FROM catalog_items WHERE category IN ('smartphone','tv','tablet','headset','keyboard','mouse','webcam','microphone'))"
        )
        conn.execute(
            "DELETE FROM catalog_fts WHERE item_id IN (SELECT id FROM catalog_items WHERE category IN ('smartphone','tv','tablet','headset','keyboard','mouse','webcam','microphone'))"
        )
        conn.execute(
            "DELETE FROM catalog_items WHERE category IN ('smartphone','tv','tablet','headset','keyboard','mouse','webcam','microphone')"
        )
    return conn, source_mode


def pack_item(row: sqlite3.Row, offers: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "v": row["vertical"] or "pc_parts",
        "c": row["category"],
        "n": _clean_dots(row["name"]),
        "b": row["brand"],
        "m": row["mpn"] or "",
        "t": int(row["tier"] or 2),
        "tr": int(row["is_trap"] or 0),
        "sp": safe_json(row["specs_json"], {}),
        "bm": safe_json(row["benchmarks_json"], {}),
        "d": _clean_dots(row["description"] or ""),
        "im": row["image_url"] or "",
        "bp": int(row["best_price"] or 0),
        "bsi": row["best_store_id"] or "",
        "bsn": row["best_store_name"] or "",
        "bu": row["best_url"] or "",
        "oc": int(row["offers_count"] or len(offers)),
        "st": int(row["in_stock"] or (1 if offers else 0)),
        "os": int(row["overall_score"] or 50),
        "vi": float(row["value_index"] or 0),
        "sr": int(row["store_spread_rub"] or 0),
        "spct": float(row["store_spread_pct"] or 0),
        "dr": int(row["history_drop_rub"] or 0),
        "dpct": float(row["history_drop_pct"] or 0),
        "mn": int(row["min_90d"] or row["best_price"] or 0),
        "mx": int(row["max_90d"] or row["best_price"] or 0),
        "md": int(row["median_90d"] or row["best_price"] or 0),
        "ua": float(row["updated_at"] or 0),
        "of": [
            [
                o["store_id"],
                o["store_name"],
                int(o["price"]),
                o["url"],
                o["raw_title"],
                o["image_url"],
                float(o["verified_at"] or 0),
            ]
            for o in offers
        ],
    }


def build_snapshot(
    *,
    source_sqlite: Path | None = None,
    out_dir: Path = SNAP_DIR,
    allow_drop: bool = False,
    min_items: int = 100,
    min_per_pc_cat: int = 3,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    conn, source_mode = build_in_memory_db(source_sqlite=source_sqlite)
    cur = conn.cursor()

    hw_path = ROOT / "data" / "hardware_catalog.json"
    hw_data = json.loads(hw_path.read_text(encoding="utf-8"))
    canonical_list = hw_data.get("components", [])
    canonical_by_id = {c["id"]: c for c in canonical_list if c.get("id")}
    canonical_ids = set(canonical_by_id.keys())
    canon_by_cat: dict[str, list[dict[str, Any]]] = {}
    for c in canonical_list:
        if c.get("category"):
            canon_by_cat.setdefault(c["category"], []).append(c)

    dedup_stats = deduplicate_sqlite_connection(conn, canon_by_cat, canonical_ids)
    if dedup_stats["groups_merged"]:
        print(
            f"Deduplicated in-memory catalog: merged {dedup_stats['groups_merged']} groups "
            f"(removed {dedup_stats['rows_removed']} duplicate rows -> {dedup_stats['by_category']})",
            flush=True,
        )

    # Overlay latest canonical specs & PassMark benchmarks, and re-extract rich non-fabricated specs across all items
    raw_title_by_id: dict[str, str] = {}
    for orow in cur.execute("SELECT item_id, raw_title FROM store_offers WHERE raw_title != '' ORDER BY price ASC").fetchall():
        if orow["item_id"] not in raw_title_by_id:
            raw_title_by_id[orow["item_id"]] = orow["raw_title"]

    dns_enriched_ids: set[str] = {
        r[0] for r in cur.execute("SELECT DISTINCT item_id FROM store_offers WHERE store_id = 'dns'").fetchall()
    }
    dns_enriched_ids.update(
        r[0] for r in cur.execute("SELECT id FROM catalog_items WHERE id LIKE '%\\_dns\\_%' ESCAPE '\\'").fetchall()
    )

    overlay_updates: list[tuple[str, str, int, int, str]] = []
    canonical_count = 0
    for row in cur.execute("SELECT id, category, name, description, specs_json, benchmarks_json, tier, is_trap FROM catalog_items").fetchall():
        iid = row["id"]
        canon = canonical_by_id.get(iid)
        old_sp = safe_json(row["specs_json"], {})
        old_bm = safe_json(row["benchmarks_json"], {})
        rt = raw_title_by_id.get(iid, "")

        if canon:
            canonical_count += 1
            base_sp = {**old_sp, **(canon.get("specs") or {})}
            merged_sp = extract_rich_specs(
                row["category"],
                canon.get("name") or row["name"],
                row["description"] or "",
                rt,
                existing_specs=base_sp,
                is_canonical=True,
                preserve_existing=(iid in dns_enriched_ids),
            )
            merged_bm = {**old_bm, **(canon.get("benchmarks") or {})}
            tier_val = int(canon.get("tier") or row["tier"] or 2)
            trap_val = 1 if canon.get("is_trap") else int(row["is_trap"] or 0)
        else:
            merged_sp = extract_rich_specs(
                row["category"],
                row["name"],
                row["description"] or "",
                rt,
                existing_specs=old_sp,
                is_canonical=False,
                preserve_existing=(iid in dns_enriched_ids),
            )
            merged_bm = old_bm
            tier_val = int(row["tier"] or 2)
            trap_val = int(row["is_trap"] or 0)

        overlay_updates.append((
            json.dumps(merged_sp, ensure_ascii=False),
            json.dumps(merged_bm, ensure_ascii=False),
            tier_val,
            trap_val,
            iid,
        ))
    if overlay_updates:
        cur.executemany(
            "UPDATE catalog_items SET specs_json = ?, benchmarks_json = ?, tier = ?, is_trap = ? WHERE id = ?",
            overlay_updates,
        )
    repair_report = repair_sqlite_integrity(conn, hw_catalog_path=hw_path, recompute_normalization=True)
    norm_stats = {"items_normalized": repair_report["items_normalized"]}
    print(
        f"Normalized & integrity-repaired {norm_stats['items_normalized']} items "
        f"(K01 deactivated={repair_report['k01_deactivated']}, dup_urls={repair_report['dup_url_deactivated']}, overlay={len(overlay_updates)}, canonical={canonical_count})"
    )

    # Load all active offers grouped by item_id, plus per-store builder/monitor counts
    offers_by_item: dict[str, list[dict[str, Any]]] = {}
    store_counts: dict[str, dict[str, Any]] = {}
    pc_store_items: dict[str, set[str]] = {}
    monitor_store_items: dict[str, set[str]] = {}
    item_cat_trap: dict[str, tuple[str, int]] = {
        r["id"]: (r["category"], int(r["is_trap"] or 0))
        for r in cur.execute("SELECT id, category, is_trap FROM catalog_items WHERE in_stock = 1 AND best_price > 0").fetchall()
    }
    for o in cur.execute("SELECT * FROM store_offers WHERE in_stock = 1 AND price > 0 ORDER BY price ASC"):
        od = dict(o)
        iid = od["item_id"]
        sid = od["store_id"]
        offers_by_item.setdefault(iid, []).append(od)
        sc = store_counts.setdefault(
            sid, {"cnt": 0, "last_ver": 0.0, "name": od["store_name"]}
        )
        sc["cnt"] += 1
        v = float(od.get("verified_at") or 0)
        if v > sc["last_ver"]:
            sc["last_ver"] = v
        if iid in canonical_ids and iid in item_cat_trap:
            pc_store_items.setdefault(sid, set()).add(iid)
        cat_trap = item_cat_trap.get(iid)
        if cat_trap and cat_trap[0] == "monitor" and cat_trap[1] == 0:
            monitor_store_items.setdefault(sid, set()).add(iid)

    extra_gpu_rows = cur.execute(
        "SELECT * FROM catalog_items WHERE in_stock = 1 AND is_trap = 0 AND category = 'gpu' AND best_price >= 220000 ORDER BY best_price DESC LIMIT 40"
    ).fetchall()
    extra_psu_rows = cur.execute(
        "SELECT * FROM catalog_items WHERE in_stock = 1 AND is_trap = 0 AND category = 'psu' ORDER BY overall_score DESC, value_index DESC, best_price ASC LIMIT 35"
    ).fetchall()
    extra_ram_rows = cur.execute(
        "SELECT * FROM catalog_items WHERE in_stock = 1 AND is_trap = 0 AND category = 'ram' AND best_price >= 170000 ORDER BY best_price DESC LIMIT 25"
    ).fetchall()
    all_active_pc_rows = [*extra_gpu_rows, *extra_psu_rows, *extra_ram_rows]
    extra_builder_ids = select_extra_builder_ids(all_active_pc_rows, offers_by_item, canonical_ids)
    builder_ids = canonical_ids | extra_builder_ids
    for iid in extra_builder_ids:
        for od in offers_by_item.get(iid, []):
            pc_store_items.setdefault(od["store_id"], set()).add(iid)

    # Load stores & pickup locations
    stores: list[dict[str, Any]] = []
    seen_stores: set[str] = set()
    for s in cur.execute("SELECT * FROM stores"):
        sd = dict(s)
        sid = sd["id"]
        seen_stores.add(sid)
        sc = store_counts.get(sid)
        stores.append(
            {
                "id": sid,
                "name": sd["name"],
                "domain": sd.get("domain") or "",
                "delivery": _clean_dots(sd.get("delivery") or ""),
                "live_supported": int(sd.get("live_supported") or 1),
                "in_stock_models": sc["cnt"] if sc else 0,
                "pc_in_stock_models": len(pc_store_items.get(sid, ())),
                "monitor_in_stock_models": len(monitor_store_items.get(sid, ())),
                "verified_at": sc["last_ver"] if sc else 0,
                "rating": float(sd.get("rating") or 4.6),
                "years_on_market": int(sd.get("years_on_market") or 10),
                "warranty_note": _clean_dots(sd.get("warranty_note") or "Официальная гарантия"),
                "pickup_cities": safe_json(sd.get("pickup_cities_json"), ["moscow"]),
            }
        )
    for sid, sc in store_counts.items():
        if sid not in seen_stores:
            stores.append(
                {
                    "id": sid,
                    "name": sc["name"] or sid,
                    "domain": "",
                    "delivery": "Импортированный YML-фид",
                    "live_supported": 1,
                    "in_stock_models": sc["cnt"],
                    "pc_in_stock_models": len(pc_store_items.get(sid, ())),
                    "monitor_in_stock_models": len(monitor_store_items.get(sid, ())),
                    "verified_at": sc["last_ver"],
                    "rating": 4.5,
                    "years_on_market": 5,
                    "warranty_note": "Гарантия партнёрского магазина",
                    "pickup_cities": ["moscow"],
                }
            )

    store_locations = [dict(r) for r in cur.execute("SELECT * FROM store_locations")]

    sync_row = cur.execute("SELECT * FROM sync_log ORDER BY id DESC LIMIT 1").fetchone()
    last_sync: dict[str, Any] | None = None
    if sync_row:
        sr = dict(sync_row)
        meta = safe_json(sr.get("meta_json"), {})
        last_sync = {**sr, "meta": meta, "verified_at": float(meta.get("verified_at") or sr.get("synced_at") or 0)}

    # Load all active non-trap catalog items + canonical PC parts
    all_rows = cur.execute(
        "SELECT * FROM catalog_items WHERE in_stock = 1 AND best_price > 0 ORDER BY value_index DESC, offers_count DESC, best_price ASC"
    ).fetchall()

    counts: dict[str, int] = {}
    vertical_counts: dict[str, int] = {}
    prices_by_cat: dict[str, list[int]] = {}
    brands_by_cat: dict[str, dict[str, int]] = {"all": {}}
    by_category: dict[str, list[dict[str, Any]]] = {}
    pc_builder_items: list[dict[str, Any]] = []
    search_index: list[str] = []
    id_cat: dict[str, str] = {}
    packed_non_trap: list[dict[str, Any]] = []
    pc_in_stock = 0

    for row in all_rows:
        iid = row["id"]
        cat = row["category"]
        if cat not in ALLOWED_CATEGORIES:
            continue
        vert = row["vertical"] or "pc_parts"
        offers = offers_by_item.get(iid, [])
        packed = pack_item(row, offers)
        id_cat[iid] = cat

        if iid in builder_ids:
            pc_builder_items.append(packed)
            pc_in_stock += 1

        if int(row["is_trap"] or 0) == 1:
            by_category.setdefault(cat, []).append(packed)
            continue

        counts[cat] = counts.get(cat, 0) + 1
        vertical_counts[vert] = vertical_counts.get(vert, 0) + 1
        bp = int(row["best_price"] or 0)
        if bp > 0:
            prices_by_cat.setdefault(cat, []).append(bp)
        br = row["brand"] or "Другой"
        brands_by_cat["all"][br] = brands_by_cat["all"].get(br, 0) + 1
        bcat = brands_by_cat.setdefault(cat, {})
        bcat[br] = bcat.get(br, 0) + 1

        by_category.setdefault(cat, []).append(packed)
        packed_non_trap.append(packed)

        stext = f"{row['name']} {row['brand']} {row['mpn']} {cat}".lower().replace("ё", "е")
        stext = " ".join(stext.split())[:130].replace("\t", " ").replace("\n", " ")
        store_ids = ",".join(o["store_id"] for o in offers)
        search_index.append(
            f"{iid}\t{cat}\t{vert}\t{br}\t{int(row['best_price'] or 0)}\t{round(float(row['value_index'] or 0), 2)}\t"
            f"{int(row['overall_score'] or 50)}\t{round(float(row['store_spread_pct'] or 0), 1)}\t"
            f"{round(float(row['history_drop_pct'] or 0), 1)}\t{store_ids}\t{stext}"
        )

    # Also include group brand facets
    for grp, gcats in GROUP_TO_CATS.items():
        gb: dict[str, int] = {}
        for c in gcats:
            for br, cnt in brands_by_cat.get(c, {}).items():
                gb[br] = gb.get(br, 0) + cnt
        brands_by_cat[grp] = gb

    brands_top: dict[str, list[dict[str, Any]]] = {}
    for k, bm in brands_by_cat.items():
        top = sorted(bm.items(), key=lambda kv: (-kv[1], kv[0]))[:24]
        brands_top[k] = [{"name": n, "count": c} for n, c in top]

    # Enforce SQLite / catalog integrity BEFORE writing or swapping output (K25)
    integrity = audit_sqlite_integrity(conn, hw_catalog_path=hw_path, min_per_pc_cat=min_per_pc_cat)
    conn.close()
    if not integrity["ok"]:
        raise RuntimeError(f"Snapshot regression gate failed (integrity): {integrity['issues']}")
    if len(packed_non_trap) < min_items:
        raise RuntimeError(f"Snapshot regression gate failed: items={len(packed_non_trap)} < min_items={min_items}")
    for req_cat in PC_CATS:
        if counts.get(req_cat, 0) < min_per_pc_cat:
            raise RuntimeError(
                f"Snapshot regression gate failed: PC category '{req_cat}' has {counts.get(req_cat, 0)} < {min_per_pc_cat} items"
            )

    if not allow_drop and (out_dir / "meta.json").exists():
        try:
            prev_meta = json.loads((out_dir / "meta.json").read_text(encoding="utf-8"))
        except Exception:
            prev_meta = {}
        prev_total = int(prev_meta.get("totalInStock") or 0)
        if prev_total >= 100 and len(packed_non_trap) < int(prev_total * 0.65):
            raise RuntimeError(
                f"Snapshot regression gate failed: item count dropped >35% ({len(packed_non_trap)} vs previous {prev_total}). Pass --allow-drop if intentional."
            )
        prev_counts = prev_meta.get("counts") or {}
        for prev_cat, prev_cnt in prev_counts.items():
            if prev_cat in ALLOWED_CATEGORIES and int(prev_cnt or 0) >= 5 and counts.get(prev_cat, 0) == 0:
                raise RuntimeError(
                    f"Snapshot regression gate failed: previously populated category '{prev_cat}' ({prev_cnt} items) vanished."
                )

    category_stats: dict[str, dict[str, int]] = {}
    for c_name, plist in prices_by_cat.items():
        plist.sort()
        n = len(plist)
        mid = plist[n // 2] if n % 2 == 1 else int(round((plist[n // 2 - 1] + plist[n // 2]) / 2))
        category_stats[c_name] = {
            "count": n,
            "median_price": mid,
            "min_price": plist[0],
        }

    staging_dir = out_dir.parent / f".{out_dir.name}.tmp"
    staging_cat_dir = staging_dir / "cat"
    backup_dir = out_dir.parent / f".{out_dir.name}.bak"
    if staging_dir.exists():
        shutil.rmtree(staging_dir)
    staging_cat_dir.mkdir(parents=True, exist_ok=True)

    try:
        generated_at = round(time.time(), 2)
        generated_at_iso = datetime.datetime.fromtimestamp(generated_at, datetime.timezone.utc).isoformat().replace("+00:00", "Z")
        total_bytes = 0
        total_bytes += write_json(
            staging_dir / "meta.json",
            {
                "generated_at": generated_at,
                "generated_at_iso": generated_at_iso,
                "app_version": SNAPSHOT_APP_VERSION,
                "schema_version": SNAPSHOT_SCHEMA_VERSION,
                "source_mode": source_mode,
                "counts": counts,
                "categoryStats": category_stats,
                "verticalCounts": vertical_counts,
                "totalInStock": sum(counts.values()),
                "pcInStock": pc_in_stock,
                "stores": stores,
                "store_locations": store_locations,
                "lastSync": last_sync,
                "brands": brands_top,
            },
        )

        total_bytes += write_json(staging_dir / "pc_builder.json", {"items": pc_builder_items, "lastSync": last_sync})

        # Precompute top catalog slices for instant unfiltered "all" view
        sorts = {
            "value_desc": sorted(packed_non_trap, key=lambda x: (-x["vi"], -x["oc"], x["bp"]))[:60],
            "price_asc": sorted(packed_non_trap, key=lambda x: (x["bp"], -x["vi"]))[:60],
            "price_desc": sorted(packed_non_trap, key=lambda x: (-x["bp"], -x["vi"]))[:60],
            "score_desc": sorted(packed_non_trap, key=lambda x: (-x["os"], x["bp"]))[:60],
            "deal_desc": sorted(packed_non_trap, key=lambda x: (-max(x["dpct"], x["spct"]), -x["oc"], x["bp"]))[:60],
        }
        top_items_map: dict[str, dict[str, Any]] = {}
        top_orders: dict[str, list[str]] = {}
        for sk, slist in sorts.items():
            top_orders[sk] = [it["id"] for it in slist]
            for it in slist:
                top_items_map[it["id"]] = it
        total_bytes += write_json(
            staging_dir / "top_catalog.json",
            {"total": len(packed_non_trap), "orders": top_orders, "items": top_items_map},
        )

        # Precompute deals feed
        hist_drops = [x for x in packed_non_trap if x["dpct"] >= 2]
        store_spreads = [x for x in packed_non_trap if x["spct"] >= 4]
        val_leaders = [x for x in packed_non_trap if x["os"] >= 65]
        all_deal_candidates = [x for x in packed_non_trap if x["dpct"] >= 2 or x["spct"] >= 4 or x["os"] >= 60]
        all_deal_candidates.sort(
            key=lambda x: (
                -(3 if x["dpct"] >= 2 else (2 if x["spct"] >= 4 else 1)),
                -max(x["dpct"], x["spct"]),
                -x["vi"],
            )
        )
        hist_drops.sort(key=lambda x: (-x["dpct"], -x["dr"]))
        store_spreads.sort(key=lambda x: (-x["spct"], -x["sr"]))
        val_leaders.sort(key=lambda x: (-x["vi"], -x["os"]))

        def count_cats(arr: list[dict[str, Any]]) -> dict[str, int]:
            out: dict[str, int] = {}
            for x in arr:
                out[x["c"]] = out.get(x["c"], 0) + 1
            return out

        deals_pool_map: dict[str, dict[str, Any]] = {}
        for arr in (all_deal_candidates[:120], hist_drops[:120], store_spreads[:120], val_leaders[:120]):
            for x in arr:
                deals_pool_map[x["id"]] = x
        by_cat_deals: dict[str, list[dict[str, Any]]] = {}
        for x in all_deal_candidates:
            bucket = by_cat_deals.setdefault(x["c"], [])
            if len(bucket) < 18:
                bucket.append(x)
                deals_pool_map[x["id"]] = x

        total_bytes += write_json(
            staging_dir / "deals.json",
            {
                "summary": {
                    "total_tracked": len(packed_non_trap),
                    "history_drops": len(hist_drops),
                    "store_spreads": len(store_spreads),
                    "value_leaders": len(val_leaders),
                },
                "cat_counts": {
                    "all": count_cats(all_deal_candidates),
                    "history_drop": count_cats(hist_drops),
                    "store_spread": count_cats(store_spreads),
                    "value_leader": count_cats([x for x in packed_non_trap if x["os"] >= 55]),
                },
                "items": list(deals_pool_map.values()),
            },
        )

        si_path = staging_dir / "search_index.tsv"
        si_text = "\n".join(search_index)
        si_path.write_text(si_text, encoding="utf-8")
        total_bytes += len(si_text.encode("utf-8"))
        total_bytes += write_json(staging_dir / "id_cat.json", id_cat)

        for cat, items in by_category.items():
            total_bytes += write_json(staging_cat_dir / f"{cat}.json", items)

        # Build SHA-256 manifest and verify zero middle dots across every generated shard
        manifest_files: dict[str, dict[str, Any]] = {}
        for fpath in sorted(p for p in staging_dir.rglob("*") if p.is_file()):
            raw_bytes = fpath.read_bytes()
            txt = raw_bytes.decode("utf-8", errors="ignore")
            if HAS_DECORATIVE_DOT_RE.search(txt):
                raise RuntimeError(f"Snapshot regression gate failed: decorative middle dot found in {fpath.name}")
            rel = fpath.relative_to(staging_dir).as_posix()
            manifest_files[rel] = {
                "bytes": len(raw_bytes),
                "sha256": hashlib.sha256(raw_bytes).hexdigest(),
            }

        manifest = {
            "app_version": SNAPSHOT_APP_VERSION,
            "schema_version": SNAPSHOT_SCHEMA_VERSION,
            "generated_at": generated_at,
            "generated_at_iso": generated_at_iso,
            "source_mode": source_mode,
            "total_items": len(packed_non_trap),
            "pc_builder_items": len(pc_builder_items),
            "categories": counts,
            "files": manifest_files,
        }
        total_bytes += write_json(staging_dir / "manifest.json", manifest)

        # Atomic directory swap with rollback protection
        if backup_dir.exists():
            shutil.rmtree(backup_dir)
        out_dir.parent.mkdir(parents=True, exist_ok=True)
        if out_dir.exists():
            out_dir.replace(backup_dir)
        try:
            staging_dir.replace(out_dir)
        except Exception:
            if backup_dir.exists() and not out_dir.exists():
                backup_dir.replace(out_dir)
            raise
        if backup_dir.exists():
            shutil.rmtree(backup_dir)
    except Exception:
        if staging_dir.exists():
            shutil.rmtree(staging_dir, ignore_errors=True)
        raise

    dt = time.perf_counter() - t0
    print(
        f"Generated atomic static snapshots in {out_dir} (mode={source_mode}, {len(by_category)} category shards, "
        f"{len(packed_non_trap)} items, {len(pc_builder_items)} PC builder items, "
        f"{total_bytes / 1024:.1f} KB total) in {dt:.2f}s"
    )
    return {
        "out_dir": str(out_dir),
        "source_mode": source_mode,
        "categories": len(by_category),
        "total_items": len(packed_non_trap),
        "pc_builder_items": len(pc_builder_items),
        "total_bytes": total_bytes,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Build atomic verified static fallback snapshots in static/_snap/")
    ap.add_argument("--source-sqlite", type=str, default="", help="Optional local SQLite DB path to snapshot from")
    ap.add_argument("--out-dir", type=str, default="", help="Optional output snapshot directory (default: static/_snap)")
    ap.add_argument("--allow-drop", action="store_true", help="Allow more than 35 pct item drop compared to previous snapshot")
    ap.add_argument("--min-items", type=int, default=100, help="Minimum required in-stock non-trap items")
    args = ap.parse_args()

    try:
        build_snapshot(
            source_sqlite=Path(args.source_sqlite) if args.source_sqlite else None,
            out_dir=Path(args.out_dir) if args.out_dir else SNAP_DIR,
            allow_drop=args.allow_drop,
            min_items=args.min_items,
        )
        return 0
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
