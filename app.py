"""Legacy local PC-builder-only HTTP server.

The primary full-platform runtime (Catalog, Search, Deals, Configurator, Price Sniper,
Garage, HttpOnly Sessions, and D1 database) runs via Cloudflare Workers:
  npx wrangler dev --local --port 8787
"""

from __future__ import annotations

import json
import mimetypes
import os
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.catalog_store import CatalogStore
from engine.delivery import calculate_build_delivery
from engine.live_stores import sync_all_live_stores
from engine.methodology import build_cpu_gpu_heatmap, compute_catalog_analytics, get_item_analytics
from engine.models import UserRequest
from engine.solver import PCBuildSolver
from engine.yandex_market_adapter import YandexMarketAdapter
from engine.yml_adapter import CitilinkYmlAdapter

STATIC_DIR = ROOT / "static"
CATALOG_JSON = ROOT / "data" / "hardware_catalog.json"
SAMPLE_YML = ROOT / "data" / "sample_citilink_feed.yml"
ENV_FILE = ROOT / ".env"

store = CatalogStore(CATALOG_JSON)
solver = PCBuildSolver(store)
yml_adapter = CitilinkYmlAdapter(store)
yandex_adapter = YandexMarketAdapter(ENV_FILE)

_sync_lock = threading.Lock()
_sync_state: dict[str, Any] = {
    "running": False,
    "last_result": None,
    "error": None,
}


def _run_live_sync_bg() -> None:
    try:
        res = sync_all_live_stores(store.get_raw_models())
        db_res = store.replace_live_offers(
            offers=res["offers"],
            source_label="live_multi_store",
            meta={
                "verified_at": res["verified_at"],
                "stores": res["stores"],
                "total_raw_listings": res["total_raw_listings"],
            },
            write_snapshot=True,
        )
        with _sync_lock:
            _sync_state["last_result"] = {
                "verified_at": res["verified_at"],
                "duration_s": res["duration_s"],
                "total_raw_listings": res["total_raw_listings"],
                "total_verified_offers": res["total_verified_offers"],
                "models_covered": res["models_covered"],
                "total_models": res["total_models"],
                "stores": res["stores"],
                "db": db_res,
            }
            _sync_state["error"] = None
    except Exception as exc:
        with _sync_lock:
            _sync_state["error"] = str(exc)
    finally:
        with _sync_lock:
            _sync_state["running"] = False


