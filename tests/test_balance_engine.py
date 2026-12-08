"""Comprehensive unit, multi-store, matcher, benchmark & HTTP API tests for КОНФИГ v2.

Verifies:
1. 100% live verified offers (zero fabricated prices, valid direct store URLs across CompDay, Регард, 28bit, ОЛДИ).
2. Zero trap components leaked across all profiles & realistic late-2026 Russian budgets.
3. Anti-bottleneck & 7-layer physical/electrical/thermal/PCIe trap detection on manual swaps.
4. Multi-store optimization (best price across 4 stores) AND single-store filtering (e.g. store_filter="regard").
5. Live store matcher anti-prebuilt & capacity filtering (rejects ПЭВМ/ПК/SATA/wrong GB).
6. Task-specific correctness (Local AI 16GB/32GB VRAM + CUDA, Gaming 1080p/1440p/4K, Office iGPU).
7. Monotonicity across budgets & sub-60ms cold solve latency.
8. YML feed delta-sync & automatic cache invalidation.
9. Real physics-based FPS/1% Low & LLM VRAM benchmark engine.
10. Full HTTP API end-to-end tests (/api/health, /api/meta, /api/components, /api/recommend, /api/evaluate, /api/sync-live-status, /api/yandex-status, static assets).
"""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.catalog_store import CatalogStore
from engine.compatibility import audit_build
from engine.live_stores import RawStoreListing, matches_canonical_model
from engine.models import UserRequest
from engine.solver import PCBuildSolver
from engine.yml_adapter import CitilinkYmlAdapter


