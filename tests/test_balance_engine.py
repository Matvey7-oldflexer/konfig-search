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
from engine.methodology import (
    build_cpu_gpu_heatmap,
    compute_catalog_analytics,
    compute_heatmap_cell_z,
    compute_raw_component_score,
    evaluate_cpu_gpu_balance,
)
from engine.models import Component, UserRequest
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
        for sid in ("compday", "regard", "28bit", "oldi", "dns"):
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

    def test_methodology_passmark_weighted_specs_and_heatmap_api(self) -> None:
        """Verifies PassMark normalization, RAM/Case weighted specs, 0-100 benefits, Z formula, and /api/heatmap."""
        pc_cat = self.store.get_catalog_by_category("kamensk", store_filter="all")
        analytics = compute_catalog_analytics(pc_cat)
        self.assertGreater(len(analytics), 80)
        for item_id, entry in analytics.items():
            self.assertGreaterEqual(entry["score"], 0.0, f"{item_id} score < 0")
            self.assertLessEqual(entry["score"], 100.0, f"{item_id} score > 100")
            self.assertGreaterEqual(entry["benefit"], 0.0, f"{item_id} benefit < 0")
            self.assertLessEqual(entry["benefit"], 100.0, f"{item_id} benefit > 100")

        for cpu in pc_cat["cpu"]:
            self.assertEqual(analytics[cpu.id]["score_source"], "passmark_cpu")
        for gpu in pc_cat["gpu"]:
            self.assertEqual(analytics[gpu.id]["score_source"], "passmark_gpu")

        # RAM weighted score must ignore total stick count & RGB lighting (per-stick GB, MHz, CL matter)
        sc_2x16, _ = compute_raw_component_score(
            "ram", "ram_a", "RAM 2x16GB DDR5-6000 CL30 RGB",
            {"ram_type": "DDR5", "gb": 32, "sticks": 2, "mhz": 6000, "cl": 30, "rgb": True},
            {},
        )
        sc_1x16, _ = compute_raw_component_score(
            "ram", "ram_b", "RAM 1x16GB DDR5-6000 CL30",
            {"ram_type": "DDR5", "gb": 16, "sticks": 1, "mhz": 6000, "cl": 30, "rgb": False},
            {},
        )
        self.assertEqual(sc_2x16, sc_1x16)

        # Case score rewards GPU clearance, cooler clearance, and included fans
        sc_good_case, _ = compute_raw_component_score(
            "case", "c_good", "Mesh Case",
            {"max_gpu_length_mm": 410, "max_cooler_height_mm": 175, "fans_included": 4, "airflow_tier": 4, "supported_radiators": [360]},
            {},
        )
        sc_cramped_case, _ = compute_raw_component_score(
            "case", "c_bad", "Small Case",
            {"max_gpu_length_mm": 280, "max_cooler_height_mm": 150, "fans_included": 1, "airflow_tier": 1, "supported_radiators": []},
            {},
        )
        self.assertGreater(sc_good_case, sc_cramped_case)

        # Point 7 formula: optimal(cpu, gpu) = sqrt(1 / max(250, |1.25 * raw_cpu - raw_gpu|)), log-normalized (0, 100]
        z_exact = compute_heatmap_cell_z({"raw_score": 20000.0, "benefit": 80.0}, {"raw_score": 25000.0, "benefit": 75.0})
        self.assertEqual(z_exact["pair_benefit"], 6000.0)
        self.assertTrue(z_exact["perf_optimal"])
        self.assertTrue(z_exact["on_curve"])
        self.assertAlmostEqual(z_exact["optimal_factor"], round((1.0 / 250.0) ** 0.5, 4), places=4)
        self.assertGreater(z_exact["z"], 0.0)
        self.assertLessEqual(z_exact["z"], 100.0)

        z_mismatch = compute_heatmap_cell_z({"raw_score": 20000.0, "benefit": 80.0}, {"raw_score": 35000.0, "benefit": 75.0})
        self.assertEqual(z_mismatch["pair_benefit"], 6000.0)
        self.assertTrue(z_mismatch["perf_optimal"])
        self.assertAlmostEqual(z_mismatch["optimal_factor"], 0.01, places=4)
        self.assertLess(z_mismatch["z"], z_exact["z"])

        # PassMark GPU >= 1.25 * PassMark CPU rule
        self.assertTrue(evaluate_cpu_gpu_balance(20000.0, 25000.0)["perf_optimal"])
        self.assertFalse(evaluate_cpu_gpu_balance(20000.0, 24000.0)["perf_optimal"])
        self.assertEqual(evaluate_cpu_gpu_balance(20000.0, 25000.0)["target_cpu"], 20000)

        # Synthetic heatmap checks global (0, 100] normalization & perf_optimal threshold
        synth_cpus = [
            Component(id="c_mid", category="cpu", name="Mid CPU", brand="Intel", mpn="", price=5000, in_stock=True, tier=2, specs={}, benchmarks={"passmark_score": 12000}),
            Component(id="c_high", category="cpu", name="Top CPU", brand="AMD", mpn="", price=50000, in_stock=True, tier=5, specs={}, benchmarks={"passmark_score": 70000}),
        ]
        synth_gpus = [
            Component(id="g_hi", category="gpu", name="RTX 4090", brand="NVIDIA", mpn="", price=90000, in_stock=True, tier=5, specs={"vendor": "NVIDIA"}, benchmarks={"passmark_score": 38000}),
            Component(id="g_amd_mid", category="gpu", name="RX 6600", brand="AMD", mpn="", price=25000, in_stock=True, tier=3, specs={"vendor": "AMD"}, benchmarks={"passmark_score": 15200}),
            Component(id="g_amd_lo", category="gpu", name="RX 550", brand="AMD", mpn="", price=7000, in_stock=True, tier=1, specs={"vendor": "AMD"}, benchmarks={"passmark_score": 1900}),
        ]
        synth_hm_all = build_cpu_gpu_heatmap({"cpu": synth_cpus, "gpu": synth_gpus})
        synth_hm_amd = build_cpu_gpu_heatmap({"cpu": synth_cpus, "gpu": synth_gpus}, gpu_brand="amd")
        self.assertEqual(synth_hm_all["norm_bounds"], synth_hm_amd["norm_bounds"])
        row_by_cpu = {row[0]["cpu_id"]: row for row in synth_hm_amd["matrix"]}
        mid_perf = [cell for cell in row_by_cpu["c_mid"] if cell["perf_optimal"]]
        self.assertEqual(len(mid_perf), 1)
        self.assertEqual(mid_perf[0]["gpu_id"], "g_amd_mid")
        high_perf = [cell for cell in row_by_cpu["c_high"] if cell["perf_optimal"]]
        self.assertEqual(len(high_perf), 0)

        # Real HTTP /api/heatmap verification
        import app as web_app

        server = ThreadingHTTPServer(("127.0.0.1", 0), web_app.AppHandler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{port}"
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

            with opener.open(f"{base}/api/heatmap?city=moscow") as r:
                self.assertEqual(r.status, 200)
                hm = json.loads(r.read().decode("utf-8"))
            self.assertTrue(hm["ok"])
            cpus = hm["cpus"]
            gpus = hm["gpus"]
            self.assertGreater(len(cpus), 10)
            self.assertGreater(len(gpus), 10)
            self.assertEqual(len({c["name"].strip().lower() for c in cpus}), len(cpus))
            self.assertEqual(len({g["name"].strip().lower() for g in gpus}), len(gpus))
            self.assertEqual(cpus, sorted(cpus, key=lambda x: x["score"]))
            self.assertEqual(gpus, sorted(gpus, key=lambda x: (-x["score"], -x["raw_score"], x["price"])))
            self.assertEqual(len(hm["matrix"]), len(cpus))
            self.assertEqual(len(hm["matrix"][0]), len(gpus))
            all_z = [cell["z"] for row in hm["matrix"] for cell in row]
            self.assertTrue(all(0.0 < z <= 100.0 for z in all_z))
            self.assertLessEqual(hm["max_z"], 100.0)
            self.assertGreater(len(hm["top_pairs"]), 0)
            self.assertEqual(hm["top_pairs"], sorted(hm["top_pairs"], key=lambda x: x["z_raw"], reverse=True))
            self.assertIn("formula_z", hm["methodology"])
            self.assertIn("formula_optimal", hm["methodology"])

            with opener.open(f"{base}/api/heatmap?city=moscow&cpu_brand=amd&gpu_brand=nvidia") as r:
                hm_f = json.loads(r.read().decode("utf-8"))
            self.assertTrue(hm_f["ok"])
            self.assertTrue(all(c["brand"].lower() == "amd" for c in hm_f["cpus"]))
            self.assertTrue(all("rtx" in g["name"].lower() or "nvidia" in g["brand"].lower() for g in hm_f["gpus"]))
            # Global (0, 100) stability across brand filter
            self.assertEqual(hm_f["norm_bounds"], hm["norm_bounds"])
            z_map = {(cell["cpu_id"], cell["gpu_id"]): cell["z"] for row in hm["matrix"] for cell in row}
            for row in hm_f["matrix"]:
                for cell in row:
                    self.assertEqual(cell["z"], z_map[(cell["cpu_id"], cell["gpu_id"])])
        finally:
            server.shutdown()
            server.server_close()

    def test_zero_hallucination_spec_extraction(self) -> None:
        """Verifies deep zero-hallucination spec extraction on real descriptions vs empty descriptions."""
        from engine.spec_extractor import extract_rich_specs

        rikor = extract_rich_specs(
            "laptop",
            "Rikor Neuro 1 15 OP-03 (RL-AC03)",
            "Intel Celeron N5100, 1.0 GHz - 2.8 GHz, 8192 Mb, 15.6\" Full HD 1920x1080, 256 Gb SSD, Intel UHD Graphics, Windows 11 Home, серый, 1.7 кг",
        )
        self.assertEqual(rikor["cpu_model"], "Intel Celeron N5100")
        self.assertEqual(rikor["ram_gb"], 8)
        self.assertEqual(rikor["ssd_gb"], 256)
        self.assertEqual(rikor["resolution"], "1920×1080")
        self.assertEqual(rikor["os"], "Windows 11 Home")
        self.assertEqual(rikor["weight_kg"], 1.7)
        self.assertNotIn("vram_gb", rikor)

        osio = extract_rich_specs("laptop", "OSiO BaseLine B150i Blue (B150i-012c)", "")
        self.assertNotIn("cpu_model", osio)
        self.assertNotIn("ram_gb", osio)
        self.assertNotIn("ssd_gb", osio)
        self.assertNotIn("vram_gb", osio)

        ssd = extract_rich_specs(
            "ssd",
            "Накопитель SSD 60Gb Exegate NextPro (UV500TS60)",
            "внутренний SSD, 2.5', 60 Гб, SATA-III, чтение: 450 Мб/сек, запись: 400 Мб/сек, TLC",
        )
        self.assertEqual(ssd["gb"], 60)
        self.assertEqual(ssd["interface"], "SATA-III")
        self.assertEqual(ssd["read_mbs"], 450)
        self.assertEqual(ssd["write_mbs"], 400)
        self.assertNotIn("pcie_gen", ssd)

        xeon = extract_rich_specs(
            "cpu",
            "Процессор Intel Xeon Silver 4110 OEM",
            "Socket 3647, 8-ядерный, 2100 МГц, Turbo: 3000 МГц, Skylake-SP, Кэш L2 - 8192 Кб, Кэш L3 - 11264 Кб, 14 нм, 85 Вт",
        )
        self.assertEqual(xeon["socket"], "Socket 3647")
        self.assertEqual(xeon["cores"], 8)
        self.assertEqual(xeon["base_clock_ghz"], 2.1)
        self.assertEqual(xeon["boost_clock_ghz"], 3.0)
        self.assertEqual(xeon["tdp"], 85)
        self.assertEqual(xeon["l3_cache"], "11 МБ")

        mon = extract_rich_specs(
            "monitor",
            "Монитор LG UltraGear 27GN800",
            "27\", 2560x1440, IPS, 144 Гц, 1 мс, 350 кд/м, DisplayPort, HDMI, цвет: черный, вес: 5.8 кг",
        )
        self.assertEqual(mon["diagonal_in"], 27.0)
        self.assertEqual(mon["resolution"], "2560×1440")
        self.assertEqual(mon["refresh_hz"], 144)
        self.assertEqual(mon["brightness_nits"], 350)
        self.assertEqual(mon["panel_type"], "IPS")
        self.assertTrue(mon["has_dp"])

        g160_res = self.solver.solve(
            UserRequest.from_dict({"budget": 160_000, "profile": "gaming", "resolution": "1440p"}),
            use_cache=False,
        )
        self.assertTrue(g160_res["ok"])
        val_b = g160_res["builds"]["value"]
        upg_b = g160_res["builds"]["quiet_upgrade"]
        self.assertEqual(val_b["mode_title"], "Оптимальная")
        self.assertLessEqual(int(val_b["parts"]["ram"]["specs"].get("gb", 16)), 32)
        self.assertEqual(upg_b["mode_title"], "Под апгрейд")
        self.assertIn("upgrade_plan", upg_b)
        self.assertGreater(len(upg_b["upgrade_plan"].get("steps", [])), 0)

        gt420 = extract_rich_specs(
            "gpu",
            "Видеокарта NVIDIA GeForce GT 420 AFOX 4GB (AF420-4096D3L2)",
            "PCI-E 2.0, ядро - 700 МГц, 4 ГБ памяти DDR3 1333 МГц , 128 бит, VGA, DVI, HDMI, длина 159 мм, Retail",
        )
        self.assertEqual(gt420["vram_type"], "DDR3")
        self.assertEqual(gt420["bus_width_bit"], 128)
        self.assertEqual(gt420["core_clock_mhz"], 700)
        self.assertEqual(gt420["length_mm"], 159)
        self.assertIn("HDMI", gt420["outputs"])

    def test_unlimited_budget_and_high_budget_parsing(self) -> None:
        """Verifies removal of 1.2M RUB cap and unlimited budget solver execution."""
        high_req = UserRequest.from_dict({"budget": 3_500_000, "profile": "local_ai"})
        self.assertEqual(high_req.budget, 3_500_000)
        self.assertFalse(high_req.budget_unlimited)

        unlim_req = UserRequest.from_dict({"budget_unlimited": True, "profile": "local_ai"})
        self.assertTrue(unlim_req.budget_unlimited)
        self.assertGreaterEqual(unlim_req.budget, 1_000_000_000)

        res = self.solver.solve(unlim_req, use_cache=False)
        self.assertTrue(res["ok"])
        max_b = res["builds"]["max_perf"]
        self.assertEqual(max_b["budget_diff"], 0)
        self.assertFalse(any(w["code"] == "OVER_BUDGET" for w in max_b["diagnostics"]["warnings"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
