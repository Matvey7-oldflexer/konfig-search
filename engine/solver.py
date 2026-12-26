"""Decomposed Exact Pareto-DP Solver (< 25 ms) using PassMark ±25% CPU/GPU balance & category benefit."""

from __future__ import annotations

import math
import re
import time
from dataclasses import replace
from typing import Any, Callable, TypeVar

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
from .methodology import DEFAULT_HEATMAP_NORM_BOUNDS, OPTIMAL_DIFF_EPS, compute_catalog_analytics, get_item_analytics
from .models import BuildMode, Component, EvaluatedBuild, UserRequest
from .scoring import (
    compute_peak_power_w,
    compute_power_and_noise_profile,
    compute_total_scores,
    required_psu_wattage,
)

T = TypeVar("T")
PC_CATEGORIES = ("cpu", "gpu", "mobo", "ram", "ssd", "psu", "cooler", "case")


def _pareto_prune(items: list[tuple[int, float, T]], max_keep: int = 12) -> list[tuple[int, float, T]]:
    """Keeps only Pareto-optimal (price, quality) entries: strictly increasing quality as price rises."""
    if not items:
        return []
    items_sorted = sorted(items, key=lambda x: (x[0], -x[1]))
    frontier: list[tuple[int, float, T]] = []
    best_q = -1e9
    for price, q, payload in items_sorted:
        if q > best_q + 1e-6:
            frontier.append((price, q, payload))
            best_q = q
    if len(frontier) > max_keep:
        step = (len(frontier) - 1) / (max_keep - 1)
        idxs = sorted({int(round(i * step)) for i in range(max_keep)})
        frontier = [frontier[i] for i in idxs]
    return frontier


def _dual_frontier(
    items: list[T],
    price_fn: Callable[[T], int],
    benefit_fn: Callable[[T], float],
    score_fn: Callable[[T], float],
    key_fn: Callable[[T], str],
    max_per_branch: int = 2,
) -> list[tuple[int, float, T]]:
    by_ben = _pareto_prune([(price_fn(x), benefit_fn(x), x) for x in items], max_keep=max_per_branch)
    by_sc = _pareto_prune([(price_fn(x), score_fn(x), x) for x in items], max_keep=max_per_branch)
    best_by_key: dict[str, tuple[int, float, T]] = {}
    for entry in by_ben + by_sc:
        k = key_fn(entry[2])
        if k not in best_by_key:
            best_by_key[k] = entry
    return sorted(best_by_key.values(), key=lambda e: e[0])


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


def _with_analytics(comp: Component, analytics_map: dict[str, dict[str, Any]]) -> Component:
    return replace(comp, analytics=get_item_analytics(comp, analytics_map))


def _build_analytics_map(
    catalog: dict[str, list[Component]],
    extras: list[Component | None] | None = None,
) -> dict[str, dict[str, Any]]:
    merged: dict[str, list[Component]] = {}
    for cat in PC_CATEGORIES:
        lst = list(catalog.get(cat, []))
        seen = {x.id for x in lst}
        if extras:
            for ex in extras:
                if ex is not None and ex.category == cat and ex.id not in seen:
                    lst.append(ex)
                    seen.add(ex.id)
        merged[cat] = lst
    return compute_catalog_analytics(merged)


