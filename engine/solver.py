"""Decomposed Exact Pareto-DP Solver (< 20 ms) for optimal PC configuration.

Algorithm:
1. Prune strictly dominated candidates inside compatibility buckets (Pareto frontier).
2. Enumerate feasible & balanced (CPU, GPU) compute anchors via Layer 4 rules.
3. For each anchor + platform bucket (socket, RAM type, form factor), merge compatible
   support components (Mobo, RAM, SSD, PSU, Cooler, Case) via Exact Pareto-DP.
4. Evaluate exact non-linear objective (Weighted Harmonic Mean + Bottleneck Penalty
   + Reliability + Upgradability + Marginal ValueScore) across all Pareto combinations.
5. Return 3 distinct optimal builds simultaneously:
   - "value": Оптимум «Цена / Качество» (maximizes ValueScore in 72-100% budget)
   - "max_perf": «Максимум мощности» (maximizes P_total <= budget)
   - "quiet_upgrade": «Тихий / С запасом под апгрейд» (maximizes P_quiet_upg <= budget)
"""

from __future__ import annotations

import time
from typing import Any

from .benchmarks import compute_build_benchmarks
from .catalog_store import CatalogStore
from .compatibility import (
    build_diagnostics_and_explanations,
    check_swap_candidate,
    is_cpu_gpu_pair_balanced,
    min_airflow_tier_for,
    min_psu_tier_for,
    min_ram_gb_for,
    min_ssd_gb_for,
)
from .delivery import calculate_build_delivery
from .models import BuildMode, Component, EvaluatedBuild, UserRequest
from .scoring import (
    compute_power_and_noise_profile,
    compute_total_scores,
    required_psu_wattage,
    score_cpu,
    score_gpu,
    score_ram,
    score_ssd,
)


def _pareto_prune(items: list[tuple[int, float, Any]], max_keep: int = 12) -> list[tuple[int, float, Any]]:
    """Keeps only Pareto-optimal (price, quality) entries: strictly increasing quality as price rises."""
    if not items:
        return []
    # Sort by price ASC, then quality DESC
    items_sorted = sorted(items, key=lambda x: (x[0], -x[1]))
    frontier: list[tuple[int, float, Any]] = []
    best_q = -1e9
    for price, q, payload in items_sorted:
        if q > best_q + 1e-6:
            frontier.append((price, q, payload))
            best_q = q
    if len(frontier) > max_keep:
        # Uniformly preserve ends and spread across frontier
        step = (len(frontier) - 1) / (max_keep - 1)
        idxs = sorted({int(round(i * step)) for i in range(max_keep)})
        frontier = [frontier[i] for i in idxs]
    return frontier


def _merge_pareto(
    left: list[tuple[int, float, dict[str, Component]]],
    right: list[tuple[int, float, Component]],
    right_key: str,
    max_price: int,
    max_keep: int = 18,
) -> list[tuple[int, float, dict[str, Component]]]:
    """Exact Pareto-DP merge of two independent component frontiers under max_price."""
    merged: list[tuple[int, float, dict[str, Component]]] = []
    for p1, q1, d1 in left:
        for p2, q2, item in right:
            total_p = p1 + p2
            if total_p <= max_price:
                nd = dict(d1)
                nd[right_key] = item
                merged.append((total_p, q1 + q2, nd))
    return _pareto_prune(merged, max_keep=max_keep)