class AppHandler(BaseHTTPRequestHandler):
    """REST JSON API + static file server (legacy PC-builder-only local server)."""

    server_version = "KonfigPC/4.5.0-local-legacy"

    def log_message(self, format: str, *args: Any) -> None:
        sys.stdout.write(f"[HTTP] {self.address_string()} - {format % args}\n")

    def _send_json(self, payload: dict[str, Any], status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(min(length, 20 * 1024 * 1024))
        return json.loads(raw.decode("utf-8"))

    def _serve_static(self, rel_path: str) -> None:
        if rel_path in ("", "/"):
            rel_path = "index.html"
        rel_path = rel_path.lstrip("/")
        target = (STATIC_DIR / rel_path).resolve()
        static_root = STATIC_DIR.resolve()
        if not target.is_relative_to(static_root) or not target.is_file():
            self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)
            return
        ctype, _ = mimetypes.guess_type(str(target))
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype = f"{ctype}; charset=utf-8"
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/health":
            self._send_json(
                {
                    "ok": True,
                    "version": "4.5.0",
                    "mode": "local_legacy_pc_builder_only",
                    "catalog_version": store.version,
                    "stores": store.list_stores(),
                    "cities": store.list_cities(),
                    "last_sync": store.get_last_sync(),
                }
            )
            return

        if path == "/api/meta":
            city = qs.get("city", ["kamensk"])[0]
            sf = qs.get("store_filter", ["all"])[0]
            catalog = store.get_catalog_by_category(city, store_filter=sf, include_out_of_stock=False)
            counts = {k: len(v) for k, v in catalog.items()}
            self._send_json(
                {
                    "ok": True,
                    "cities": store.list_cities(),
                    "selected_city": store.resolve_city(city),
                    "total_cities": store.total_cities_count,
                    "stores": store.list_stores(),
                    "counts": counts,
                    "total_in_stock": sum(counts.values()),
                    "catalog_version": store.version,
                    "last_sync": store.get_last_sync(),
                }
            )
            return

        if path == "/api/cities":
            q = qs.get("q", [""])[0]
            try:
                limit = max(1, min(50, int(qs.get("limit", ["24"])[0])))
            except ValueError:
                limit = 24
            self._send_json(
                {
                    "ok": True,
                    "query": q,
                    "total_cities": store.total_cities_count,
                    "cities": store.search_cities(q, limit=limit),
                }
            )
            return

        if path == "/api/components":
            city = qs.get("city", ["kamensk"])[0]
            sf = qs.get("store_filter", ["all"])[0]
            category = qs.get("category", [""])[0]
            catalog = store.get_catalog_by_category(city, store_filter=sf, include_out_of_stock=False)
            amap = compute_catalog_analytics(catalog)
            if category:
                items = [{**c.to_dict(), "analytics": get_item_analytics(c, amap)} for c in catalog.get(category, [])]
                self._send_json({"ok": True, "category": category, "items": items})
            else:
                out = {k: [{**c.to_dict(), "analytics": get_item_analytics(c, amap)} for c in v] for k, v in catalog.items()}
                self._send_json({"ok": True, "catalog": out})
            return

        if path == "/api/heatmap":
            city = qs.get("city", ["kamensk"])[0]
            sf = qs.get("store_filter", ["all"])[0]
            cpu_brand = qs.get("cpu_brand", ["all"])[0]
            gpu_brand = qs.get("gpu_brand", ["all"])[0]
            try:
                max_pair_price = max(0, int(qs.get("max_pair_price", ["0"])[0]))
            except ValueError:
                max_pair_price = 0
            include_traps = qs.get("include_traps", ["0"])[0] == "1"
            catalog = store.get_catalog_by_category(city, store_filter=sf, include_out_of_stock=False)
            payload = build_cpu_gpu_heatmap(
                catalog,
                cpu_brand=cpu_brand,
                gpu_brand=gpu_brand,
                max_pair_price=max_pair_price,
                include_traps=include_traps,
            )
            self._send_json(payload)
            return

        if path == "/api/sync-live-status":
            with _sync_lock:
                self._send_json(
                    {
                        "ok": True,
                        "running": _sync_state["running"],
                        "last_result": _sync_state["last_result"],
                        "error": _sync_state["error"],
                        "stores": store.list_stores(),
                        "last_sync": store.get_last_sync(),
                    }
                )
            return

        if path == "/api/yandex-status":
            self._send_json({"ok": True, "yandex": yandex_adapter.check_status()})
            return

        if path == "/favicon.ico":
            self._serve_static("favicon.svg")
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json()
        except Exception as exc:
            self._send_json({"ok": False, "error": f"Некорректный JSON: {exc}"}, HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/recommend":
            req = UserRequest.from_dict(body)
            result = solver.solve(req, use_cache=True)
            self._send_json(result)
            return

        if path == "/api/evaluate":
            req = UserRequest.from_dict(body.get("request", {}))
            part_ids = body.get("part_ids", {})
            if not isinstance(part_ids, dict):
                self._send_json({"ok": False, "error": "part_ids должен быть объектом"}, HTTPStatus.BAD_REQUEST)
                return
            result = solver.evaluate_custom_parts(part_ids, req)
            self._send_json(result)
            return

        if path == "/api/swap-candidates":
            req = UserRequest.from_dict(body.get("request", {}))
            part_ids = body.get("part_ids", {})
            category = str(body.get("category", "")).strip()
            if not isinstance(part_ids, dict) or not category:
                self._send_json({"ok": False, "error": "Требуются part_ids и category"}, HTTPStatus.BAD_REQUEST)
                return
            result = solver.get_swap_candidates(part_ids, category, req)
            self._send_json(result)
            return

        if path == "/api/delivery":
            city = store.resolve_city(str(body.get("city", "kamensk")))
            items = body.get("items") or []
            if not isinstance(items, list):
                self._send_json({"ok": False, "error": "items должен быть списком"}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json({"ok": True, "delivery": calculate_build_delivery(items, city)})
            return

        if path == "/api/sync-live":
            with _sync_lock:
                if _sync_state["running"]:
                    self._send_json({"ok": True, "started": False, "running": True})
                    return
                _sync_state["running"] = True
                _sync_state["error"] = None
            t = threading.Thread(target=_run_live_sync_bg, daemon=True)
            t.start()
            self._send_json({"ok": True, "started": True, "running": True})
            return

        if path == "/api/sync-yml":
            city = str(body.get("city", "kamensk"))
            xml_content = body.get("xml_content")
            try:
                if xml_content:
                    summary = yml_adapter.sync_from_xml_bytes(
                        xml_content.encode("utf-8"),
                        city_query=city,
                        source_label="uploaded_yml",
                    )
                else:
                    summary = yml_adapter.sync_from_file(SAMPLE_YML, city_query=city)
                self._send_json({"ok": True, "sync": summary})
            except Exception as exc:
                self._send_json({"ok": False, "error": f"Ошибка разбора YML: {exc}"}, HTTPStatus.BAD_REQUEST)
            return

        self._send_json({"ok": False, "error": "Unknown API endpoint"}, HTTPStatus.NOT_FOUND)


def run_server(host: str = "127.0.0.1", port: int = 8765) -> None:
    httpd = ThreadingHTTPServer((host, port), AppHandler)
    print(f"Konfig PC running at http://{host}:{port}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8765"))
    run_server(port=port)
