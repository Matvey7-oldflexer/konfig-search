"""Two-contour multi-store SQLite catalog store with verified live Russian retail offers.

Contour 1 (Slow): Canonical hardware models, specs, match_rules, and benchmarks.
Contour 2 (Fast): Multi-store verified live offers (hardware_id, store_id) -> (price, in_stock, url, image_url, verified_at).

ZERO FABRICATED PRICES: Only components with at least one verified in_stock=True offer
are returned as available to the solver!
"""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Iterator

from .delivery import RussiaCityDirectory
from .models import Component


class CatalogStore:
    """Manages canonical hardware models and multi-store verified live offers."""

    def __init__(
        self,
        catalog_json_path: str | Path,
        db_path: str | Path | None = None,
        snapshot_path: str | Path | None = None,
    ):
        self.catalog_json_path = Path(catalog_json_path)
        self.db_path = Path(db_path) if db_path else self.catalog_json_path.parent / "pc_builder_v2.sqlite3"
        self.snapshot_path = (
            Path(snapshot_path)
            if snapshot_path
            else self.catalog_json_path.parent / "live_verified_snapshot.json"
        )
        self._lock = threading.RLock()
        self._version = 0
        self._cache: dict[str, dict[str, list[Component]]] = {}
        self._cities_meta: list[dict[str, Any]] = []
        self._stores_meta: list[dict[str, Any]] = []
        self._raw_models: list[dict[str, Any]] = []
        self.city_directory = RussiaCityDirectory(self.catalog_json_path.parent / "russia_cities.json")
        self._init_db()
        self._sync_canonical_models()
        self._load_snapshot_if_needed()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS cities (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    delivery_note TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS stores (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    domain TEXT NOT NULL DEFAULT '',
                    delivery TEXT NOT NULL DEFAULT '',
                    live_supported INTEGER NOT NULL DEFAULT 1
                );

                CREATE TABLE IF NOT EXISTS hardware_models (
                    id TEXT PRIMARY KEY,
                    category TEXT NOT NULL,
                    name TEXT NOT NULL,
                    brand TEXT NOT NULL,
                    mpn TEXT NOT NULL,
                    tier INTEGER NOT NULL,
                    is_trap INTEGER NOT NULL DEFAULT 0,
                    specs_json TEXT NOT NULL,
                    benchmarks_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_hw_category ON hardware_models(category);
                CREATE INDEX IF NOT EXISTS idx_hw_mpn ON hardware_models(mpn);

                CREATE TABLE IF NOT EXISTS store_offers (
                    hardware_id TEXT NOT NULL,
                    store_id TEXT NOT NULL,
                    store_name TEXT NOT NULL,
                    price INTEGER NOT NULL,
                    in_stock INTEGER NOT NULL DEFAULT 1,
                    url TEXT NOT NULL,
                    raw_title TEXT NOT NULL DEFAULT '',
                    image_url TEXT NOT NULL DEFAULT '',
                    delta_hash TEXT NOT NULL,
                    verified_at REAL NOT NULL,
                    PRIMARY KEY (hardware_id, store_id),
                    FOREIGN KEY (hardware_id) REFERENCES hardware_models(id)
                );
                CREATE INDEX IF NOT EXISTS idx_offers_stock_price
                    ON store_offers(in_stock, price);

                CREATE TABLE IF NOT EXISTS sync_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source TEXT NOT NULL,
                    matched INTEGER NOT NULL,
                    updated INTEGER NOT NULL,
                    unchanged INTEGER NOT NULL,
                    unmatched INTEGER NOT NULL,
                    duration_ms REAL NOT NULL,
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    synced_at REAL NOT NULL
                );
                """
            )

    @staticmethod
    def _delta_hash(price: int, in_stock: bool, store_name: str, url: str) -> str:
        raw = f"{price}|{int(in_stock)}|{store_name}|{url}"
        return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]

    def _sync_canonical_models(self) -> None:
        raw = json.loads(self.catalog_json_path.read_text(encoding="utf-8"))
        meta = raw.get("metadata", {})
        cities = meta.get("cities", [])
        stores = meta.get("stores", [])
        components = raw.get("components", [])
        self._raw_models = components

        with self._lock, self._connect() as conn:
            for c in cities:
                conn.execute(
                    "INSERT OR REPLACE INTO cities (id, name, delivery_note) VALUES (?, ?, ?)",
                    (c["id"], c["name"], c.get("delivery_note", "")),
                )
            for s in stores:
                conn.execute(
                    "INSERT OR REPLACE INTO stores (id, name, domain, delivery, live_supported) VALUES (?, ?, ?, ?, ?)",
                    (s["id"], s["name"], s.get("domain", ""), s.get("delivery", ""), 1 if s.get("live_supported", True) else 0),
                )
            for item in components:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO hardware_models
                        (id, category, name, brand, mpn, tier, is_trap, specs_json, benchmarks_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        item["id"],
                        item["category"],
                        item["name"],
                        item["brand"],
                        item["mpn"],
                        int(item["tier"]),
                        1 if item.get("is_trap") else 0,
                        json.dumps(item.get("specs", {}), ensure_ascii=False),
                        json.dumps(item.get("benchmarks", {}), ensure_ascii=False),
                    ),
                )
            self._cities_meta = [dict(r) for r in conn.execute("SELECT * FROM cities").fetchall()]
            self._stores_meta = [dict(r) for r in conn.execute("SELECT * FROM stores").fetchall()]

    def _load_snapshot_if_needed(self) -> None:
        with self._lock, self._connect() as conn:
            cnt = conn.execute("SELECT COUNT(*) FROM store_offers").fetchone()[0]
        if cnt == 0 and self.snapshot_path.is_file():
            snap = json.loads(self.snapshot_path.read_text(encoding="utf-8"))
            offers = snap.get("offers", [])
            if offers:
                self.replace_live_offers(
                    offers=offers,
                    source_label="live_verified_snapshot",
                    meta={
                        "verified_at": snap.get("verified_at"),
                        "stores": snap.get("stores", {}),
                        "total_raw_listings": snap.get("total_raw_listings", 0),
                    },
                    write_snapshot=False,
                )

    def _invalidate_cache(self) -> None:
        self._version += 1
        self._cache.clear()

    @property
    def version(self) -> int:
        return self._version

    def get_raw_models(self) -> list[dict[str, Any]]:
        return list(self._raw_models)

    def list_cities(self) -> list[dict[str, Any]]:
        return self.city_directory.list_popular()

    def search_cities(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        return self.city_directory.search(query, limit=limit)

    @property
    def total_cities_count(self) -> int:
        return self.city_directory.total_count

    def list_stores(self) -> list[dict[str, Any]]:
        """Returns configured Russian stores with live verified offer counts."""
        with self._lock, self._connect() as conn:
            counts = {
                r["store_id"]: (int(r["cnt"]), float(r["last_ver"] or 0))
                for r in conn.execute(
                    "SELECT store_id, COUNT(*) AS cnt, MAX(verified_at) AS last_ver FROM store_offers WHERE in_stock = 1 GROUP BY store_id"
                ).fetchall()
            }
            rows = [dict(r) for r in conn.execute("SELECT * FROM stores").fetchall()]
        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        for r in rows:
            sid = r["id"]
            seen.add(sid)
            cnt, last_v = counts.get(sid, (0, 0.0))
            r["in_stock_models"] = cnt
            r["verified_at"] = last_v
            out.append(r)
        # Include any dynamically added YML store
        for sid, (cnt, last_v) in counts.items():
            if sid not in seen:
                out.append(
                    {
                        "id": sid,
                        "name": sid,
                        "domain": "",
                        "delivery": "Импортированный YML-фид",
                        "live_supported": 1,
                        "in_stock_models": cnt,
                        "verified_at": last_v,
                    }
                )
        return out

    def resolve_city(self, city_query: str) -> dict[str, Any]:
        return self.city_directory.resolve(city_query)

    def get_catalog_by_category(
        self,
        city_query: str = "kamensk",
        store_filter: str = "all",
        include_out_of_stock: bool = False,
    ) -> dict[str, list[Component]]:
        sf = (store_filter or "all").strip().lower()
        cache_key = f"{sf}:{'all' if include_out_of_stock else 'stock'}"

        with self._lock:
            if cache_key in self._cache:
                return self._cache[cache_key]

            with self._connect() as conn:
                models = conn.execute("SELECT * FROM hardware_models").fetchall()
                if sf != "all":
                    offer_rows = conn.execute(
                        "SELECT * FROM store_offers WHERE store_id = ? ORDER BY price ASC",
                        (sf,),
                    ).fetchall()
                else:
                    offer_rows = conn.execute(
                        "SELECT * FROM store_offers ORDER BY price ASC"
                    ).fetchall()

            offers_by_hw: dict[str, list[dict[str, Any]]] = {}
            for o in offer_rows:
                offers_by_hw.setdefault(o["hardware_id"], []).append(
                    {
                        "store_id": o["store_id"],
                        "store_name": o["store_name"],
                        "price": int(o["price"]),
                        "in_stock": bool(o["in_stock"]),
                        "url": o["url"],
                        "raw_title": o["raw_title"],
                        "image_url": o["image_url"],
                        "verified_at": float(o["verified_at"]),
                    }
                )

            grouped: dict[str, list[Component]] = {
                "cpu": [],
                "gpu": [],
                "mobo": [],
                "ram": [],
                "ssd": [],
                "psu": [],
                "cooler": [],
                "case": [],
            }

            for m in models:
                hw_offers = [o for o in offers_by_hw.get(m["id"], []) if o["in_stock"]]
                hw_offers.sort(key=lambda x: x["price"])
                if not hw_offers:
                    if not include_out_of_stock:
                        continue
                    best = None
                else:
                    best = hw_offers[0]

                # Pick best available thumbnail image from any offer
                img = ""
                for o in hw_offers:
                    if o.get("image_url"):
                        img = o["image_url"]
                        break

                comp = Component(
                    id=m["id"],
                    category=m["category"],
                    name=m["name"],
                    brand=m["brand"],
                    mpn=m["mpn"],
                    price=best["price"] if best else 0,
                    in_stock=bool(best),
                    tier=int(m["tier"]),
                    specs=json.loads(m["specs_json"]),
                    benchmarks=json.loads(m["benchmarks_json"]),
                    url=best["url"] if best else "",
                    store=best["store_name"] if best else "Нет в наличии",
                    store_id=best["store_id"] if best else "",
                    raw_title=best["raw_title"] if best else m["name"],
                    image_url=img,
                    verified_at=best["verified_at"] if best else 0.0,
                    offers=hw_offers,
                    is_trap=bool(m["is_trap"]),
                )
                grouped.setdefault(comp.category, []).append(comp)

            for cat in grouped:
                grouped[cat].sort(key=lambda c: (not c.in_stock, c.price))

            self._cache[cache_key] = grouped
            return grouped

    def get_component_map(self, city_query: str = "kamensk", store_filter: str = "all") -> dict[str, Component]:
        grouped = self.get_catalog_by_category(city_query, store_filter=store_filter, include_out_of_stock=True)
        return {c.id: c for items in grouped.values() for c in items}

    def get_mpn_index(self) -> dict[str, str]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT id, mpn FROM hardware_models").fetchall()
        return {r["mpn"].strip().upper(): r["id"] for r in rows if r["mpn"]}

    def get_name_index(self) -> list[tuple[str, str]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT id, name FROM hardware_models").fetchall()
        return [(r["id"], r["name"].lower()) for r in rows]

    def replace_live_offers(
        self,
        offers: list[dict[str, Any]],
        source_label: str = "live_multi_store",
        meta: dict[str, Any] | None = None,
        write_snapshot: bool = True,
    ) -> dict[str, Any]:
        """Atomically refreshes live verified offers for all fetched stores."""
        t0 = time.perf_counter()
        now = time.time()
        updated = 0
        unchanged = 0
        matched = len(offers)
        valid_ids = {m["id"] for m in self._raw_models}

        # Identify stores included in this refresh so stale out-of-stock offers are marked unavailable
        refreshed_stores = {o["store_id"] for o in offers if o.get("store_id")}

        with self._lock, self._connect() as conn:
            existing_rows = conn.execute("SELECT hardware_id, store_id, delta_hash FROM store_offers").fetchall()
            existing = {(r["hardware_id"], r["store_id"]): r["delta_hash"] for r in existing_rows}

            # Mark previously in-stock offers of refreshed stores as out-of-stock before applying fresh live hits
            for sid in refreshed_stores:
                conn.execute("UPDATE store_offers SET in_stock = 0 WHERE store_id = ?", (sid,))

            for o in offers:
                hw_id = o.get("hardware_id")
                if not hw_id or hw_id not in valid_ids:
                    continue
                sid = str(o["store_id"])
                sname = str(o["store_name"])
                price = int(o["price"])
                in_stock = bool(o.get("in_stock", True))
                url = str(o.get("url", ""))
                raw_title = str(o.get("raw_title", ""))
                image_url = str(o.get("image_url", ""))
                ver_at = float(o.get("verified_at") or now)
                dhash = self._delta_hash(price, in_stock, sname, url)

                if existing.get((hw_id, sid)) == dhash:
                    unchanged += 1
                else:
                    updated += 1

                conn.execute(
                    """
                    INSERT INTO store_offers
                        (hardware_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(hardware_id, store_id) DO UPDATE SET
                        store_name = excluded.store_name,
                        price = excluded.price,
                        in_stock = excluded.in_stock,
                        url = excluded.url,
                        raw_title = excluded.raw_title,
                        image_url = excluded.image_url,
                        delta_hash = excluded.delta_hash,
                        verified_at = excluded.verified_at
                    """,
                    (hw_id, sid, sname, price, 1 if in_stock else 0, url, raw_title, image_url, dhash, ver_at),
                )

            duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            conn.execute(
                """
                INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    source_label,
                    matched,
                    updated,
                    unchanged,
                    0,
                    duration_ms,
                    json.dumps(meta or {}, ensure_ascii=False),
                    now,
                ),
            )
            self._invalidate_cache()

        if write_snapshot and offers:
            payload = {
                "verified_at": (meta or {}).get("verified_at", now),
                "total_raw_listings": (meta or {}).get("total_raw_listings", matched),
                "stores": (meta or {}).get("stores", {}),
                "offers": offers,
            }
            self.snapshot_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

        return {
            "source": source_label,
            "matched": matched,
            "updated": updated,
            "unchanged": unchanged,
            "duration_ms": duration_ms,
            "catalog_version": self._version,
        }

    def apply_offer_deltas(
        self,
        city_query: str,
        store_name: str,
        offers: list[dict[str, Any]],
        source_label: str = "yml_feed",
        store_id: str = "citilink_yml",
    ) -> dict[str, Any]:
        """Delta-updates offers from an official YML feed without touching other stores."""
        t0 = time.perf_counter()
        now = time.time()
        matched = 0
        updated = 0
        unchanged = 0
        unmatched = 0
        changes: list[dict[str, Any]] = []
        valid_ids = {m["id"] for m in self._raw_models}

        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO stores (id, name, domain, delivery, live_supported) VALUES (?, ?, ?, ?, 1)",
                (store_id, store_name, "citilink.ru", "Импортированный YML-фид"),
            )
            existing_rows = conn.execute(
                "SELECT hardware_id, price, in_stock, delta_hash FROM store_offers WHERE store_id = ?",
                (store_id,),
            ).fetchall()
            existing = {
                r["hardware_id"]: (int(r["price"]), bool(r["in_stock"]), r["delta_hash"])
                for r in existing_rows
            }

            for offer in offers:
                hw_id = offer.get("hardware_id")
                if not hw_id or hw_id not in valid_ids:
                    unmatched += 1
                    continue
                matched += 1
                price = int(offer["price"])
                in_stock = bool(offer.get("in_stock", True))
                url = str(offer.get("url", ""))
                raw_title = str(offer.get("raw_name", ""))
                new_hash = self._delta_hash(price, in_stock, store_name, url)

                prev = existing.get(hw_id)
                if prev and prev[2] == new_hash:
                    unchanged += 1
                    continue

                conn.execute(
                    """
                    INSERT INTO store_offers
                        (hardware_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)
                    ON CONFLICT(hardware_id, store_id) DO UPDATE SET
                        store_name = excluded.store_name,
                        price = excluded.price,
                        in_stock = excluded.in_stock,
                        url = excluded.url,
                        raw_title = excluded.raw_title,
                        delta_hash = excluded.delta_hash,
                        verified_at = excluded.verified_at
                    """,
                    (hw_id, store_id, store_name, price, 1 if in_stock else 0, url, raw_title, new_hash, now),
                )
                updated += 1
                changes.append(
                    {
                        "hardware_id": hw_id,
                        "old_price": prev[0] if prev else None,
                        "new_price": price,
                        "old_in_stock": prev[1] if prev else None,
                        "new_in_stock": in_stock,
                    }
                )

            duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            conn.execute(
                """
                INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at)
                VALUES (?, ?, ?, ?, ?, ?, '{}', ?)
                """,
                (source_label, matched, updated, unchanged, unmatched, duration_ms, now),
            )
            if updated > 0:
                self._invalidate_cache()

        return {
            "store": store_name,
            "store_id": store_id,
            "matched": matched,
            "updated": updated,
            "unchanged": unchanged,
            "unmatched": unmatched,
            "duration_ms": duration_ms,
            "changes": changes,
            "catalog_version": self._version,
        }

    def get_last_sync(self) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM sync_log ORDER BY id DESC LIMIT 1").fetchone()
            if not row:
                return None
            d = dict(row)
            try:
                d["meta"] = json.loads(d.get("meta_json") or "{}")
            except Exception:
                d["meta"] = {}
            d["verified_at"] = d["meta"].get("verified_at") or d.get("synced_at", 0.0)
            return d