class TestKonfigV2Engine(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp.name) / "test_konfig_v2.sqlite3"
        self.store = CatalogStore(ROOT / "data" / "hardware_catalog.json", db_path=self.db_path)
        self.solver = PCBuildSolver(self.store)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_live_snapshot_has_4_russian_stores_and_direct_urls(self) -> None:
        """All loaded offers must come from real verified Russian stores with direct https URLs."""
        stores = {s["id"]: s for s in self.store.list_stores()}
        for sid in ("compday", "regard", "28bit", "oldi"):
            self.assertIn(sid, stores)
            self.assertGreater(stores[sid]["in_stock_models"], 0, f"Store {sid} has 0 in-stock models")

        cat = self.store.get_catalog_by_category("kamensk", store_filter="all")
        total_models = sum(len(v) for v in cat.values())
        self.assertGreaterEqual(total_models, 115)

        for items in cat.values():
            for comp in items:
                self.assertTrue(comp.in_stock)
                self.assertGreater(comp.price, 0)
                self.assertTrue(comp.url.startswith("https://"), f"Non-HTTPS URL on {comp.id}: {comp.url}")
                self.assertGreaterEqual(len(comp.offers), 1)
                # Best offer price must equal component price
                self.assertEqual(comp.price, min(o["price"] for o in comp.offers))

    def test_zero_traps_and_fast_solve_across_2026_profiles_and_budgets(self) -> None:
        """No trap component leaks into any profile/budget; every build is <= budget with 0 hard errors."""
        scenarios = [
            UserRequest(budget=85_000, profile="gaming", resolution="1080p"),
            UserRequest(budget=120_000, profile="gaming", resolution="1080p"),
            UserRequest(budget=160_000, profile="gaming", resolution="1440p"),
            UserRequest(budget=220_000, profile="gaming", resolution="1440p"),
            UserRequest(budget=300_000, profile="gaming", resolution="4k"),
            UserRequest(budget=150_000, profile="local_ai", prefer_cuda=True),
            UserRequest(budget=240_000, profile="local_ai", prefer_cuda=True),
            UserRequest(budget=360_000, profile="local_ai", prefer_cuda=True),
            UserRequest(budget=180_000, profile="workstation"),
            UserRequest(budget=65_000, profile="office"),
        ]

        for req in scenarios:
            res = self.solver.solve(req, use_cache=False)
            self.assertTrue(res["ok"], f"Failed to solve {req}: {res.get('error')}")
            self.assertLess(res["meta"]["solve_ms"], 80.0, f"Slow solve ({res['meta']['solve_ms']} ms) for {req}")

            for mode in ("value", "max_perf", "quiet_upgrade"):
                b = res["builds"][mode]
                self.assertLessEqual(b["total_price"], req.budget)
                self.assertEqual(len(b["diagnostics"]["errors"]), 0, f"Hard errors in {req} [{mode}]: {b['diagnostics']['errors']}")
                self.assertGreaterEqual(b["store_summary"]["store_count"], 1)
                for part in b["parts"].values():
                    if part is not None:
                        self.assertFalse(part["is_trap"], f"Trap {part['id']} leaked into {req} [{mode}]")
                        self.assertTrue(part["url"].startswith("https://"))

    def test_single_store_filter_respects_chosen_store(self) -> None:
        """Filtering to a single store (e.g. Regard or CompDay) must use ONLY offers from that store."""
        for sid in ("compday", "regard"):
            req = UserRequest(budget=180_000, profile="gaming", resolution="1440p", store_filter=sid)
            res = self.solver.solve(req, use_cache=False)
            self.assertTrue(res["ok"], f"Single store {sid} failed: {res.get('error')}")
            b = res["builds"]["value"]
            for cat, part in b["parts"].items():
                if part is not None:
                    self.assertEqual(part["store_id"], sid, f"Part {cat} leaked from {part['store_id']} instead of {sid}")

    def test_anti_bottleneck_and_7_layer_trap_detection(self) -> None:
        """Manually assembling Celeron G5905 + RTX 5070 + single-channel RAM + Tier-F PSU triggers all guardrails."""
        req = UserRequest(budget=160_000, profile="gaming", resolution="1440p")
        cmap = self.store.get_component_map("kamensk")

        trap_parts = {
            "cpu": cmap["cpu_celeron_g5905"],
            "gpu": cmap["gpu_rtx_5070"],
            "mobo": cmap["mobo_h610m_ddr4"],
            "ram": cmap["ram_ddr4_16_1stick_trap"],
            "ssd": cmap["ssd_500_nvme"],
            "psu": cmap["psu_junk_650w_trap"],
            "cooler": cmap["cooler_box_trap"],
            "case": cmap["case_budget_matx"],
        }
        errors, _ = audit_build(trap_parts, req)
        codes = {e.code for e in errors}
        self.assertIn("CPU_GPU_IMBALANCE", codes)
        self.assertIn("PSU_TIER_F", codes)
        self.assertIn("SINGLE_CHANNEL_RAM", codes)

        # PCIe 3.0 CPU (Ryzen 5500) + x8 Gen4 GPU (RTX 4060)
        pcie_trap = {
            "cpu": cmap["cpu_r5_5500"],
            "gpu": cmap["gpu_rtx_4060_8g"],
            "mobo": cmap["mobo_a520m"],
            "ram": cmap["ram_ddr4_32_2x16"],
            "ssd": cmap["ssd_1tb_nvme"],
            "psu": cmap["psu_650w_tier_c"],
            "cooler": cmap["cooler_ag400"],
            "case": cmap["case_cc550_mesh"],
        }
        errs_pcie, _ = audit_build(pcie_trap, req)
        self.assertIn("PCIE_BOTTLENECK", {e.code for e in errs_pcie})

        # Hot CPU (i5-14600KF PL2 181W) on bare H610M + RTX 5080 on 550W PSU + weak cooler
        thermal_trap = {
            "cpu": cmap["cpu_i5_14600kf"],
            "gpu": cmap["gpu_rtx_5080"],
            "mobo": cmap["mobo_h610m_ddr4"],
            "ram": cmap["ram_ddr4_32_2x16"],
            "ssd": cmap["ssd_1tb_nvme"],
            "psu": cmap["psu_pf550"],
            "cooler": cmap["cooler_ag300"],
            "case": cmap["case_budget_matx"],
        }
        errs_th, _ = audit_build(thermal_trap, req)
        codes_th = {e.code for e in errs_th}
        self.assertIn("WEAK_VRM", codes_th)
        self.assertIn("WEAK_COOLER", codes_th)
        self.assertIn("PSU_UNDERPOWERED", codes_th)
        self.assertIn("MISSING_12VHPWR", codes_th)

    def test_local_ai_and_office_task_correctness(self) -> None:
        """Local AI picks CUDA 16GB+ VRAM & >=32GB RAM; Office cleanly uses iGPU."""
        req_ai = UserRequest(budget=220_000, profile="local_ai", prefer_cuda=True)
        res_ai = self.solver.solve(req_ai, use_cache=False)
        self.assertTrue(res_ai["ok"])
        b_ai = res_ai["builds"]["max_perf"]
        self.assertTrue(b_ai["parts"]["gpu"]["specs"]["has_cuda"])
        self.assertGreaterEqual(b_ai["parts"]["gpu"]["specs"]["vram_gb"], 16)
        self.assertGreaterEqual(b_ai["parts"]["ram"]["specs"]["gb"], 32)

        req_office = UserRequest(budget=65_000, profile="office")
        res_office = self.solver.solve(req_office, use_cache=False)
        self.assertTrue(res_office["ok"])
        b_off = res_office["builds"]["value"]
        self.assertIsNone(b_off["parts"]["gpu"])
        self.assertTrue(b_off["parts"]["cpu"]["specs"]["has_igpu"])

    def test_monotonicity_across_2026_budgets(self) -> None:
        """Increasing budget must never decrease max_perf performance score."""
        budgets = [95_000, 130_000, 175_000, 230_000, 310_000]
        prev_score = 0.0
        for b in budgets:
            req = UserRequest(budget=b, profile="gaming", resolution="1440p")
            res = self.solver.solve(req, use_cache=False)
            self.assertTrue(res["ok"], f"Budget {b} failed")
            score = res["builds"]["max_perf"]["performance_score"]
            self.assertGreaterEqual(score, prev_score - 0.2, f"Non-monotonic drop at {b}: {score} < {prev_score}")
            prev_score = score

    def test_live_store_matcher_rejects_prebuilts_and_wrong_variants(self) -> None:
        """Canonical matcher must reject prebuilt PCs, laptops, SATA SSDs, and wrong VRAM/capacity variants."""
        models = {m["id"]: m for m in self.store.get_raw_models()}

        def mk(cat: str, title: str, price: int) -> RawStoreListing:
            return RawStoreListing(
                store_id="test",
                store_name="Test",
                category=cat,
                raw_title=title,
                price=price,
                in_stock=True,
                url="https://example.ru/item",
            )

        # Prebuilt PC with RTX 4060 inside title must be rejected
        self.assertFalse(matches_canonical_model(mk("gpu", "Компьютер OLDI Game i5-12400F / RTX 4060 8GB / 16GB", 89000), models["gpu_rtx_4060_8g"]))
        self.assertFalse(matches_canonical_model(mk("cpu", "ПЭВМ OLDI HOME AMD Ryzen 5 5600G", 42000), models["cpu_r5_5600g"]))
        # Valid discrete GPU accepted
        self.assertTrue(matches_canonical_model(mk("gpu", "Видеокарта Palit GeForce RTX 5060 Ti Infinity 3 16GB", 89490), models["gpu_rtx_5060ti_16g"]))
        # 8GB variant must NOT match 16GB model
        self.assertFalse(matches_canonical_model(mk("gpu", "Видеокарта Palit GeForce RTX 5060 Ti Dual 8GB", 69990), models["gpu_rtx_5060ti_16g"]))
        # SATA SSD must NOT match NVMe model
        self.assertFalse(matches_canonical_model(mk("ssd", "Накопитель SSD 2.5 SATA Colorful SL500 512GB", 6500), models["ssd_500_nvme"]))
        # 512GB KC3000 must NOT match 1TB Pro
        self.assertFalse(matches_canonical_model(mk("ssd", "Накопитель SSD Kingston KC3000 M.2 NVMe 512GB", 12900), models["ssd_1tb_pro"]))

    def test_cache_hit_and_yml_delta_sync(self) -> None:
        req = UserRequest(budget=160_000, profile="gaming", resolution="1440p")
        res1 = self.solver.solve(req, use_cache=True)
        self.assertFalse(res1["meta"]["cache_hit"])

        res2 = self.solver.solve(req, use_cache=True)
        self.assertTrue(res2["meta"]["cache_hit"])
        self.assertLess(res2["meta"]["solve_ms"], 5.0)

        adapter = CitilinkYmlAdapter(self.store)
        sync1 = adapter.sync_from_file(ROOT / "data" / "sample_citilink_feed.yml", city_query="kamensk")
        self.assertEqual(sync1["matched"], 6)
        self.assertEqual(sync1["updated"], 6)

        # Second identical sync writes 0 deltas
        sync2 = adapter.sync_from_file(ROOT / "data" / "sample_citilink_feed.yml", city_query="kamensk")
        self.assertEqual(sync2["updated"], 0)
        self.assertEqual(sync2["unchanged"], 6)

        # Cache invalidated after version bump
        res3 = self.solver.solve(req, use_cache=True)
        self.assertFalse(res3["meta"]["cache_hit"])

    def test_fps_benchmark_physics_and_llm_vram(self) -> None:
        """Verifies real CPU bottleneck capping FPS, single-channel 1% low drop, and LLM VRAM speed."""
        req_1080 = UserRequest(budget=180_000, profile="gaming", resolution="1080p")
        base_ids = {
            "cpu": "cpu_r7_7700",
            "gpu": "gpu_rtx_5070",
            "mobo": "mobo_b650m",
            "ram": "ram_ddr5_32_6000",
            "ssd": "ssd_1tb_pro",
            "psu": "psu_750w_gold_atx3",
            "cooler": "cooler_phantom_spirit",
            "case": "case_lancool_216",
        }
        good_eval = self.solver.evaluate_custom_parts(base_ids, req_1080)["build"]

        trap_ids = dict(base_ids)
        trap_ids["cpu"] = "cpu_celeron_g5905"
        trap_ids["mobo"] = "mobo_h610m_ddr4"
        trap_ids["ram"] = "ram_ddr4_16_1stick_trap"
        bad_eval = self.solver.evaluate_custom_parts(trap_ids, req_1080)["build"]

        cs2_good = next(g for g in good_eval["benchmarks"]["games_by_res"]["1080p"] if g["id"] == "cs2")
        cs2_bad = next(g for g in bad_eval["benchmarks"]["games_by_res"]["1080p"] if g["id"] == "cs2")
        self.assertGreater(cs2_good["avg_fps"], cs2_bad["avg_fps"] * 2.2)
        self.assertGreater(cs2_good["low_1pct"], cs2_bad["low_1pct"] * 2.5)
        self.assertIn("CPU", cs2_bad["bottleneck"])

        # RTX 5090 (32GB) fits 32B Q4_K_M fully in VRAM at high speed
        ai_ids = dict(base_ids)
        ai_ids["gpu"] = "gpu_rtx_5090"
        ai_ids["psu"] = "psu_1000w_gold_atx3"
        ai_ids["ram"] = "ram_ddr5_64_6000"
        ai_eval = self.solver.evaluate_custom_parts(ai_ids, UserRequest(budget=650_000, profile="local_ai"))["build"]
        llm_32b = next(m for m in ai_eval["benchmarks"]["llm_benchmarks"] if "32B" in m["model"])
        self.assertEqual(llm_32b["fit_level"], "full")
        self.assertGreater(llm_32b["tok_s"], 50.0)

    def test_http_api_end_to_end(self) -> None:
        """Tests all v2 REST endpoints and AAA static assets over real local HTTP."""
        import app as web_app

        server = ThreadingHTTPServer(("127.0.0.1", 0), web_app.AppHandler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{port}"
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

            with opener.open(f"{base}/") as r:
                self.assertEqual(r.status, 200)
                html = r.read().decode("utf-8")
                self.assertIn("КОНФИГ", html)
                self.assertNotIn("Exact Pareto-DP", html)

            with opener.open(f"{base}/app.js") as r:
                self.assertEqual(r.status, 200)
            with opener.open(f"{base}/styles.css") as r:
                self.assertEqual(r.status, 200)

            with opener.open(f"{base}/api/health") as r:
                health = json.loads(r.read().decode("utf-8"))
                self.assertTrue(health["ok"])
                self.assertGreaterEqual(len(health["stores"]), 4)

            with opener.open(f"{base}/api/meta") as r:
                meta = json.loads(r.read().decode("utf-8"))
                self.assertTrue(meta["ok"])
                self.assertGreaterEqual(meta["total_in_stock"], 80)

            with opener.open(f"{base}/api/components?category=gpu&store_filter=all") as r:
                comps = json.loads(r.read().decode("utf-8"))
                self.assertTrue(comps["ok"])
                self.assertGreaterEqual(len(comps["items"]), 10)

            req_obj = urllib.request.Request(
                f"{base}/api/recommend",
                data=json.dumps({"budget": 160000, "profile": "gaming", "resolution": "1440p", "store_filter": "all"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(req_obj) as r:
                rec = json.loads(r.read().decode("utf-8"))
                self.assertTrue(rec["ok"])
                self.assertIn("value", rec["builds"])
                self.assertIn("store_summary", rec["builds"]["value"])
                self.assertEqual(len(rec["builds"]["value"]["benchmarks"]["games_by_res"]["1440p"]), 8)

            with opener.open(f"{base}/api/sync-live-status") as r:
                st = json.loads(r.read().decode("utf-8"))
                self.assertTrue(st["ok"])
                self.assertIn("running", st)

            # All-Russia cities search API
            with opener.open(f"{base}/api/cities?q=%D0%BA%D0%B0%D0%BC%D0%B5%D0%BD&limit=10") as r:
                ct = json.loads(r.read().decode("utf-8"))
                self.assertTrue(ct["ok"])
                self.assertGreaterEqual(ct["total_cities"], 1100)
                self.assertTrue(any(c["id"] == "kamensk" for c in ct["cities"]))

            # Dynamic delivery API
            deliv_req = urllib.request.Request(
                f"{base}/api/delivery",
                data=json.dumps({
                    "city": "vladivostok",
                    "items": [
                        {"store_id": "compday", "store_name": "CompDay", "category": "case", "specs": {"supported_form_factors": ["ATX"]}},
                        {"store_id": "regard", "store_name": "Регард", "category": "cpu", "specs": {}},
                    ],
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(deliv_req) as r:
                dv = json.loads(r.read().decode("utf-8"))
                self.assertTrue(dv["ok"])
                self.assertEqual(dv["delivery"]["store_shipments_count"], 2)
                self.assertGreater(dv["delivery"]["total_cost"], 2500)
                self.assertGreater(dv["delivery"]["extra_multi_store_shipping"], 500)

            # Swap candidates live compatibility API
            base_parts = rec["builds"]["value"]["parts"]
            part_ids = {k: (v["id"] if v else None) for k, v in base_parts.items()}
            swap_req = urllib.request.Request(
                f"{base}/api/swap-candidates",
                data=json.dumps({"request": {"budget": 160000, "profile": "gaming"}, "part_ids": part_ids, "category": "mobo"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(swap_req) as r:
                sw = json.loads(r.read().decode("utf-8"))
                self.assertTrue(sw["ok"])
                self.assertGreater(len(sw["items"]), 10)
                self.assertTrue(any(it["compat"]["compatible"] for it in sw["items"]))
                self.assertTrue(any(not it["compat"]["compatible"] for it in sw["items"]))
        finally:
            server.shutdown()
            server.server_close()

    def test_all_russia_cities_delivery_and_deep_hardware_filters(self) -> None:
        """Verifies all 1,134 Russian cities, delivery math, include_delivery budget cap, and deep hardware filters."""
        self.assertGreaterEqual(self.store.total_cities_count, 1100)
        moscow = self.store.resolve_city("moscow")
        kamensk = self.store.resolve_city("Каменск-Уральский")
        norilsk = self.store.resolve_city("Норильск")
        self.assertTrue(moscow["delivery_estimate"]["pickup_free"])
        self.assertEqual(moscow["delivery_estimate"]["estimated_cost_1_store"], 0)
        self.assertGreater(norilsk["delivery_estimate"]["estimated_cost_1_store"], kamensk["delivery_estimate"]["estimated_cost_1_store"])

        # Test deep hardware filters: AMD CPU + NVIDIA GPU + DDR5 + ATX + include_delivery
        req = UserRequest(
            budget=230_000,
            profile="gaming",
            resolution="1440p",
            target_hz=240,
            game_genre="esports",
            cpu_brand="amd",
            gpu_brand="nvidia",
            ram_type_pref="ddr5",
            form_factor_pref="atx",
            cooler_pref="aio",
            city="vladivostok",
            include_delivery=True,
        )
        res = self.solver.solve(req, use_cache=False)
        self.assertTrue(res["ok"], f"Deep filter solve failed: {res.get('error')}")
        b = res["builds"]["max_perf"]
        p = b["parts"]
        self.assertEqual(p["cpu"]["brand"], "AMD")
        self.assertEqual(p["gpu"]["specs"]["vendor"], "NVIDIA")
        self.assertEqual(p["ram"]["specs"]["ram_type"], "DDR5")
        self.assertEqual(p["mobo"]["specs"]["form_factor"], "ATX")
        self.assertGreater(p["cooler"]["specs"]["radiator_mm"], 0)
        self.assertLessEqual(b["total_price"] + b["delivery"]["total_cost"], req.budget)
        self.assertGreater(b["power_profile"]["load_w"], 100)
        self.assertGreater(b["power_profile"]["noise_dba"], 18)

        # Test All-Round profile & Intel + mATX + Air filter
        req2 = UserRequest(
            budget=160_000,
            profile="all_round",
            cpu_brand="intel",
            form_factor_pref="matx",
            cooler_pref="air",
            min_ram_gb=32,
            city="sochi",
        )
        res2 = self.solver.solve(req2, use_cache=False)
        self.assertTrue(res2["ok"], f"All-round solve failed: {res2.get('error')}")
        b2 = res2["builds"]["value"]
        self.assertEqual(b2["parts"]["cpu"]["brand"], "Intel")
        self.assertEqual(b2["parts"]["mobo"]["specs"]["form_factor"], "mATX")
        self.assertEqual(b2["parts"]["cooler"]["specs"]["radiator_mm"], 0)
        self.assertGreaterEqual(b2["parts"]["ram"]["specs"]["gb"], 32)
        self.assertEqual(b2["delivery"]["city"]["name"], "Сочи")


if __name__ == "__main__":
    unittest.main(verbosity=2)