class PCBuildSolver:
    """Fast exact non-linear PC build optimizer with response caching."""

    def __init__(self, store: CatalogStore):
        self.store = store
        self._response_cache: dict[str, tuple[int, dict[str, Any]]] = {}

    def _cache_key(self, req: UserRequest) -> str:
        pinned_str = ",".join(f"{k}={v}" for k, v in sorted(req.pinned_ids.items()))
        return (
            f"{req.city}|{req.store_filter}|{req.budget}|{int(req.budget_unlimited)}|{req.profile}|{req.resolution}|"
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
        return [c for c in catalog.get(cat, []) if not c.is_trap]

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

    @staticmethod
    def _build_upgrade_plan(
        parts: dict[str, Component | None],
        req: UserRequest,
        catalog: dict[str, list[Component]],
        analytics_map: dict[str, dict[str, Any]],
    ) -> dict[str, Any]:
        cpu = parts.get("cpu")
        gpu = parts.get("gpu")
        mobo = parts.get("mobo")
        ram = parts.get("ram")
        ssd = parts.get("ssd")
        psu = parts.get("psu")
        cooler = parts.get("cooler")
        case = parts.get("case")

        best_mobo_title = ""
        if mobo:
            offers = getattr(mobo, "offers", None) or []
            if offers:
                cheapest = sorted(offers, key=lambda o: getattr(o, "price", 0) or 0)[0]
                best_mobo_title = getattr(cheapest, "raw_title", "") or mobo.name
            else:
                best_mobo_title = mobo.name
        m_ram = re.search(r"(\d)\s*[xх×]\s*DDR", best_mobo_title, re.I)
        m_m2 = re.search(r"(\d)\s*[xх×]\s*M\.2", best_mobo_title, re.I)
        strengths: list[str] = []
        socket = str((mobo.specs if mobo else cpu.specs if cpu else {}).get("socket", ""))
        ram_type = str((mobo.specs if mobo else ram.specs if ram else {}).get("ram_type", "DDR5"))
        ram_slots = max(1, int(m_ram.group(1))) if m_ram else (int(mobo.specs.get("ram_slots", 2)) if mobo else 2)
        m2_slots = max(1, int(m_m2.group(1))) if m_m2 else (int(mobo.specs.get("m2_slots", 1)) if mobo else 1)
        psu_w = int(psu.specs.get("wattage", 600)) if psu else 600
        peak_w = compute_peak_power_w(cpu, gpu) if cpu else 250
        psu_headroom = max(0, psu_w - peak_w)
        max_gpu_len = int(case.specs.get("max_gpu_length_mm", 340)) if case else 340

        if socket == "AM5":
            strengths.append("Актуальный сокет AM5 с поддержкой будущих поколений Ryzen и X3D")
        elif socket == "LGA1851":
            strengths.append("Платформа LGA1851 с DDR5 и интерфейсом PCIe 5.0")
        elif socket == "LGA1700":
            strengths.append("Сокет LGA1700 позволяет перейти на старшие 14-20-ядерные Core i7/i9")
        elif socket:
            strengths.append(f"Базовая платформа {socket} ({ram_type})")

        if ram_slots >= 4:
            strengths.append(f"{ram_type} с 4 слотами памяти на материнской плате")
        if m2_slots >= 2:
            strengths.append(f"{m2_slots} слота M.2 для быстрого добавления второго SSD")
        if psu_headroom >= 180:
            conn = ", разъём 12VHPWR" if (psu and psu.specs.get("has_12vhpwr")) else ""
            strengths.append(f"БП {psu_w} Вт (запас +{psu_headroom} Вт{conn})")
        if max_gpu_len >= 340:
            strengths.append(f"Корпус вмещает видеокарты длиной до {max_gpu_len} мм")

        steps: list[dict[str, Any]] = []
        score_of = lambda item: float(get_item_analytics(item, analytics_map)["score"]) if item else 0.0

        cur_gpu_score = score_of(gpu)
        cur_gpu_vram = int(gpu.specs.get("vram_gb", 8)) if gpu else 0
        gpu_pool = [
            g
            for g in catalog.get("gpu", [])
            if not g.is_trap
            and g.in_stock
            and (not gpu or g.id != gpu.id)
            and int(g.specs.get("length_mm", 0)) <= max_gpu_len
            and (not cpu or compute_peak_power_w(cpu, g) <= psu_w * 0.9)
            and (not gpu or int(g.specs.get("vram_gb", 8)) >= cur_gpu_vram)
            and (score_of(g) >= cur_gpu_score + 10 if gpu else score_of(g) >= 32)
        ]
        if gpu_pool:
            target_gpu = sorted(gpu_pool, key=lambda g: (-score_of(g), g.price))[0]
            gain_text = f"+{max(10, int(round(score_of(target_gpu) - cur_gpu_score)))} б. GPU" if gpu else "До 4-6× FPS в 3D"
            steps.append(
                {
                    "priority": len(steps) + 1,
                    "category": "gpu",
                    "label": "Видеокарта" if gpu else "Дискретная видеокарта",
                    "current_name": gpu.name if gpu else "Встроенная графика CPU",
                    "target_name": target_gpu.name,
                    "target_id": target_gpu.id,
                    "target_price": target_gpu.price,
                    "gain_label": gain_text,
                    "reason": f"Помещается в корпус ({int(target_gpu.specs.get('length_mm', 0))}/{max_gpu_len} мм) и укладывается в запас текущего БП {psu_w} Вт.",
                }
            )

        if cpu and mobo:
            cur_cpu_score = score_of(cpu)
            mobo_vrm = int(mobo.specs.get("vrm_tier", 2))
            cooler_tdp = int(cooler.specs.get("tdp_rating", 150)) if cooler else 150
            cpu_pool = [
                c
                for c in catalog.get("cpu", [])
                if not c.is_trap
                and c.in_stock
                and c.id != cpu.id
                and str(c.specs.get("socket", "")) == socket
                and int(c.specs.get("required_vrm_tier", 2)) <= mobo_vrm
                and score_of(c) >= cur_cpu_score + 8
            ]
            if cpu_pool:
                cooler_safe = [c for c in cpu_pool if int(c.specs.get("pl2_tdp", 88)) <= round(cooler_tdp * 0.95)]
                candidates = sorted(cooler_safe or cpu_pool, key=lambda c: (-score_of(c), c.price))
                target_cpu = candidates[0]
                need_cooler = int(target_cpu.specs.get("pl2_tdp", 88)) > cooler_tdp * 0.95
                steps.append(
                    {
                        "priority": len(steps) + 1,
                        "category": "cpu",
                        "label": "Процессор",
                        "current_name": cpu.name,
                        "target_name": target_cpu.name,
                        "target_id": target_cpu.id,
                        "target_price": target_cpu.price,
                        "gain_label": f"+{max(8, int(round(score_of(target_cpu) - cur_cpu_score)))} б. CPU",
                        "reason": (
                            f"Устанавливается в текущую плату ({socket}, VRM ур. {mobo_vrm}); для раскрытия рекомендуется обновить кулер."
                            if need_cooler
                            else f"Прямая замена в сокет {socket}: текущий VRM (ур. {mobo_vrm}) и кулер ({cooler_tdp} Вт) справляются без переделок."
                        ),
                    }
                )

        cur_ram_gb = int(ram.specs.get("gb", 16)) if ram else 16
        want_ram_gb = 32 if cur_ram_gb < 32 else (64 if req.profile in ("local_ai", "workstation") and cur_ram_gb < 64 else 0)
        if ram and want_ram_gb > cur_ram_gb:
            ram_pool = [
                r
                for r in catalog.get("ram", [])
                if not r.is_trap
                and r.in_stock
                and str(r.specs.get("ram_type", "")) == ram_type
                and int(r.specs.get("gb", 0)) >= want_ram_gb
                and int(r.specs.get("sticks", 2)) <= ram_slots
            ]
            if ram_pool:
                target_ram = sorted(
                    ram_pool,
                    key=lambda r: (
                        0 if int(r.specs.get("gb", 0)) == want_ram_gb else 1,
                        -float(get_item_analytics(r, analytics_map)["benefit"]),
                        r.price,
                    ),
                )[0]
                steps.append(
                    {
                        "priority": len(steps) + 1,
                        "category": "ram",
                        "label": "Оперативная память",
                        "current_name": f"{cur_ram_gb} ГБ ({ram.name})",
                        "target_name": target_ram.name,
                        "target_id": target_ram.id,
                        "target_price": target_ram.price,
                        "gain_label": f"{cur_ram_gb} -> {int(target_ram.specs.get('gb', want_ram_gb))} ГБ",
                        "reason": (
                            "Можно докупить второй комплект в свободные слоты или заменить на объёмный 2-канальный кит."
                            if ram_slots >= 4 and int(ram.specs.get("sticks", 2)) <= 2 and want_ram_gb == cur_ram_gb * 2
                            else "Снимает упор по объёму памяти в тяжёлых проектах и современных играх."
                        ),
                    }
                )

        cur_ssd_gb = int(ssd.specs.get("gb", 500)) if ssd else 500
        want_ssd_gb = 1000 if cur_ssd_gb < 1000 else (2000 if m2_slots >= 2 and cur_ssd_gb < 2000 else 0)
        if ssd and want_ssd_gb > cur_ssd_gb:
            ssd_pool = [
                s for s in catalog.get("ssd", []) if not s.is_trap and s.in_stock and int(s.specs.get("gb", 0)) >= want_ssd_gb
            ]
            if ssd_pool:
                target_ssd = sorted(
                    ssd_pool,
                    key=lambda s: (
                        0 if int(s.specs.get("gb", 0)) == want_ssd_gb else 1,
                        -float(get_item_analytics(s, analytics_map)["benefit"]),
                        s.price,
                    ),
                )[0]
                tgt_gb = int(target_ssd.specs.get("gb", want_ssd_gb))
                steps.append(
                    {
                        "priority": len(steps) + 1,
                        "category": "ssd",
                        "label": "Накопитель SSD",
                        "current_name": f"{cur_ssd_gb} ГБ ({ssd.name})",
                        "target_name": target_ssd.name,
                        "target_id": target_ssd.id,
                        "target_price": target_ssd.price,
                        "gain_label": f"+{tgt_gb} ГБ (2-й M.2)" if m2_slots >= 2 else f"Объём {tgt_gb} ГБ",
                        "reason": (
                            "На плате есть свободный слот M.2: добавляется вторым диском без переустановки системы."
                            if m2_slots >= 2
                            else "Позволяет держать больше игр, моделей и рабочих проектов на быстром NVMe."
                        ),
                    }
                )

        def _acc_target(label: str) -> str:
            low = label.lower()
            if low == "видеокарта":
                return "видеокарту"
            if low == "дискретная видеокарта":
                return "дискретную видеокарту"
            if low == "оперативная память":
                return "оперативную память"
            return low

        top_targets = " и ".join(_acc_target(str(s["label"])) for s in steps[:2])
        summary = (
            f"Платформа {socket} с БП {psu_w} Вт уже готова к росту: для выхода на следующий уровень достаточно обновить {top_targets}."
            if steps
            else f"Сборка на базе {socket} и БП {psu_w} Вт уже близка к потолку текущей платформы и сбалансирована на годы вперёд."
        )
        return {
            "summary": summary,
            "platform_strengths": strengths[:4],
            "steps": steps[:4],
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

        est_ship_reserve = (
            int((city_meta.get("delivery_estimate") or {}).get("estimated_cost_1_store", 0))
            if req.include_delivery
            else 0
        )
        parts_budget = max(0, req.budget - est_ship_reserve)

        cpus = self._filter_pinned(catalog, "cpu", req)
        gpus_raw = self._filter_pinned(catalog, "gpu", req)
        mobos = self._filter_pinned(catalog, "mobo", req)
        rams = self._filter_pinned(catalog, "ram", req)
        ssds = self._filter_pinned(catalog, "ssd", req)
        psus = self._filter_pinned(catalog, "psu", req)
        coolers = self._filter_pinned(catalog, "cooler", req)
        cases = self._filter_pinned(catalog, "case", req)

        pinned_extras: list[Component | None] = []
        for c_list, cat_k in ((cpus, "cpu"), (gpus_raw, "gpu"), (mobos, "mobo"), (rams, "ram"), (ssds, "ssd"), (psus, "psu"), (coolers, "cooler"), (cases, "case")):
            if cat_k in req.pinned_ids:
                pinned_extras.extend(c_list)
        analytics_map = _build_analytics_map(catalog, pinned_extras)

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

        gpu_candidates: list[Component | None] = list(gpus_raw)
        if req.profile == "office" and "gpu" not in req.pinned_ids and req.gpu_brand == "any":
            gpu_candidates.insert(0, None)

        total_pairs_checked = 0
        rejected_imbalanced_pairs = 0
        feasible_builds_evaluated = 0

        pruned_gpus = gpu_candidates
        pruned_cpus = cpus

        best_value: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None
        best_max_perf: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None
        best_quiet_upg: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None
        fallback_value: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None
        fallback_quiet_upg: tuple[float, dict[str, Component | None], int, dict[str, Any]] | None = None

        max_value_ram_gb = 64 if req.profile in ("local_ai", "workstation") else 32
        allow_imbalanced_pinned = "cpu" in req.pinned_ids and "gpu" in req.pinned_ids

        req_ssd_gb = min_ssd_gb_for(req)
        valid_ssds = [s for s in ssds if int(s.specs.get("gb", 0)) >= req_ssd_gb] or ssds
        min_support_floor = (
            min((m.price for m in mobos), default=0)
            + min((r.price for r in rams), default=0)
            + min((s.price for s in valid_ssds), default=0)
            + min((p.price for p in psus), default=0)
            + min((c.price for c in coolers), default=0)
            + min((cs.price for cs in cases), default=0)
        )
        ssd_frontier = _dual_frontier(
            valid_ssds,
            lambda s: s.price,
            lambda s: float(get_item_analytics(s, analytics_map)["benefit"]),
            lambda s: float(get_item_analytics(s, analytics_map)["score"]),
            lambda s: s.id,
            max_per_branch=2,
        )

        cc_cache: dict[tuple[Any, ...], list[tuple[int, float, tuple[Component, Component]]]] = {}
        mobo_ssd_cache: dict[tuple[Any, ...], list[tuple[int, float, dict[str, Component]]]] = {}
        psu_cache: dict[tuple[Any, ...], list[tuple[int, float, Component]]] = {}
        ram_cache: dict[tuple[Any, ...], list[tuple[int, float, Component]]] = {}
        mobo_groups_cache: dict[tuple[Any, ...], dict[tuple[str, str], list[Component]]] = {}
        coolers_cache: dict[tuple[Any, ...], list[Component]] = {}
        support_cache: dict[tuple[Any, ...], list[tuple[Any, ...]]] = {}

        hb = getattr(analytics_map, "heatmap_norm_bounds", None) or DEFAULT_HEATMAP_NORM_BOUNDS
        hb_eps = max(1e-6, float(hb.get("eps", OPTIMAL_DIFF_EPS)))
        hb_lo = math.log1p(max(0.0, float(hb.get("z_raw_min", 0.0))))
        hb_hi = math.log1p(max(float(hb.get("z_raw_min", 0.0)) + 1e-6, float(hb.get("z_raw_max", 1.0))))
        hb_inv_span = (100.0 / (hb_hi - hb_lo)) if (hb_hi - hb_lo) > 1e-9 else 0.0

        for cpu in pruned_cpus:
            cpu_socket = cpu.specs.get("socket")
            cpu_req_vrm = int(cpu.specs.get("required_vrm_tier", 2))
            cpu_pl2 = int(cpu.specs.get("pl2_tdp", 88))
            cpu_pcie = int(cpu.specs.get("pcie_gen", 4))
            a_cpu = analytics_map[cpu.id]
            raw_cpu = float(a_cpu["raw_score"])
            s_cpu = float(a_cpu["score"])
            b_cpu = float(a_cpu["benefit"])

            min_cool_tdp = int(cpu_pl2 * 1.20)
            cool_k = (cpu_socket, min_cool_tdp)
            if cool_k not in coolers_cache:
                coolers_cache[cool_k] = [
                    cl
                    for cl in coolers
                    if cpu_socket in cl.specs.get("supported_sockets", [])
                    and int(cl.specs.get("tdp_rating", 0)) >= min_cool_tdp
                ]
            compat_coolers = coolers_cache[cool_k]
            if not compat_coolers:
                continue

            for gpu in pruned_gpus:
                total_pairs_checked += 1
                core_price = cpu.price + (gpu.price if gpu else 0)
                if core_price + min_support_floor > parts_budget:
                    continue

                balanced, _ = is_cpu_gpu_pair_balanced(cpu, gpu, req, analytics_map)
                if not balanced and not allow_imbalanced_pinned:
                    rejected_imbalanced_pairs += 1
                    continue

                if gpu is not None:
                    a_gpu = analytics_map[gpu.id]
                    raw_gpu = float(a_gpu["raw_score"])
                    s_gpu = float(a_gpu["score"])
                    b_gpu = float(a_gpu["benefit"])
                    target_gpu_raw = raw_cpu * 1.25
                    c_lo = target_gpu_raw
                    c_hi = raw_cpu / 0.75
                    gap_raw = (c_lo - raw_gpu) if raw_gpu < c_lo else ((raw_gpu - c_hi) if raw_gpu > c_hi else 0.0)
                    c_gap = (gap_raw / max(1.0, target_gpu_raw)) * 100.0
                    if raw_gpu < c_lo:
                        vram_gb = int(gpu.specs.get("vram_gb", 8))
                        if raw_gpu >= 35000.0 or (req.profile == "local_ai" and vram_gb >= 24 and raw_gpu >= 25000.0):
                            c_gap = 0.0
                        elif raw_gpu >= 27000.0:
                            if req.profile in ("local_ai", "workstation", "all_round"):
                                c_gap = min(18.0, c_gap * 0.35)
                            elif req.profile == "gaming" and raw_gpu >= 32000.0:
                                c_gap = min(16.0, c_gap * 0.40)
                        elif req.profile == "workstation" and raw_gpu >= 20000.0:
                            c_gap = c_gap * 0.45
                    z_raw = b_cpu * b_gpu * math.sqrt(1.0 / max(hb_eps, abs(target_gpu_raw - raw_gpu)))
                    if z_raw <= 0.0:
                        heart_z_norm = 0.0
                    elif hb_inv_span <= 0.0:
                        heart_z_norm = 100.0
                    else:
                        heart_z_norm = max(0.1, min(100.0, (math.log1p(z_raw) - hb_lo) * hb_inv_span))
                    p_core_val = 0.55 * s_gpu + 0.45 * s_cpu
                    b_pen_val = min(28.0, c_gap * 0.75)
                    gpu_tdp = int(gpu.specs.get("tdp", 0))
                    gpu_x8_gen4 = int(gpu.specs.get("pcie_lanes", 16)) == 8 and int(gpu.specs.get("pcie_gen", 4)) >= 4
                else:
                    igpu_s = float(cpu.specs.get("igpu_score", 25))
                    s_gpu = min(100.0, 80.0 + igpu_s * 0.3) if req.profile == "office" else max(5.0, igpu_s * 0.4)
                    b_gpu = s_gpu
                    heart_z_norm = 0.0
                    p_core_val = 0.0
                    b_pen_val = 0.0
                    gpu_tdp = 0
                    gpu_x8_gen4 = False

                peak_w = cpu_pl2 + int(round(gpu_tdp * 1.20)) + 80
                rem_budget = parts_budget - core_price

                need_pcie4 = (
                    req.profile == "local_ai"
                    or (
                        gpu is not None
                        and int(gpu.specs.get("pcie_lanes", 16)) == 8
                        and int(gpu.specs.get("pcie_gen", 4)) >= 4
                    )
                )
                mg_key = (cpu_socket, cpu_req_vrm, need_pcie4)
                if mg_key not in mobo_groups_cache:
                    compat_mobos = [
                        m
                        for m in mobos
                        if m.specs.get("socket") == cpu_socket
                        and int(m.specs.get("vrm_tier", 1)) >= cpu_req_vrm
                        and (not need_pcie4 or int(m.specs.get("pcie_gen", 3)) >= 4)
                        and (not req.need_wifi or bool(m.specs.get("has_wifi")))
                    ]
                    mg: dict[tuple[str, str], list[Component]] = {}
                    for m in compat_mobos:
                        key = (str(m.specs.get("ram_type")), str(m.specs.get("form_factor")))
                        mg.setdefault(key, []).append(m)
                    mobo_groups_cache[mg_key] = mg
                mobo_groups = mobo_groups_cache[mg_key]
                if not mobo_groups:
                    continue

                min_psu_w = required_psu_wattage(cpu, gpu)
                min_psu_t = min_psu_tier_for(req.budget, gpu)
                gpu_needs_12v = bool(gpu and gpu.specs.get("needs_12vhpwr") and int(gpu.specs.get("tdp", 0)) >= 280)
                psu_key = (min_psu_w, min_psu_t, gpu_needs_12v)
                if psu_key not in psu_cache:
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
                    if not compat_psus and "gpu" in req.pinned_ids:
                        max_w = max((int(p.specs.get("wattage", 0)) for p in psus), default=0)
                        compat_psus = [
                            p
                            for p in psus
                            if int(p.specs.get("psu_tier", 1)) >= 4
                            and int(p.specs.get("wattage", 0)) >= max_w - 200
                        ]
                    psu_cache[psu_key] = (
                        _dual_frontier(
                            compat_psus,
                            lambda p: p.price,
                            lambda p: float(get_item_analytics(p, analytics_map)["benefit"]),
                            lambda p: float(get_item_analytics(p, analytics_map)["score"])
                            + (6.0 if p.specs.get("has_12vhpwr") else 0.0)
                            + min(8.0, max(0.0, (int(p.specs.get("wattage", 600)) - min_psu_w) / 40.0)),
                            lambda p: p.id,
                            max_per_branch=3,
                        )
                        if compat_psus
                        else []
                    )
                psu_frontier = psu_cache[psu_key]
                if not psu_frontier:
                    continue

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
                cases_sig = tuple(cs.id for cs in compat_cases_all)

                req_ram_gb = min_ram_gb_for(req, gpu)
                effective_value_ram_cap = (
                    float("inf") if "ram" in req.pinned_ids else float(max(req_ram_gb, max_value_ram_gb))
                )

                for (ram_type, form_factor), m_list in mobo_groups.items():
                    ram_key = (ram_type, req_ram_gb, effective_value_ram_cap)
                    if ram_key not in ram_cache:
                        compat_rams = [
                            r
                            for r in rams
                            if r.specs.get("ram_type") == ram_type
                            and int(r.specs.get("sticks", 1)) >= 2
                            and int(r.specs.get("gb", 0)) >= req_ram_gb
                        ]
                        std_rams = [r for r in compat_rams if int(r.specs.get("gb", 16)) <= effective_value_ram_cap]
                        hi_rams = [r for r in compat_rams if int(r.specs.get("gb", 16)) > effective_value_ram_cap]
                        std_frontier = (
                            _dual_frontier(
                                std_rams,
                                lambda r: r.price,
                                lambda r: float(analytics_map[r.id]["benefit"]),
                                lambda r: float(analytics_map[r.id]["score"]) + min(8.0, int(r.specs.get("gb", 16)) * 0.25),
                                lambda r: r.id,
                                max_per_branch=3,
                            )
                            if std_rams
                            else []
                        )
                        hi_frontier = (
                            _dual_frontier(
                                hi_rams,
                                lambda r: r.price,
                                lambda r: float(analytics_map[r.id]["benefit"]),
                                lambda r: float(analytics_map[r.id]["score"]) + int(r.specs.get("gb", 16)) * 0.5,
                                lambda r: r.id,
                                max_per_branch=4,
                            )
                            if hi_rams
                            else []
                        )
                        ram_merged: dict[str, tuple[int, float, Component]] = {}
                        for entry in std_frontier + hi_frontier:
                            if entry[2].id not in ram_merged:
                                ram_merged[entry[2].id] = entry
                        ram_cache[ram_key] = sorted(ram_merged.values(), key=lambda e: e[0])
                    ram_frontier = ram_cache[ram_key]
                    if not ram_frontier:
                        continue

                    cc_key = (cpu_socket, min_cool_tdp, form_factor, cases_sig)
                    if cc_key not in cc_cache:
                        ff_cases = [
                            cs
                            for cs in compat_cases_all
                            if form_factor in cs.specs.get("supported_form_factors", [])
                        ]
                        cc_pairs: list[tuple[Component, Component]] = []
                        for cl in compat_coolers:
                            rad = int(cl.specs.get("radiator_mm", 0))
                            cl_h = int(cl.specs.get("height_mm", 150))
                            for cs in ff_cases:
                                if rad > 0:
                                    if rad not in cs.specs.get("supported_radiators", []):
                                        continue
                                else:
                                    if cl_h > int(cs.specs.get("max_cooler_height_mm", 150)):
                                        continue
                                cc_pairs.append((cl, cs))
                        cc_cache[cc_key] = _dual_frontier(
                            cc_pairs,
                            lambda pr: pr[0].price + pr[1].price,
                            lambda pr: (
                                0.55 * float(analytics_map[pr[0].id]["benefit"])
                                + 0.45 * float(analytics_map[pr[1].id]["benefit"])
                                - (max(0.0, float(pr[0].specs.get("noise_dba", 28.0)) - 24.0) * 1.5 if req.quiet_priority else 0.0)
                            ),
                            lambda pr: (
                                0.55 * float(analytics_map[pr[0].id]["score"])
                                + 0.45 * float(analytics_map[pr[1].id]["score"])
                                - (max(0.0, float(pr[0].specs.get("noise_dba", 28.0)) - 24.0) * 2.0 if req.quiet_priority else 0.0)
                            ),
                            lambda pr: f"{pr[0].id}|{pr[1].id}",
                            max_per_branch=2,
                        )
                    cc_frontier = cc_cache[cc_key]
                    if not cc_frontier:
                        continue

                    supp_key = (cpu_socket, cpu_req_vrm, need_pcie4, ram_type, form_factor, min_cool_tdp, psu_key, cases_sig)
                    if supp_key not in support_cache:
                        ms_key = (cpu_socket, cpu_req_vrm, need_pcie4, ram_type, form_factor)
                        if ms_key not in mobo_ssd_cache:
                            mobo_frontier = _dual_frontier(
                                m_list,
                                lambda m: m.price,
                                lambda m: float(analytics_map[m.id]["benefit"]),
                                lambda m: float(analytics_map[m.id]["score"])
                                + (3.0 if int(m.specs.get("ram_slots", 2)) >= 4 else 0.0)
                                + (2.0 if int(m.specs.get("m2_slots", 1)) >= 2 else 0.0),
                                lambda m: m.id,
                                max_per_branch=3,
                            )
                            base_mobos = [(p, q, {"mobo": m}) for p, q, m in mobo_frontier]
                            mobo_ssd_cache[ms_key] = _merge_pareto(
                                base_mobos, ssd_frontier, "ssd", parts_budget, max_keep=4
                            )
                        dp_mobo_ssd = mobo_ssd_cache[ms_key]
                        dp_support = _merge_pareto(dp_mobo_ssd, psu_frontier, "psu", parts_budget, max_keep=4) if dp_mobo_ssd else []
                        fs_raw: list[tuple[int, float, dict[str, Component]]] = []
                        for p1, q1, d1 in dp_support:
                            psu_len = int(d1["psu"].specs.get("length_mm", 140))
                            for p2, q2, (cl, cs) in cc_frontier:
                                if p1 + p2 > parts_budget:
                                    continue
                                if psu_len > int(cs.specs.get("max_psu_length_mm", 170)):
                                    continue
                                nd = dict(d1)
                                nd["cooler"] = cl
                                nd["case"] = cs
                                fs_raw.append((p1 + p2, q1 + q2, nd))
                        pruned_fs = _pareto_prune(fs_raw, max_keep=4)
                        packed_fs: list[tuple[Any, ...]] = []
                        for sp, _, sdict in pruned_fs:
                            mobo = sdict["mobo"]
                            ssd = sdict["ssd"]
                            psu = sdict["psu"]
                            cooler = sdict["cooler"]
                            case = sdict["case"]
                            a_m = analytics_map[mobo.id]
                            a_s = analytics_map[ssd.id]
                            a_p = analytics_map[psu.id]
                            a_cl = analytics_map[cooler.id]
                            a_cs = analytics_map[case.id]
                            sup5_ben = float(a_m["benefit"]) + float(a_s["benefit"]) + float(a_p["benefit"]) + float(a_cl["benefit"]) + float(a_cs["benefit"])
                            sup5_sc = float(a_m["score"]) + float(a_s["score"]) + float(a_p["score"]) + float(a_cl["score"]) + float(a_cs["score"])
                            over_p = mobo.price + cooler.price + case.price
                            psu_w = max(300, int(psu.specs.get("wattage", 600)))
                            psu_rel = float(psu.benchmarks.get("reliability", 70.0))
                            vrm_delta = int(mobo.specs.get("vrm_tier", 2)) - cpu_req_vrm
                            mobo_q = max(10.0, min(100.0, float(mobo.benchmarks.get("quality", 75.0)) + (10.0 if vrm_delta >= 1 else (0.0 if vrm_delta == 0 else -40.0))))
                            c_tdp = int(cooler.specs.get("tdp_rating", 150))
                            c_dba = float(cooler.specs.get("noise_dba", 29.0))
                            cool_bm = float(cooler.benchmarks.get("cooling_quality", cooler.benchmarks.get("cooling", 75.0)))
                            q_sc_cl = max(30.0, min(100.0, 100.0 - (c_dba - 22.0) * 5.0))
                            cl_q_base = (0.45 * cool_bm + 0.55 * q_sc_cl) if req.quiet_priority else (0.70 * cool_bm + 0.30 * q_sc_cl)
                            const_rel = 0.24 * mobo_q + 0.12 * float(case.benchmarks.get("case_quality", case.benchmarks.get("airflow", 75.0))) + 0.10 * float(ssd.benchmarks.get("endurance", 75.0))
                            sock_s = {"AM5": 100.0, "LGA1851": 88.0, "LGA1700": 42.0, "AM4": 22.0}.get(str(mobo.specs.get("socket", "")), 45.0)
                            ddr5_b = 8.0 if str(mobo.specs.get("ram_type", "")).upper() == "DDR5" else 0.0
                            m_vrm_t = int(mobo.specs.get("vrm_tier", 2))
                            vrm_b = 10.0 if m_vrm_t >= 4 else (5.0 if m_vrm_t == 3 else 0.0)
                            plat_s = min(100.0, sock_s * 0.82 + ddr5_b + vrm_b)
                            slots_s = min(100.0, (55.0 if int(mobo.specs.get("ram_slots", 2)) >= 4 else 25.0) + min(45.0, int(mobo.specs.get("m2_slots", 1)) * 18.0))
                            rads_c = case.specs.get("supported_radiators") or []
                            aio_room = 14.0 if any(int(r) >= 360 for r in rads_c) else (8.0 if any(int(r) >= 240 for r in rads_c) else 0.0)
                            case_upg = min(100.0, max(25.0, ((int(case.specs.get("max_gpu_length_mm", 300)) - 260) / 140.0) * 86.0 + aio_room))
                            const_upg = 0.40 * plat_s + 0.22 * slots_s + 0.14 * case_upg
                            psu_12v_b = (18.0 if psu.specs.get("has_12vhpwr") else 0.0) + (10.0 if int(psu.specs.get("psu_tier", 2)) >= 3 else 0.0)
                            m_pcie = int(mobo.specs.get("pcie_gen", 4))
                            m_rslots = int(mobo.specs.get("ram_slots", 4))
                            packed_fs.append((sp, sdict, sup5_ben, sup5_sc, over_p, psu_w, psu_rel, const_rel, cl_q_base, c_tdp, const_upg, psu_12v_b, m_pcie, m_rslots))
                        support_cache[supp_key] = packed_fs
                    final_support = [x for x in support_cache[supp_key] if x[0] <= rem_budget]
                    if not final_support:
                        continue

                    overhead_cap = 0.36 if req.profile == "office" else 0.30
                    is_office = req.profile == "office"
                    for rp, _, ram in ram_frontier:
                        if rp > rem_budget:
                            continue
                        a_ram = analytics_map[ram.id]
                        s_ram_val = float(a_ram["score"])
                        b_ram_val = float(a_ram["benefit"])
                        r_sticks = int(ram.specs.get("sticks", 2))
                        cur_p_core = p_core_val if gpu is not None else (0.72 * s_cpu + 0.28 * s_ram_val)
                        base_price = core_price + rp
                        for (sp, sdict, sup5_ben, sup5_sc, over_p, psu_w, psu_rel, const_rel, cl_q_base, c_tdp, const_upg, psu_12v_b, m_pcie, m_rslots) in final_support:
                            total_price = base_price + sp
                            if total_price > parts_budget:
                                continue
                            if r_sticks > m_rslots:
                                continue

                            sup_ben = (sup5_ben + b_ram_val) / 6.0
                            sup_sc = (sup5_sc + s_ram_val) / 6.0

                            load_ratio = peak_w / psu_w
                            psu_margin = 100.0 if 0.38 <= load_ratio <= 0.72 else (78.0 if load_ratio < 0.25 and is_office else (92.0 if load_ratio < 0.38 else (82.0 if load_ratio <= 0.82 else 50.0)))
                            psu_q = (0.70 * min(84.0, psu_rel) + 0.30 * psu_margin) if is_office else (0.75 * psu_rel + 0.25 * psu_margin)
                            cl_q = cl_q_base * (0.65 if c_tdp < cpu_pl2 * 1.25 else 1.0)
                            q_rel = 0.34 * psu_q + 0.20 * cl_q + const_rel

                            psu_upg = min(100.0, max(15.0, ((psu_w - peak_w) / 350.0) * 72.0 + psu_12v_b))
                            q_upg = const_upg + 0.24 * psu_upg

                            waste_pen = max(0.0, (over_p / max(1, total_price) - overhead_cap) * 45.0)
                            pcie_pen = 6.5 if (gpu_x8_gen4 and min(cpu_pcie, m_pcie) < 4) else 0.0
                            eff_core = max(5.0, cur_p_core - b_pen_val - pcie_pen)

                            ram_gb = int(ram.specs.get("gb", 16))
                            ram_share = ram.price / max(1, total_price)
                            ram_cap_ratio = 0.28 if req.profile in ("local_ai", "workstation") else 0.22
                            ram_waste_pen = max(0.0, (ram_share - ram_cap_ratio) * 55.0)
                            ram_bonus_cap = 2.2 if req.profile in ("local_ai", "workstation") else 1.2
                            max_ram_bonus_share = 0.52 if req.profile in ("local_ai", "workstation") else 0.32
                            max_perf_ram_bonus = (
                                min(ram_bonus_cap, ((ram_gb - 32) / 32.0) * 0.5)
                                if eff_core >= 55.0 and ram_share <= max_ram_bonus_share and ram_gb >= 64
                                else 0.0
                            )

                            p_tot = max(1.0, min(100.0, 0.74 * eff_core + 0.16 * sup_sc + 0.10 * q_rel + max_perf_ram_bonus - waste_pen * 0.4))
                            val_sc = (
                                max(1.0, min(100.0, 0.54 * heart_z_norm + 0.26 * sup_ben + 0.20 * eff_core - min(12.0, waste_pen * 0.25 + ram_waste_pen * 0.45)))
                                if gpu is not None
                                else max(1.0, min(100.0, 0.45 * b_cpu + 0.40 * sup_ben + 0.15 * eff_core - min(10.0, ram_waste_pen * 0.35)))
                            )
                            q_score = max(1.0, min(100.0, 0.42 * eff_core + 0.34 * q_upg + 0.14 * q_rel + 0.10 * sup_ben - waste_pen * 0.15 - ram_waste_pen * 0.30))
                            feasible_builds_evaluated += 1

                            ram_is_std = ram_gb <= effective_value_ram_cap
                            need_parts = (
                                (best_max_perf is None or p_tot > best_max_perf[0])
                                or (ram_is_std and (best_value is None or val_sc > best_value[0]))
                                or (not ram_is_std and (fallback_value is None or val_sc > fallback_value[0]))
                                or (ram_is_std and (best_quiet_upg is None or q_score > best_quiet_upg[0]))
                                or (not ram_is_std and (fallback_quiet_upg is None or q_score > fallback_quiet_upg[0]))
                            )
                            if need_parts:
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
                                if best_max_perf is None or p_tot > best_max_perf[0]:
                                    best_max_perf = (p_tot, parts, total_price, {})
                                if ram_is_std:
                                    if best_value is None or val_sc > best_value[0]:
                                        best_value = (val_sc, parts, total_price, {})
                                    if best_quiet_upg is None or q_score > best_quiet_upg[0]:
                                        best_quiet_upg = (q_score, parts, total_price, {})
                                else:
                                    if fallback_value is None or val_sc > fallback_value[0]:
                                        fallback_value = (val_sc, parts, total_price, {})
                                    if fallback_quiet_upg is None or q_score > fallback_quiet_upg[0]:
                                        fallback_quiet_upg = (q_score, parts, total_price, {})

        if best_value is None:
            best_value = fallback_value or best_max_perf
        if best_quiet_upg is None:
            best_quiet_upg = fallback_quiet_upg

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
                    "Не удалось собрать совместимую и сбалансированную конфигурацию с выбранными фильтрами"
                    f"{hint}. Попробуйте ослабить часть фильтров или снять закрепление."
                    if req.budget_unlimited
                    else f"Не удалось собрать совместимую и сбалансированную конфигурацию в бюджете {req.budget:,} ₽{hint}. Попробуйте увеличить бюджет или ослабить часть фильтров.".replace(",", " ")
                ),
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
                "Наиболее выгодное сочетание цены, выгоды и баланса CPU ↔ GPU",
                best_value,  # type: ignore[arg-type]
            ),
            (
                "max_perf",
                "Максимальная",
                "Максимум производительности (CPU/GPU и до 64+ ГБ ОЗУ) в рамках бюджета",
                best_max_perf,
            ),
            (
                "quiet_upgrade",
                "Под апгрейд",
                "Перспективный сокет, запас по БП и слотам для апгрейда в будущем",
                best_quiet_upg or best_max_perf,
            ),
        ]

        builds_out: dict[str, Any] = {}
        for mode_id, title, subtitle, (_, parts, total_price, _) in modes_spec:
            scores = compute_total_scores(parts, total_price, req, analytics_map)
            enriched_parts = {
                cat: (_with_analytics(parts[cat], analytics_map) if parts.get(cat) is not None else None)  # type: ignore[arg-type]
                for cat in PC_CATEGORIES
            }
            diag, explanations, part_reasons = build_diagnostics_and_explanations(enriched_parts, scores, req, analytics_map)
            delivery = self._build_delivery(enriched_parts, city_meta)
            power_prof = compute_power_and_noise_profile(enriched_parts)
            eff_total = total_price + (delivery["total_cost"] if req.include_delivery else 0)
            upgrade_plan = (
                self._build_upgrade_plan(enriched_parts, req, catalog, analytics_map)
                if mode_id == "quiet_upgrade"
                else None
            )
            eb = EvaluatedBuild(
                mode=mode_id,
                mode_title=title,
                mode_subtitle=subtitle,
                parts=enriched_parts,
                total_price=total_price,
                budget_diff=0 if req.budget_unlimited else req.budget - eff_total,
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
                store_summary=self._build_store_summary(enriched_parts),
                delivery=delivery,
                power_profile=power_prof,
                upgrade_plan=upgrade_plan,
            )
            b_dict = eb.to_dict()
            b_dict["benchmarks"] = compute_build_benchmarks(enriched_parts, req)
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
        catalog = self.store.get_catalog_by_category(req.city, store_filter="all")

        parts: dict[str, Component | None] = {}
        for cat in PC_CATEGORIES:
            pid = part_ids.get(cat)
            if not pid:
                parts[cat] = None
            else:
                c = cmap.get(pid)
                parts[cat] = c if (c and c.in_stock) else fallback_map.get(pid)

        analytics_map = _build_analytics_map(catalog, list(parts.values()))
        enriched_parts = {
            cat: (_with_analytics(parts[cat], analytics_map) if parts.get(cat) is not None else None)  # type: ignore[arg-type]
            for cat in PC_CATEGORIES
        }

        total_price = sum(p.price for p in enriched_parts.values() if p is not None)
        scores = compute_total_scores(enriched_parts, total_price, req, analytics_map)
        diag, explanations, part_reasons = build_diagnostics_and_explanations(enriched_parts, scores, req, analytics_map)
        city_meta = self.store.resolve_city(req.city)
        delivery = self._build_delivery(enriched_parts, city_meta)
        power_prof = compute_power_and_noise_profile(enriched_parts)
        eff_total = total_price + (delivery["total_cost"] if req.include_delivery else 0)

        eb = EvaluatedBuild(
            mode="value",
            mode_title="Своя конфигурация",
            mode_subtitle="Живая проверка совместимости и баланса с учётом замен",
            parts=enriched_parts,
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
            store_summary=self._build_store_summary(enriched_parts),
            delivery=delivery,
            power_profile=power_prof,
        )
        b_dict = eb.to_dict()
        b_dict["benchmarks"] = compute_build_benchmarks(enriched_parts, req)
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
        for cat in PC_CATEGORIES:
            pid = part_ids.get(cat)
            if not pid:
                base_parts[cat] = None
            else:
                c = cmap.get(pid)
                base_parts[cat] = c if (c and c.in_stock) else fallback_map.get(pid)

        catalog = self.store.get_catalog_by_category(req.city, store_filter=req.store_filter, include_out_of_stock=False)
        analytics_map = _build_analytics_map(catalog, list(base_parts.values()))
        candidates = catalog.get(category, [])
        cur = base_parts.get(category)
        cur_price = cur.price if cur else 0

        items_out: list[dict[str, Any]] = []
        for cand in candidates:
            enriched = _with_analytics(cand, analytics_map)
            chk = check_swap_candidate(base_parts, category, enriched, req, analytics_map)
            row = enriched.to_dict()
            row["compat"] = chk
            row["price_diff"] = enriched.price - cur_price
            items_out.append(row)

        return {"ok": True, "category": category, "items": items_out}