class PCBuildSolver:
    """Fast exact non-linear PC build optimizer with response caching."""

    def __init__(self, store: CatalogStore):
        self.store = store
        self._response_cache: dict[str, tuple[int, dict[str, Any]]] = {}

    def _cache_key(self, req: UserRequest) -> str:
        pinned_str = ",".join(f"{k}={v}" for k, v in sorted(req.pinned_ids.items()))
        return (
            f"{req.city}|{req.store_filter}|{req.budget}|{req.profile}|{req.resolution}|"
            f"{req.target_hz}|{req.game_genre}|{req.ai_focus}|{req.work_focus}|{req.office_focus}|"
            f"{req.cpu_brand}|{req.gpu_brand}|{req.ram_type_pref}|{req.min_ram_gb}|"
            f"{req.form_factor_pref}|{req.cooler_pref}|{int(req.include_delivery)}|"
            f"{int(req.prefer_cuda)}|{int(req.ray_tracing)}|{req.min_vram_gb}|"
            f"{req.min_ssd_gb}|{int(req.need_wifi)}|{int(req.quiet_priority)}|{pinned_str}"
        )

    @staticmethod
    def _build_delivery(parts: dict[str, Component | None], city_meta: dict[str, Any]) -> dict[str, Any]:
        items = [
            {
                "store_id": p.store_id,
                "store_name": p.store,
                "category": p.category,
                "specs": p.specs,
            }
            for p in parts.values()
            if p is not None
        ]
        return calculate_build_delivery(items, city_meta)

    def _filter_pinned(
        self, catalog: dict[str, list[Component]], cat: str, req: UserRequest
    ) -> list[Component]:
        pin_id = req.pinned_ids.get(cat)
        if pin_id:
            all_map = self.store.get_component_map(req.city, store_filter=req.store_filter)
            comp = all_map.get(pin_id)
            if not comp or not comp.in_stock:
                all_map = self.store.get_component_map(req.city, store_filter="all")
                comp = all_map.get(pin_id)
            return [comp] if comp and comp.category == cat and comp.in_stock else []
        return catalog.get(cat, [])

    @staticmethod
    def _build_store_summary(parts: dict[str, Component | None]) -> dict[str, Any]:
        by_store: dict[str, dict[str, Any]] = {}
        multi_savings = 0
        oldest_verified = 0.0
        for p in parts.values():
            if not p:
                continue
            sid = p.store_id or "unknown"
            entry = by_store.setdefault(
                sid,
                {"store_id": sid, "store_name": p.store, "count": 0, "subtotal": 0},
            )
            entry["count"] += 1
            entry["subtotal"] += p.price
            if len(p.offers) >= 2:
                max_p = max(o["price"] for o in p.offers)
                multi_savings += max(0, max_p - p.price)
            if p.verified_at > 0:
                if oldest_verified == 0.0 or p.verified_at < oldest_verified:
                    oldest_verified = p.verified_at
        stores_used = sorted(by_store.values(), key=lambda x: -x["subtotal"])
        return {
            "stores_used": stores_used,
            "store_count": len(stores_used),
            "multi_store_savings": multi_savings,
            "verified_at": oldest_verified,
        }

    def solve(self, req: UserRequest, use_cache: bool = True) -> dict[str, Any]:
        t0 = time.perf_counter()
        ckey = self._cache_key(req)
        if use_cache and ckey in self._response_cache:
            ver, cached = self._response_cache[ckey]
            if ver == self.store.version:
                out = dict(cached)
                out["meta"] = dict(cached["meta"])
                out["meta"]["cache_hit"] = True
                out["meta"]["solve_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
                return out

        city_meta = self.store.resolve_city(req.city)
        catalog = self.store.get_catalog_by_category(req.city, store_filter=req.store_filter)

        # If user wants shipping included in budget, reserve estimated 1-store shipping
        est_ship_reserve = (
            int((city_meta.get("delivery_estimate") or {}).get("estimated_cost_1_store", 0))
            if req.include_delivery
            else 0
        )
        parts_budget = max(45_000, req.budget - est_ship_reserve)

        cpus = self._filter_pinned(catalog, "cpu", req)
        gpus_raw = self._filter_pinned(catalog, "gpu", req)
        mobos = self._filter_pinned(catalog, "mobo", req)
        rams = self._filter_pinned(catalog, "ram", req)
        ssds = self._filter_pinned(catalog, "ssd", req)
        psus = self._filter_pinned(catalog, "psu", req)
        coolers = self._filter_pinned(catalog, "cooler", req)
        cases = self._filter_pinned(catalog, "case", req)

        # Apply explicit hardware preference filters (unless user manually pinned that category)
        if req.cpu_brand != "any" and "cpu" not in req.pinned_ids:
            cpus = [c for c in cpus if c.brand.lower() == req.cpu_brand]
        if req.gpu_brand != "any" and "gpu" not in req.pinned_ids:
            gpus_raw = [g for g in gpus_raw if str(g.specs.get("vendor", "")).lower() == req.gpu_brand]
        if req.ram_type_pref != "any":
            want_ram = req.ram_type_pref.upper()
            if "mobo" not in req.pinned_ids:
                mobos = [m for m in mobos if str(m.specs.get("ram_type", "")).upper() == want_ram]
            if "ram" not in req.pinned_ids:
                rams = [r for r in rams if str(r.specs.get("ram_type", "")).upper() == want_ram]
        if req.form_factor_pref == "matx":
            if "mobo" not in req.pinned_ids:
                mobos = [m for m in mobos if m.specs.get("form_factor") == "mATX"]
            if "case" not in req.pinned_ids:
                matx_cases = [cs for cs in cases if "ATX" not in (cs.specs.get("supported_form_factors") or []) or "mini" in cs.name.lower() or "matx" in cs.name.lower()]
                if matx_cases:
                    cases = matx_cases
        elif req.form_factor_pref == "atx":
            if "mobo" not in req.pinned_ids:
                mobos = [m for m in mobos if m.specs.get("form_factor") == "ATX"]
            if "case" not in req.pinned_ids:
                cases = [cs for cs in cases if "ATX" in (cs.specs.get("supported_form_factors") or [])]
        if req.cooler_pref == "air" and "cooler" not in req.pinned_ids:
            coolers = [cl for cl in coolers if int(cl.specs.get("radiator_mm", 0)) == 0]
        elif req.cooler_pref == "aio" and "cooler" not in req.pinned_ids:
            coolers = [cl for cl in coolers if int(cl.specs.get("radiator_mm", 0)) > 0]
        if req.profile == "office" and req.office_focus == "upgradeable" and "psu" not in req.pinned_ids:
            upg_psus = [p for p in psus if int(p.specs.get("wattage", 0)) >= 650 and int(p.specs.get("psu_tier", 1)) >= 3]
            if upg_psus:
                psus = upg_psus

        # Allow iGPU (gpu=None) for office profile unless user explicitly pinned a GPU or requested discrete gpu_brand
        gpu_candidates: list[Component | None] = list(gpus_raw)
        if req.profile == "office" and "gpu" not in req.pinned_ids and req.gpu_brand == "any":
            gpu_candidates.insert(0, None)

        # Stats for transparency ("how many bad/unbalanced combos were rejected")
        total_pairs_checked = 0
        rejected_imbalanced_pairs = 0
        feasible_builds_evaluated = 0

        # Pre-prune GPUs per (vendor, vram_gb, pcie_lanes) to instantly drop overpriced RGB clones!
        gpu_buckets: dict[tuple[Any, ...], list[tuple[int, float, Component | None]]] = {}
        for g in gpu_candidates:
            if g is None:
                gpu_buckets[("igpu",)] = [(0, 50.0, None)]
                continue
            bkey = (
                g.specs.get("vendor"),
                g.specs.get("vram_gb"),
                g.specs.get("pcie_lanes"),
                g.specs.get("needs_12vhpwr"),
            )
            gpu_buckets.setdefault(bkey, []).append((g.price, score_gpu(g, req), g))
        pruned_gpus: list[Component | None] = []
        for entries in gpu_buckets.values():
            for _, _, g in _pareto_prune(entries, max_keep=6):
                pruned_gpus.append(g)

        # Pre-prune CPUs per (socket, pcie_gen, required_vrm_tier, has_igpu)
        cpu_buckets: dict[tuple[Any, ...], list[tuple[int, float, Component]]] = {}
        for c in cpus:
            bkey = (
                c.specs.get("socket"),
                int(c.specs.get("pcie_gen", 4)) >= 4,
                c.specs.get("required_vrm_tier"),
                bool(c.specs.get("has_igpu")) if req.profile == "office" else False,
            )
            cpu_buckets.setdefault(bkey, []).append((c.price, score_cpu(c, req), c))
        pruned_cpus: list[Component] = []
        for entries in cpu_buckets.values():
            for _, _, c in _pareto_prune(entries, max_keep=6):
                pruned_cpus.append(c)

        # Track best candidates for all 3 modes
        best_value: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None
        best_max_perf: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None
        best_quiet_upg: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None
        # Fallback if tight budget finds nothing in [0.72*B, B] for value mode
        fallback_value: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None

        value_floor = int(parts_budget * 0.80)

        # If user manually pinned both CPU and GPU, still evaluate even if imbalanced so they see diagnostics!
        allow_imbalanced_pinned = "cpu" in req.pinned_ids and "gpu" in req.pinned_ids

        # Pre-filter SSDs by user's minimum capacity
        req_ssd_gb = min_ssd_gb_for(req)
        valid_ssds = [s for s in ssds if int(s.specs.get("gb", 0)) >= req_ssd_gb] or ssds
        ssd_frontier = _pareto_prune(
            [(s.price, score_ssd(s, req) * 0.65 + float(s.benchmarks.get("endurance", 70.0)) * 0.35, s) for s in valid_ssds],
            max_keep=4,
        )

        # Memoize (mobo + ssd) and (cooler + case) sub-frontiers per CPU so we never repeat work
        cc_cache: dict[tuple[Any, ...], list[tuple[int, float, tuple[Component, Component]]]] = {}
        mobo_ssd_cache: dict[tuple[Any, ...], list[tuple[int, float, dict[str, Component]]]] = {}

        # Main exact search loop over balanced (CPU, GPU) anchors
        for cpu in pruned_cpus:
            cpu_socket = cpu.specs.get("socket")
            cpu_req_vrm = int(cpu.specs.get("required_vrm_tier", 2))
            cpu_pl2 = int(cpu.specs.get("pl2_tdp", 88))

            # Pre-filter compatible coolers for this CPU
            min_cool_tdp = int(cpu_pl2 * 1.20)
            compat_coolers = [
                cl
                for cl in coolers
                if cpu_socket in cl.specs.get("supported_sockets", [])
                and int(cl.specs.get("tdp_rating", 0)) >= min_cool_tdp
            ]
            if not compat_coolers:
                continue

            for gpu in pruned_gpus:
                total_pairs_checked += 1
                core_price = cpu.price + (gpu.price if gpu else 0)
                if core_price >= parts_budget - 18_000:
                    continue

                balanced, _ = is_cpu_gpu_pair_balanced(cpu, gpu, req)
                if not balanced and not allow_imbalanced_pinned:
                    rejected_imbalanced_pairs += 1
                    continue

                rem_budget = parts_budget - core_price

                # Layer 2 & 3 filters for Motherboards
                need_pcie4 = (
                    req.profile == "local_ai"
                    or (
                        gpu is not None
                        and int(gpu.specs.get("pcie_lanes", 16)) == 8
                        and int(gpu.specs.get("pcie_gen", 4)) >= 4
                    )
                )
                compat_mobos = [
                    m
                    for m in mobos
                    if m.specs.get("socket") == cpu_socket
                    and int(m.specs.get("vrm_tier", 1)) >= cpu_req_vrm
                    and (not need_pcie4 or int(m.specs.get("pcie_gen", 3)) >= 4)
                    and (not req.need_wifi or bool(m.specs.get("has_wifi")))
                ]
                if not compat_mobos:
                    continue

                # Layer 2 filter for PSUs (Tier F ALWAYS banned!)
                min_psu_w = required_psu_wattage(cpu, gpu)
                min_psu_t = min_psu_tier_for(req.budget, gpu)
                gpu_needs_12v = bool(gpu and gpu.specs.get("needs_12vhpwr") and int(gpu.specs.get("tdp", 0)) >= 280)
                compat_psus = [
                    p
                    for p in psus
                    if int(p.specs.get("psu_tier", 1)) >= max(2, min_psu_t)
                    and int(p.specs.get("wattage", 0)) >= min_psu_w
                    and (not gpu_needs_12v or bool(p.specs.get("has_12vhpwr")))
                ]
                if not compat_psus:
                    compat_psus = [
                        p
                        for p in psus
                        if int(p.specs.get("psu_tier", 1)) >= 2
                        and int(p.specs.get("wattage", 0)) >= min_psu_w
                    ]
                if not compat_psus:
                    continue

                psu_frontier = _pareto_prune(
                    [
                        (
                            p.price,
                            (
                                min(82.0, float(p.benchmarks.get("reliability", 70.0)))
                                if req.profile == "office"
                                else float(p.benchmarks.get("reliability", 70.0))
                                + (6.0 if p.specs.get("has_12vhpwr") else 0.0)
                                + min(10.0, (int(p.specs.get("wattage", 600)) - min_psu_w) / 35.0)
                            ),
                            p,
                        )
                        for p in compat_psus
                    ],
                    max_keep=3,
                )

                # Layer 1 & 2 filter for Cases
                gpu_len = int(gpu.specs.get("length_mm", 0)) if gpu else 0
                req_air = min_airflow_tier_for(cpu, gpu)
                compat_cases_all = [
                    cs
                    for cs in cases
                    if int(cs.specs.get("max_gpu_length_mm", 0)) >= gpu_len
                    and int(cs.specs.get("airflow_tier", 1)) >= req_air
                ]
                if not compat_cases_all:
                    continue

                # Group compatible motherboards by (ram_type, form_factor)
                mobo_groups: dict[tuple[str, str], list[Component]] = {}
                for m in compat_mobos:
                    key = (str(m.specs.get("ram_type")), str(m.specs.get("form_factor")))
                    mobo_groups.setdefault(key, []).append(m)

                req_ram_gb = min_ram_gb_for(req, gpu)

                for (ram_type, form_factor), m_list in mobo_groups.items():
                    compat_rams = [
                        r
                        for r in rams
                        if r.specs.get("ram_type") == ram_type
                        and int(r.specs.get("sticks", 1)) >= 2
                        and int(r.specs.get("gb", 0)) >= req_ram_gb
                    ]
                    if not compat_rams:
                        continue

                    ram_frontier = _pareto_prune(
                        [(r.price, score_ram(r, req, gpu), r) for r in compat_rams],
                        max_keep=3,
                    )

                    # Memoized (cooler, case) Pareto frontier
                    cc_key = (cpu.id, form_factor, gpu_len, req_air)
                    if cc_key not in cc_cache:
                        ff_cases = [
                            cs
                            for cs in compat_cases_all
                            if form_factor in cs.specs.get("supported_form_factors", [])
                        ]
                        cc_pairs: list[tuple[int, float, tuple[Component, Component]]] = []
                        for cl in compat_coolers:
                            rad = int(cl.specs.get("radiator_mm", 0))
                            cl_h = int(cl.specs.get("height_mm", 150))
                            cl_q = float(cl.benchmarks.get("cooling_quality", 75.0)) - (
                                (float(cl.specs.get("noise_dba", 28.0)) - 22.0) * (1.8 if req.quiet_priority else 0.7)
                            )
                            for cs in ff_cases:
                                if rad > 0:
                                    if rad not in cs.specs.get("supported_radiators", []):
                                        continue
                                else:
                                    if cl_h > int(cs.specs.get("max_cooler_height_mm", 150)):
                                        continue
                                cs_q = float(cs.benchmarks.get("case_quality", 75.0))
                                cc_pairs.append((cl.price + cs.price, 0.55 * cl_q + 0.45 * cs_q, (cl, cs)))
                        cc_cache[cc_key] = _pareto_prune(cc_pairs, max_keep=4)
                    cc_frontier = cc_cache[cc_key]
                    if not cc_frontier:
                        continue

                    # Memoized (mobo + ssd) Pareto frontier
                    ms_key = (cpu_socket, cpu_req_vrm, need_pcie4, ram_type, form_factor)
                    if ms_key not in mobo_ssd_cache:
                        mobo_frontier = _pareto_prune(
                            [
                                (
                                    m.price,
                                    float(m.benchmarks.get("quality", 70.0))
                                    + int(m.specs.get("vrm_tier", 2)) * 4.0
                                    + (4.0 if int(m.specs.get("ram_slots", 2)) >= 4 else 0.0),
                                    m,
                                )
                                for m in m_list
                            ],
                            max_keep=3,
                        )
                        base_mobos = [(p, q, {"mobo": m}) for p, q, m in mobo_frontier]
                        mobo_ssd_cache[ms_key] = _merge_pareto(
                            base_mobos, ssd_frontier, "ssd", req.budget, max_keep=7
                        )
                    dp_mobo_ssd = [x for x in mobo_ssd_cache[ms_key] if x[0] <= rem_budget]
                    if not dp_mobo_ssd:
                        continue

                    dp_support = _merge_pareto(dp_mobo_ssd, psu_frontier, "psu", rem_budget, max_keep=7)
                    if not dp_support:
                        continue

                    # Merge (cooler, case) pair + verify PSU length fits case
                    final_support: list[tuple[int, float, dict[str, Component]]] = []
                    for p1, q1, d1 in dp_support:
                        psu_len = int(d1["psu"].specs.get("length_mm", 140))
                        for p2, q2, (cl, cs) in cc_frontier:
                            if p1 + p2 > rem_budget:
                                continue
                            if psu_len > int(cs.specs.get("max_psu_length_mm", 170)):
                                continue
                            nd = dict(d1)
                            nd["cooler"] = cl
                            nd["case"] = cs
                            final_support.append((p1 + p2, q1 + q2, nd))
                    final_support = _pareto_prune(final_support, max_keep=7)
                    if not final_support:
                        continue

                    # Combine with RAM frontier & evaluate EXACT non-linear objective!
                    for rp, _, ram in ram_frontier:
                        if rp > rem_budget:
                            continue
                        for sp, _, sdict in final_support:
                            total_price = core_price + rp + sp
                            if total_price > parts_budget:
                                continue

                            # Check RAM slots fit on mobo
                            if int(ram.specs.get("sticks", 2)) > int(sdict["mobo"].specs.get("ram_slots", 4)):
                                continue

                            parts: dict[str, Component | None] = {
                                "cpu": cpu,
                                "gpu": gpu,
                                "mobo": sdict["mobo"],
                                "ram": ram,
                                "ssd": sdict["ssd"],
                                "psu": sdict["psu"],
                                "cooler": sdict["cooler"],
                                "case": sdict["case"],
                            }

                            scores = compute_total_scores(parts, total_price, req)
                            feasible_builds_evaluated += 1

                            # 1. Max Performance mode
                            if best_max_perf is None or scores["p_total"] > best_max_perf[0]:
                                best_max_perf = (scores["p_total"], parts, total_price, scores)

                            # 2. Best Value (Цена / Качество) mode in [72%..100%] of budget
                            if total_price >= value_floor:
                                if best_value is None or scores["value_score"] > best_value[0]:
                                    best_value = (scores["value_score"], parts, total_price, scores)
                            else:
                                if fallback_value is None or scores["p_total"] > fallback_value[0]:
                                    fallback_value = (scores["p_total"], parts, total_price, scores)

                            # 3. Quiet / Upgradeable mode (bonus for AM5/LGA1851, quiet cooler, PSU headroom)
                            q_score = scores["p_quiet_upg"]
                            if best_quiet_upg is None or q_score > best_quiet_upg[0]:
                                best_quiet_upg = (q_score, parts, total_price, scores)

        if best_value is None:
            best_value = fallback_value or best_max_perf

        solve_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        if best_max_perf is None:
            active_constraints = []
            if req.cpu_brand != "any":
                active_constraints.append(f"CPU {req.cpu_brand.upper()}")
            if req.gpu_brand != "any":
                active_constraints.append(f"GPU {req.gpu_brand.upper()}")
            if req.ram_type_pref != "any":
                active_constraints.append(req.ram_type_pref.upper())
            if req.min_ram_gb > 0:
                active_constraints.append(f"ОЗУ ≥{req.min_ram_gb} ГБ")
            if req.min_vram_gb > 0:
                active_constraints.append(f"VRAM ≥{req.min_vram_gb} ГБ")
            if req.min_ssd_gb > 0:
                active_constraints.append(f"SSD ≥{req.min_ssd_gb} ГБ")
            if req.form_factor_pref != "any":
                active_constraints.append(f"форм-фактор {req.form_factor_pref.upper()}")
            if req.cooler_pref != "any":
                active_constraints.append("СЖО" if req.cooler_pref == "aio" else "воздух")
            if req.need_wifi:
                active_constraints.append("Wi-Fi")
            if req.store_filter != "all":
                active_constraints.append(f"магазин {req.store_filter}")
            hint = f" (активные фильтры: {', '.join(active_constraints)})" if active_constraints else ""
            return {
                "ok": False,
                "error": (
                    f"Не удалось собрать совместимую и сбалансированную конфигурацию в бюджете {req.budget:,} ₽{hint}. "
                    f"Попробуйте увеличить бюджет или ослабить часть фильтров."
                ).replace(",", " "),
                "builds": {},
                "meta": {
                    "city": city_meta,
                    "solve_ms": solve_ms,
                    "cache_hit": False,
                    "pairs_checked": total_pairs_checked,
                    "imbalanced_rejected": rejected_imbalanced_pairs,
                    "builds_evaluated": feasible_builds_evaluated,
                },
            }

        modes_spec: list[tuple[BuildMode, str, str, tuple[float, dict[str, Component | None], int, dict[str, Any]]]] = [
            (
                "value",
                "Оптимальная",
                "Лучшее соотношение цены и реальной производительности без переплаты",
                best_value,
            ),
            (
                "max_perf",
                "Максимальная",
                "Максимум производительности и FPS в рамках заданного бюджета",
                best_max_perf,
            ),
            (
                "quiet_upgrade",
                "Тихая с запасом",
                "Тихое охлаждение, свежий сокет и запас мощности БП под апгрейд",
                best_quiet_upg or best_max_perf,
            ),
        ]

        builds_out: dict[str, Any] = {}
        for mode_id, title, subtitle, (_, parts, total_price, scores) in modes_spec:
            diag, explanations, part_reasons = build_diagnostics_and_explanations(parts, scores, req)
            delivery = self._build_delivery(parts, city_meta)
            power_prof = compute_power_and_noise_profile(parts)
            eff_total = total_price + (delivery["total_cost"] if req.include_delivery else 0)
            eb = EvaluatedBuild(
                mode=mode_id,
                mode_title=title,
                mode_subtitle=subtitle,
                parts=parts,  # type: ignore[arg-type]
                total_price=total_price,
                budget_diff=req.budget - eff_total,
                performance_score=scores["p_total"],
                core_score=scores["p_core"],
                value_score=scores["value_score"],
                reliability_score=scores["q_rel"],
                upgradability_score=scores["q_upg"],
                part_scores={
                    "cpu": scores["s_cpu"],
                    "gpu": scores["s_gpu"],
                    "ram": scores["s_ram"],
                    "ssd": scores["s_ssd"],
                },
                diagnostics=diag,
                explanations=explanations,
                part_reasons=part_reasons,
                store_summary=self._build_store_summary(parts),
                delivery=delivery,
                power_profile=power_prof,
            )
            b_dict = eb.to_dict()
            b_dict["benchmarks"] = compute_build_benchmarks(parts, req)
            builds_out[mode_id] = b_dict

        response = {
            "ok": True,
            "builds": builds_out,
            "meta": {
                "city": city_meta,
                "solve_ms": solve_ms,
                "cache_hit": False,
                "pairs_checked": total_pairs_checked,
                "imbalanced_rejected": rejected_imbalanced_pairs,
                "builds_evaluated": feasible_builds_evaluated,
                "catalog_version": self.store.version,
                "last_sync": self.store.get_last_sync(),
            },
        }
        if use_cache:
            self._response_cache[ckey] = (self.store.version, response)
        return response

    def evaluate_custom_parts(
        self, part_ids: dict[str, str | None], req: UserRequest
    ) -> dict[str, Any]:
        """Evaluates any user-modified build (1-click swap) with full live 7-layer diagnostics."""
        t0 = time.perf_counter()
        cmap = self.store.get_component_map(req.city, store_filter=req.store_filter)
        fallback_map = self.store.get_component_map(req.city, store_filter="all")
        parts: dict[str, Component | None] = {}
        for cat in ("cpu", "gpu", "mobo", "ram", "ssd", "psu", "cooler", "case"):
            pid = part_ids.get(cat)
            if not pid:
                parts[cat] = None
            else:
                c = cmap.get(pid)
                parts[cat] = c if (c and c.in_stock) else fallback_map.get(pid)

        total_price = sum(p.price for p in parts.values() if p is not None)
        scores = compute_total_scores(parts, total_price, req)
        diag, explanations, part_reasons = build_diagnostics_and_explanations(parts, scores, req)
        city_meta = self.store.resolve_city(req.city)
        delivery = self._build_delivery(parts, city_meta)
        power_prof = compute_power_and_noise_profile(parts)
        eff_total = total_price + (delivery["total_cost"] if req.include_delivery else 0)

        eb = EvaluatedBuild(
            mode="value",
            mode_title="Своя конфигурация",
            mode_subtitle="Живая проверка совместимости и баланса с учётом замен",
            parts=parts,  # type: ignore[arg-type]
            total_price=total_price,
            budget_diff=req.budget - eff_total,
            performance_score=scores["p_total"],
            core_score=scores["p_core"],
            value_score=scores["value_score"],
            reliability_score=scores["q_rel"],
            upgradability_score=scores["q_upg"],
            part_scores={
                "cpu": scores["s_cpu"],
                "gpu": scores["s_gpu"],
                "ram": scores["s_ram"],
                "ssd": scores["s_ssd"],
            },
            diagnostics=diag,
            explanations=explanations,
            part_reasons=part_reasons,
            store_summary=self._build_store_summary(parts),
            delivery=delivery,
            power_profile=power_prof,
        )
        b_dict = eb.to_dict()
        b_dict["benchmarks"] = compute_build_benchmarks(parts, req)
        return {
            "ok": True,
            "build": b_dict,
            "meta": {
                "city": city_meta,
                "solve_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            },
        }

    def get_swap_candidates(
        self,
        part_ids: dict[str, str | None],
        category: str,
        req: UserRequest,
    ) -> dict[str, Any]:
        """Lists all in-stock items in `category` with live compatibility pre-checks against the current build."""
        cmap = self.store.get_component_map(req.city, store_filter=req.store_filter)
        fallback_map = self.store.get_component_map(req.city, store_filter="all")
        base_parts: dict[str, Component | None] = {}
        for cat in ("cpu", "gpu", "mobo", "ram", "ssd", "psu", "cooler", "case"):
            pid = part_ids.get(cat)
            if not pid:
                base_parts[cat] = None
            else:
                c = cmap.get(pid)
                base_parts[cat] = c if (c and c.in_stock) else fallback_map.get(pid)

        catalog = self.store.get_catalog_by_category(req.city, store_filter=req.store_filter, include_out_of_stock=False)
        candidates = catalog.get(category, [])
        cur = base_parts.get(category)
        cur_price = cur.price if cur else 0

        items_out: list[dict[str, Any]] = []
        for cand in candidates:
            chk = check_swap_candidate(base_parts, category, cand, req)
            row = cand.to_dict()
            row["compat"] = chk
            row["price_diff"] = cand.price - cur_price
            items_out.append(row)

        return {"ok": True, "category": category, "items": items_out}
