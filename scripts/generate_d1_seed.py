"""Generates D1 seed SQL (migrations/0002_seed_catalog.sql) from real verified JSON snapshots."""

from __future__ import annotations

import datetime
import hashlib
import json
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MIGRATIONS_DIR = ROOT / "migrations"


def sql_str(val: Any) -> str:
    s = "" if val is None else str(val)
    return "'" + s.replace("'", "''") + "'"


def build_search_text(item: dict[str, Any]) -> str:
    parts = [
        item.get("name", ""),
        item.get("brand", ""),
        item.get("mpn", ""),
        item.get("category", ""),
        item.get("vertical", ""),
        item.get("description", ""),
    ]
    specs = item.get("specs") or {}
    for k, v in specs.items():
        if isinstance(v, (str, int, float)):
            parts.append(str(v))
        elif isinstance(v, list):
            parts.extend(str(x) for x in v)
    return " ".join(p for p in parts if p).lower().replace("ё", "е")


def delta_hash(price: int, in_stock: bool, store_name: str = "", url: str = "") -> str:
    del store_name, url
    return f"{int(price)}|{1 if in_stock else 0}"


def main() -> None:
    hw = json.loads((DATA_DIR / "hardware_catalog.json").read_text(encoding="utf-8"))
    snap = json.loads((DATA_DIR / "live_verified_snapshot.json").read_text(encoding="utf-8"))
    ext = json.loads((DATA_DIR / "extended_catalog.json").read_text(encoding="utf-8"))

    now = time.time()
    day_key = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")

    lines: list[str] = [
        "-- Seed real live-verified catalog, multi-store offers, and initial daily price snapshot",
    ]

    # 1. Stores
    for s in hw.get("metadata", {}).get("stores", []):
        lines.append(
            f"INSERT OR REPLACE INTO stores (id, name, domain, delivery, live_supported) VALUES ("
            f"{sql_str(s['id'])}, {sql_str(s['name'])}, {sql_str(s.get('domain', ''))}, "
            f"{sql_str(s.get('delivery', ''))}, {1 if s.get('live_supported', True) else 0});"
        )

    # 2. All canonical items (PC parts + Monitors/Laptops)
    all_items: list[dict[str, Any]] = []
    for c in hw.get("components", []):
        all_items.append({
            "id": c["id"],
            "vertical": "pc_parts",
            "category": c["category"],
            "name": c["name"],
            "brand": c["brand"],
            "mpn": c.get("mpn", ""),
            "tier": int(c.get("tier", 2)),
            "is_trap": 1 if c.get("is_trap") else 0,
            "specs": c.get("specs", {}),
            "benchmarks": c.get("benchmarks", {}),
            "description": "",
            "image_url": "",
        })
    ALLOWED_CATEGORIES = {"gpu", "cpu", "mobo", "ram", "ssd", "hdd", "psu", "cooler", "case", "monitor", "laptop"}
    for m in ext.get("models", []):
        if m.get("category") not in ALLOWED_CATEGORIES:
            continue
        all_items.append({
            "id": m["id"],
            "vertical": m["vertical"],
            "category": m["category"],
            "name": m["name"],
            "brand": m["brand"],
            "mpn": m.get("mpn", ""),
            "tier": int(m.get("tier", 2)),
            "is_trap": 0,
            "specs": m.get("specs", {}),
            "benchmarks": m.get("benchmarks", {}),
            "description": m.get("description", ""),
            "image_url": m.get("image_url", ""),
        })

    # Attach best image_url from offers to PC parts
    all_offers = list(snap.get("offers", [])) + list(ext.get("offers", []))
    img_by_item: dict[str, str] = {}
    offers_by_item: dict[str, list[dict[str, Any]]] = {}
    for o in all_offers:
        iid = o["hardware_id"]
        offers_by_item.setdefault(iid, []).append(o)
        if o.get("image_url") and iid not in img_by_item:
            img_by_item[iid] = o["image_url"]

    valid_ids = set()
    for it in all_items:
        valid_ids.add(it["id"])
        img = it["image_url"] or img_by_item.get(it["id"], "")
        stext = build_search_text(it)
        lines.append(
            f"INSERT OR REPLACE INTO catalog_items "
            f"(id, vertical, category, name, brand, mpn, tier, is_trap, specs_json, benchmarks_json, description, image_url, search_text, updated_at) VALUES ("
            f"{sql_str(it['id'])}, {sql_str(it['vertical'])}, {sql_str(it['category'])}, "
            f"{sql_str(it['name'])}, {sql_str(it['brand'])}, {sql_str(it['mpn'])}, "
            f"{it['tier']}, {it['is_trap']}, {sql_str(json.dumps(it['specs'], ensure_ascii=False))}, "
            f"{sql_str(json.dumps(it['benchmarks'], ensure_ascii=False))}, {sql_str(it['description'])}, "
            f"{sql_str(img)}, {sql_str(stext)}, {now:.2f});"
        )

    # 3. Store offers
    offer_count = 0
    for o in all_offers:
        iid = o["hardware_id"]
        if iid not in valid_ids:
            continue
        price = int(o["price"])
        in_stock = bool(o.get("in_stock", True))
        sname = str(o["store_name"])
        url = str(o["url"])
        dh = delta_hash(price, in_stock, sname, url)
        ver = float(o.get("verified_at") or now)
        lines.append(
            f"INSERT OR REPLACE INTO store_offers "
            f"(item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) VALUES ("
            f"{sql_str(iid)}, {sql_str(o['store_id'])}, {sql_str(sname)}, {price}, {1 if in_stock else 0}, "
            f"{sql_str(url)}, {sql_str(o.get('raw_title', ''))}, {sql_str(o.get('image_url', ''))}, "
            f"{sql_str(dh)}, {ver:.2f});"
        )
        offer_count += 1

    # 4. Real Day-1 price history snapshot (strictly real verified offers, no synthetic history)
    hist_count = 0
    for iid, olist in offers_by_item.items():
        if iid not in valid_ids:
            continue
        active = [o for o in olist if o.get("in_stock", True) and int(o["price"]) > 0]
        if not active:
            continue
        active.sort(key=lambda x: int(x["price"]))
        prices = [int(o["price"]) for o in active]
        min_p = prices[0]
        max_p = prices[-1]
        avg_p = int(round(sum(prices) / len(prices)))
        best = active[0]
        lines.append(
            f"INSERT OR REPLACE INTO price_history "
            f"(item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at) VALUES ("
            f"{sql_str(iid)}, {sql_str(day_key)}, {min_p}, {avg_p}, {max_p}, "
            f"{sql_str(best['store_id'])}, {sql_str(best['store_name'])}, {len(active)}, {now:.2f});"
        )
        hist_count += 1

    # 5. Initial sync_log row
    meta = {
        "verified_at": now,
        "pc_models": len(hw.get("components", [])),
        "extended_models": len(ext.get("models", [])),
        "extended_counts": ext.get("counts", {}),
        "stores": snap.get("stores", {}),
    }
    lines.append(
        f"INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES ("
        f"'initial_live_seed', {offer_count}, {offer_count}, 0, 0, 0, {sql_str(json.dumps(meta, ensure_ascii=False))}, {now:.2f});"
    )

    out_sql = MIGRATIONS_DIR / "0002_seed_catalog.sql"
    out_sql.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Generated {out_sql} ({len(all_items)} items, {offer_count} offers, {hist_count} price_history snapshots)")


if __name__ == "__main__":
    main()
