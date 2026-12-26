"""Verifies clean fresh-install migration sequence (0001..latest) on an empty SQLite DB (K19).

Asserts that migrating an empty DB from scratch produces visible in-stock items, populated FTS5
search documents, a searchable Ryzen 5 5600 with positive price, and populated PC categories.
"""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIGRATIONS_DIR = ROOT / "migrations"


def verify_fresh_db() -> dict[str, object]:
    migs = sorted(MIGRATIONS_DIR.glob("[0-9][0-9][0-9][0-9]_*.sql"))
    conn = sqlite3.connect(":memory:")
    for mf in migs:
        conn.executescript(mf.read_text(encoding="utf-8"))

    total_items = conn.execute("SELECT COUNT(*) FROM catalog_items").fetchone()[0]
    active_offers = conn.execute("SELECT COUNT(*) FROM store_offers WHERE in_stock = 1 AND price > 0").fetchone()[0]
    visible_items = conn.execute(
        "SELECT COUNT(*) FROM catalog_items WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0"
    ).fetchone()[0]
    fts_docs = conn.execute("SELECT COUNT(*) FROM catalog_fts").fetchone()[0]
    ryzen_row = conn.execute(
        "SELECT id, name, best_price, in_stock FROM catalog_items WHERE id = 'cpu_r5_5600'"
    ).fetchone()
    fts_ryzen = conn.execute(
        "SELECT item_id FROM catalog_fts WHERE catalog_fts MATCH '\"ryzen\"* AND \"5600\"*'"
    ).fetchall()
    pc_cats = {
        r[0]: r[1]
        for r in conn.execute(
            "SELECT category, COUNT(*) FROM catalog_items WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0 "
            "AND category IN ('cpu','gpu','mobo','ram','ssd','psu','cooler','case') GROUP BY category"
        ).fetchall()
    }
    quick_check = conn.execute("PRAGMA quick_check").fetchone()[0]
    pruned_cnt = conn.execute(
        "SELECT COUNT(*) FROM catalog_items WHERE category IN ('smartphone','tv','tablet','headset','keyboard','mouse','webcam','microphone')"
    ).fetchone()[0]
    conn.close()

    assert quick_check == "ok", f"PRAGMA quick_check failed: {quick_check}"
    assert total_items > 0, "Expected catalog_items > 0"
    assert active_offers > 0, "Expected active store_offers > 0"
    assert visible_items > 0, f"Fresh DB has 0 visible items (K19)! total_items={total_items}, offers={active_offers}"
    assert fts_docs >= visible_items, f"FTS docs ({fts_docs}) < visible_items ({visible_items})"
    assert ryzen_row is not None and int(ryzen_row[2]) > 0 and int(ryzen_row[3]) == 1, f"cpu_r5_5600 invalid: {ryzen_row}"
    assert any(r[0] == "cpu_r5_5600" for r in fts_ryzen), f"FTS search for Ryzen 5600 missed cpu_r5_5600: {fts_ryzen}"
    for req_cat in ("cpu", "gpu", "mobo", "ram", "ssd", "psu", "cooler", "case"):
        assert pc_cats.get(req_cat, 0) > 0, f"PC builder category {req_cat} empty on fresh DB: {pc_cats}"
    assert pruned_cnt == 0, f"Found {pruned_cnt} removed-category rows after 0011 migration"

    return {
        "migrations_applied": [m.name for m in migs],
        "total_items": total_items,
        "active_offers": active_offers,
        "visible_items": visible_items,
        "fts_docs": fts_docs,
        "pc_categories": pc_cats,
        "ryzen_5600_price": int(ryzen_row[2]),
    }


def main() -> int:
    summary = verify_fresh_db()
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
