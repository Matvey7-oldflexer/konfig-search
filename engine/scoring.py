"""Task-aware & PassMark + Weighted Benefit scoring engine for PC components and full builds."""

from __future__ import annotations

import math
from typing import Any

from .methodology import compute_heatmap_cell_z, evaluate_cpu_gpu_balance, get_item_analytics
from .models import Component, UserRequest

PROFILE_CONFIG: dict[str, dict[str, Any]] = {
    "gaming_1080p": {"w_gpu": 0.55, "w_cpu": 0.35, "w_ram": 0.10, "ideal_ratio": 0.80, "min_ratio": 0.60, "max_ratio": 1.35, "max_tier_gap": 2, "max_gpu_share": 0.72, "min_cpu_share": 0.04, "bottleneck_k": 45.0, "reverse_k": 20.0},
    "gaming_1440p": {"w_gpu": 0.58, "w_cpu": 0.32, "w_ram": 0.10, "ideal_ratio": 0.80, "min_ratio": 0.60, "max_ratio": 1.35, "max_tier_gap": 2, "max_gpu_share": 0.74, "min_cpu_share": 0.04, "bottleneck_k": 45.0, "reverse_k": 20.0},
    "gaming_4k": {"w_gpu": 0.62, "w_cpu": 0.28, "w_ram": 0.10, "ideal_ratio": 0.80, "min_ratio": 0.58, "max_ratio": 1.35, "max_tier_gap": 2, "max_gpu_share": 0.78, "min_cpu_share": 0.04, "bottleneck_k": 40.0, "reverse_k": 18.0},
    "local_ai": {"w_gpu": 0.62, "w_cpu": 0.20, "w_ram": 0.18, "ideal_ratio": 0.80, "min_ratio": 0.55, "max_ratio": 1.75, "max_tier_gap": 2, "max_gpu_share": 0.80, "min_cpu_share": 0.04, "bottleneck_k": 36.0, "reverse_k": 6.0},
    "workstation": {"w_gpu": 0.45, "w_cpu": 0.42, "w_ram": 0.13, "ideal_ratio": 0.80, "min_ratio": 0.60, "max_ratio": 1.45, "max_tier_gap": 2, "max_gpu_share": 0.72, "min_cpu_share": 0.05, "bottleneck_k": 40.0, "reverse_k": 16.0},
    "office": {"w_gpu": 0.14, "w_cpu": 0.58, "w_ram": 0.28, "ideal_ratio": 0.80, "min_ratio": 0.45, "max_ratio": 2.50, "max_tier_gap": 3, "max_gpu_share": 0.55, "min_cpu_share": 0.10, "bottleneck_k": 10.0, "reverse_k": 0.0},
    "all_round": {"w_gpu": 0.52, "w_cpu": 0.36, "w_ram": 0.12, "ideal_ratio": 0.80, "min_ratio": 0.60, "max_ratio": 1.45, "max_tier_gap": 2, "max_gpu_share": 0.74, "min_cpu_share": 0.04, "bottleneck_k": 42.0, "reverse_k": 16.0},
}


def get_profile_key(req: UserRequest) -> str:
    if req.profile == "gaming":
        return f"gaming_{req.resolution}"
    return req.profile


def get_profile_cfg(req: UserRequest) -> dict[str, Any]:
    return dict(PROFILE_CONFIG[get_profile_key(req)])


def score_gpu(
    gpu: Component | None,
    req: UserRequest,
    cpu: Component | None = None,
    analytics_map: dict[str, dict[str, Any]] | None = None,
) -> float:
    """Computes normalized 0..100 GPU score (PassMark G3D Mark)."""
    if gpu is None:
        if cpu is not None and cpu.specs.get("has_igpu"):
            igpu = float(cpu.specs.get("igpu_score", 25))
            if req.profile == "office":
                return min(100.0, round(80.0 + igpu * 0.3, 1))
            return max(5.0, igpu * 0.4)
        return 1.0
    return float(get_item_analytics(gpu, analytics_map)["score"])


def score_cpu(
    cpu: Component,
    req: UserRequest,
    analytics_map: dict[str, dict[str, Any]] | None = None,
) -> float:
    """Computes normalized 0..100 CPU score (PassMark CPU Mark)."""
    return float(get_item_analytics(cpu, analytics_map)["score"])


def score_ram(
    ram: Component,
    req: UserRequest,
    gpu: Component | None = None,
    analytics_map: dict[str, dict[str, Any]] | None = None,
) -> float:
    """Computes normalized 0..100 RAM score (freq + per-module capacity + latency)."""
    return float(get_item_analytics(ram, analytics_map)["score"])


def score_ssd(
    ssd: Component,
    req: UserRequest,
    analytics_map: dict[str, dict[str, Any]] | None = None,
) -> float:
    """Computes normalized 0..100 SSD score (capacity + read speed + TBW + DRAM/PCIe)."""
    return float(get_item_analytics(ssd, analytics_map)["score"])


def compute_peak_power_w(cpu: Component, gpu: Component | None) -> int:
    cpu_pl2 = int(cpu.specs.get("pl2_tdp", cpu.specs.get("tdp", 65)))
    gpu_tdp = int(gpu.specs.get("tdp", 0)) if gpu else 0
    return cpu_pl2 + int(round(gpu_tdp * 1.20)) + 80


def required_psu_wattage(cpu: Component, gpu: Component | None) -> int:
    peak = compute_peak_power_w(cpu, gpu)
    return int(math.ceil((peak * 1.22) / 50.0) * 50)


def score_reliability(
    cpu: Component,
    gpu: Component | None,
    mobo: Component,
    ssd: Component,
    psu: Component,
    cooler: Component,
    case: Component,
    req: UserRequest,
) -> float:
    """Computes holistic 0..100 Reliability, Thermal & Acoustics score (Q_rel)."""
    psu_rel = float(psu.benchmarks.get("reliability", 70.0))
    peak_w = compute_peak_power_w(cpu, gpu)
    psu_w = max(300, int(psu.specs.get("wattage", 600)))
    load_ratio = peak_w / psu_w
    if 0.38 <= load_ratio <= 0.72:
        psu_margin = 100.0
    elif load_ratio < 0.25 and req.profile == "office":
        psu_margin = 78.0
    elif load_ratio < 0.38:
        psu_margin = 92.0
    elif load_ratio <= 0.82:
        psu_margin = 82.0
    else:
        psu_margin = 50.0
    if req.profile == "office":
        psu_score = 0.70 * min(84.0, psu_rel) + 0.30 * psu_margin
    else:
        psu_score = 0.75 * psu_rel + 0.25 * psu_margin

    req_vrm = int(cpu.specs.get("required_vrm_tier", 2))
    vrm_tier = int(mobo.specs.get("vrm_tier", 2))
    mobo_q = float(mobo.benchmarks.get("quality", 75.0))
    vrm_delta = vrm_tier - req_vrm
    vrm_bonus = 10.0 if vrm_delta >= 1 else (0.0 if vrm_delta == 0 else -40.0)
    mobo_score = max(10.0, min(100.0, mobo_q + vrm_bonus))

    cpu_pl2 = int(cpu.specs.get("pl2_tdp", 88))
    cooler_tdp = int(cooler.specs.get("tdp_rating", 150))
    noise_dba = float(cooler.specs.get("noise_dba", 29.0))
    tdp_ratio = cooler_tdp / max(50, cpu_pl2)
    cool_q = float(cooler.benchmarks.get("cooling_quality", cooler.benchmarks.get("cooling", 75.0)))
    quiet_score = max(30.0, min(100.0, 100.0 - (noise_dba - 22.0) * 5.0))
    cooler_score = 0.45 * cool_q + 0.55 * quiet_score if req.quiet_priority else 0.70 * cool_q + 0.30 * quiet_score
    if tdp_ratio < 1.25:
        cooler_score *= 0.65

    case_score = float(case.benchmarks.get("case_quality", case.benchmarks.get("airflow", 75.0)))
    ssd_end = float(ssd.benchmarks.get("endurance", 75.0))

    return 0.34 * psu_score + 0.24 * mobo_score + 0.20 * cooler_score + 0.12 * case_score + 0.10 * ssd_end


def score_upgradability(
    cpu: Component,
    gpu: Component | None,
    mobo: Component,
    psu: Component,
    case: Component,
) -> float:
    """Computes 0..100 future-proofing & upgradeability score (Q_upg)."""
    socket = str(mobo.specs.get("socket", ""))
    socket_scores = {"AM5": 100.0, "LGA1851": 88.0, "LGA1700": 42.0, "AM4": 22.0}
    sock_s = socket_scores.get(socket, 45.0)
    ddr5_bonus = 8.0 if str(mobo.specs.get("ram_type", "")).upper() == "DDR5" else 0.0
    vrm_tier = int(mobo.specs.get("vrm_tier", 2))
    vrm_bonus = 10.0 if vrm_tier >= 4 else (5.0 if vrm_tier == 3 else 0.0)
    platform_s = min(100.0, sock_s * 0.82 + ddr5_bonus + vrm_bonus)

    ram_slots = int(mobo.specs.get("ram_slots", 2))
    m2_slots = int(mobo.specs.get("m2_slots", 1))
    slots_s = min(100.0, (55.0 if ram_slots >= 4 else 25.0) + min(45.0, m2_slots * 18.0))

    peak_w = compute_peak_power_w(cpu, gpu)
    psu_w = int(psu.specs.get("wattage", 600))
    headroom = psu_w - peak_w
    psu_tier = int(psu.specs.get("psu_tier", 2))
    psu_upg = min(
        100.0,
        max(
            15.0,
            (headroom / 350.0) * 72.0
            + (18.0 if psu.specs.get("has_12vhpwr") else 0.0)
            + (10.0 if psu_tier >= 3 else 0.0),
        ),
    )

    case_gpu_max = int(case.specs.get("max_gpu_length_mm", 300))
    rads = case.specs.get("supported_radiators") or []
    aio_room = 14.0 if any(int(r) >= 360 for r in rads) else (8.0 if any(int(r) >= 240 for r in rads) else 0.0)
    case_upg = min(100.0, max(25.0, ((case_gpu_max - 260) / 140.0) * 86.0 + aio_room))

    return 0.40 * platform_s + 0.22 * slots_s + 0.24 * psu_upg + 0.14 * case_upg


def compute_effective_balance_gap(
    _raw_cpu: float,
    raw_gpu: float,
    bal: dict[str, Any],
    req: UserRequest,
    gpu: Component | None,
) -> tuple[float, bool]:
    if gpu is None or raw_gpu <= 0.0:
        return 0.0, False

    if raw_gpu > float(bal["corridor_hi"]):
        return float(bal["corridor_gap"]), False

    if raw_gpu < float(bal["corridor_lo"]):
        vram_gb = int(gpu.specs.get("vram_gb", 8))
        if raw_gpu >= 35000.0 or (req.profile == "local_ai" and vram_gb >= 24 and raw_gpu >= 25000.0):
            return 0.0, True
        if raw_gpu >= 27000.0:
            if req.profile in ("local_ai", "workstation", "all_round"):
                return round(min(18.0, float(bal["corridor_gap"]) * 0.35), 1), False
            if req.profile == "gaming" and raw_gpu >= 32000.0:
                return round(min(16.0, float(bal["corridor_gap"]) * 0.40), 1), False
        if req.profile == "workstation" and raw_gpu >= 20000.0:
            return round(float(bal["corridor_gap"]) * 0.45, 1), False

    return float(bal["corridor_gap"]), False


def compute_total_scores(
    parts: dict[str, Component | None],
    total_price: int,
    req: UserRequest,
    analytics_map: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Computes all holistic metrics for a complete PC build under the KONFIG methodology."""
    cpu = parts["cpu"]
    gpu = parts.get("gpu")
    mobo = parts["mobo"]
    ram = parts["ram"]
    ssd = parts["ssd"]
    psu = parts["psu"]
    cooler = parts["cooler"]
    case = parts["case"]

    assert cpu and mobo and ram and ssd and psu and cooler and case

    a_cpu = get_item_analytics(cpu, analytics_map)
    a_gpu = get_item_analytics(gpu, analytics_map) if gpu is not None else None
    a_mobo = get_item_analytics(mobo, analytics_map)
    a_ram = get_item_analytics(ram, analytics_map)
    a_ssd = get_item_analytics(ssd, analytics_map)
    a_psu = get_item_analytics(psu, analytics_map)
    a_cooler = get_item_analytics(cooler, analytics_map)
    a_case = get_item_analytics(case, analytics_map)

    s_cpu = float(a_cpu["score"])
    b_cpu = float(a_cpu["benefit"])
    s_gpu = float(a_gpu["score"]) if a_gpu else score_gpu(None, req, cpu, analytics_map)
    b_gpu = float(a_gpu["benefit"]) if a_gpu else s_gpu
    s_ram = float(a_ram["score"])
    s_ssd = float(a_ssd["score"])

    raw_cpu = float(a_cpu["raw_score"])
    raw_gpu = float(a_gpu["raw_score"]) if a_gpu else 0.0
    bal = evaluate_cpu_gpu_balance(raw_cpu, raw_gpu)
    eff_gap, _ = compute_effective_balance_gap(raw_cpu, raw_gpu, bal, req, gpu)
    norm_bounds = getattr(analytics_map, "heatmap_norm_bounds", None)
    heart_z = compute_heatmap_cell_z(a_cpu, a_gpu, norm_bounds)["z"] if a_gpu else round(b_cpu, 1)
    heart_z_norm = max(0.0, min(100.0, heart_z))

    support_benefit = (
        float(a_mobo["benefit"])
        + float(a_ram["benefit"])
        + float(a_ssd["benefit"])
        + float(a_psu["benefit"])
        + float(a_cooler["benefit"])
        + float(a_case["benefit"])
    ) / 6.0
    support_score = (
        float(a_mobo["score"])
        + float(a_ram["score"])
        + float(a_ssd["score"])
        + float(a_psu["score"])
        + float(a_cooler["score"])
        + float(a_case["score"])
    ) / 6.0

    p_core = (0.55 * s_gpu + 0.45 * s_cpu) if a_gpu else (0.72 * s_cpu + 0.28 * s_ram)
    b_pen = min(28.0, eff_gap * 0.75) if a_gpu else 0.0

    q_rel = score_reliability(cpu, gpu, mobo, ssd, psu, cooler, case, req)
    q_upg = score_upgradability(cpu, gpu, mobo, psu, case)

    overhead_share = (mobo.price + cooler.price + case.price) / max(1, total_price)
    overhead_cap = 0.36 if req.profile == "office" else 0.30
    waste_pen = max(0.0, (overhead_share - overhead_cap) * 45.0)

    pcie_pen = 0.0
    if gpu is not None:
        eff_pcie = min(int(cpu.specs.get("pcie_gen", 4)), int(mobo.specs.get("pcie_gen", 4)))
        if eff_pcie < 4 and int(gpu.specs.get("pcie_lanes", 16)) == 8 and int(gpu.specs.get("pcie_gen", 4)) >= 4:
            pcie_pen = 6.5

    eff_price = max(1, total_price)
    ram_gb = int(ram.specs.get("gb", 16))
    ram_share = ram.price / eff_price
    ram_cap = 0.28 if req.profile in ("local_ai", "workstation") else 0.22
    ram_waste_pen = max(0.0, (ram_share - ram_cap) * 55.0)

    effective_core = max(5.0, p_core - b_pen - pcie_pen)
    ram_bonus_cap = 2.2 if req.profile in ("local_ai", "workstation") else 1.2
    max_ram_bonus_share = 0.52 if req.profile in ("local_ai", "workstation") else 0.32
    max_perf_ram_bonus = (
        min(ram_bonus_cap, ((ram_gb - 32) / 32.0) * 0.5)
        if effective_core >= 55.0 and ram_share <= max_ram_bonus_share and ram_gb >= 64
        else 0.0
    )

    p_total = max(1.0, min(100.0, 0.74 * effective_core + 0.16 * support_score + 0.10 * q_rel + max_perf_ram_bonus - waste_pen * 0.4))
    if a_gpu:
        value_score = max(
            1.0,
            min(
                100.0,
                0.54 * heart_z_norm + 0.26 * support_benefit + 0.20 * effective_core - min(12.0, waste_pen * 0.25 + ram_waste_pen * 0.45),
            ),
        )
    else:
        value_score = max(
            1.0,
            min(100.0, 0.45 * b_cpu + 0.40 * support_benefit + 0.15 * effective_core - min(10.0, ram_waste_pen * 0.35)),
        )
    p_quiet_upg = max(
        1.0,
        min(
            100.0,
            0.42 * effective_core + 0.34 * q_upg + 0.14 * q_rel + 0.10 * support_benefit - waste_pen * 0.15 - ram_waste_pen * 0.30,
        ),
    )

    return {
        "s_gpu": s_gpu,
        "s_cpu": s_cpu,
        "s_ram": s_ram,
        "s_ssd": s_ssd,
        "b_cpu": b_cpu,
        "b_gpu": b_gpu,
        "heart_z": heart_z,
        "corridor_gap": eff_gap if a_gpu else 0.0,
        "target_gpu": bal["target_gpu"],
        "target_cpu": bal["target_cpu"],
        "support_benefit": round(support_benefit, 1),
        "p_core": p_core,
        "b_pen": b_pen,
        "pcie_pen": pcie_pen,
        "waste_pen": waste_pen,
        "ratio": bal["ratio"],
        "q_rel": q_rel,
        "q_upg": q_upg,
        "p_total": p_total,
        "p_quiet_upg": p_quiet_upg,
        "value_score": value_score,
    }


def estimate_real_world_performance(
    parts: dict[str, Component | None], req: UserRequest, p_core: float
) -> str:
    """Generates realistic, grounded performance forecast for the UI."""
    gpu = parts.get("gpu")
    cpu = parts["cpu"]
    ram = parts["ram"]

    if req.profile == "gaming":
        if gpu is None:
            return "Только базовые киберспортивные игры на низких настройках (встроенная графика)"
        key = f"gaming_{req.resolution}"
        g = float(gpu.benchmarks.get(key, 50.0))
        fps_low = max(25, int(round(g * 1.15 - 10)))
        fps_high = max(35, int(round(g * 1.55)))
        tier_desc = (
            "Ультра 120+ FPS" if g >= 85
            else "Ультра 75–110 FPS" if g >= 68
            else "Высокие–Ультра 60–85 FPS" if g >= 50
            else "Средне-высокие 45–65 FPS"
        )
        res_label = "4K" if req.resolution == "4k" else req.resolution
        return f"{res_label}: ориентировочно ~{fps_low}–{fps_high} FPS в современных AAA ({tier_desc})"

    if req.profile == "local_ai":
        if gpu is None:
            return "Только CPU-инференс небольших квантованных моделей (медленно)"
        vram = int(gpu.specs.get("vram_gb", 8))
        bw = int(gpu.specs.get("mem_bw_gbs", 300))
        ram_gb = int(ram.specs.get("gb", 32)) if ram else 32
        cuda = bool(gpu.specs.get("has_cuda", False))
        stack = "CUDA / llama.cpp / vLLM / ComfyUI" if cuda else "ROCm / Vulkan (часть нод ComfyUI требует донастройки)"
        if vram >= 32:
            tok_32b = max(35, int(bw / 20))
            return f"До 32B–70B (Q4/Q3) в VRAM (~{tok_32b} tok/s на 32B) + Flux/SDXL на лету, {stack}, ОЗУ {ram_gb} ГБ"
        if vram >= 24:
            tok_32b = max(22, int(bw / 22))
            return f"Уверенно тянет 32B Q4 (~{tok_32b} tok/s) и LoRA fine-tuning + Flux.1 Dev, {stack}, ОЗУ {ram_gb} ГБ"
        if vram >= 16:
            tok_14b = max(28, int(bw / 11))
            return f"Комфортно 14B–24B Q4 (~{tok_14b} tok/s на 14B) + SDXL / Flux FP8, {stack}, ОЗУ {ram_gb} ГБ"
        if vram >= 12:
            tok_14b = max(20, int(bw / 11))
            return f"Комфортно 8B–14B Q4 (~{tok_14b} tok/s) + SDXL, {stack}, ОЗУ {ram_gb} ГБ"
        return f"Базовый уровень: модели 7B–8B Q4 в VRAM, {stack}, ОЗУ {ram_gb} ГБ"

    if req.profile == "workstation":
        cores = int(cpu.specs.get("cores", 6)) if cpu else 6
        vram = int(gpu.specs.get("vram_gb", 0)) if gpu else 0
        ram_gb = int(ram.specs.get("gb", 32)) if ram else 32
        level = "Профессиональный 4K-монтаж / Blender" if p_core >= 82 else "Уверенный монтаж 4K / 3D-сцены" if p_core >= 65 else "Базовый монтаж 1080p–4K и CAD"
        return f"{level} ({cores} ядер CPU, {vram} ГБ VRAM, {ram_gb} ГБ ОЗУ)"

    if req.profile == "all_round":
        cores = int(cpu.specs.get("cores", 6)) if cpu else 6
        vram = int(gpu.specs.get("vram_gb", 0)) if gpu else 0
        ram_gb = int(ram.specs.get("gb", 32)) if ram else 32
        return f"Универсальный баланс для игр 1440p, монтажа и нейросетей ({cores} ядер CPU, {vram} ГБ VRAM, {ram_gb} ГБ ОЗУ)"

    cores = int(cpu.specs.get("cores", 6)) if cpu else 6
    ram_gb = int(ram.specs.get("gb", 16)) if ram else 16
    return f"Быстрая тихая работа: браузер, IDE, офисные пакеты ({cores} ядер, {ram_gb} ГБ ОЗУ, NVMe)"


def compute_power_and_noise_profile(parts: dict[str, Component | None]) -> dict[str, Any]:
    """Estimates idle/load/peak wattage, monthly Russian electricity cost, and acoustic profile."""
    cpu = parts.get("cpu")
    gpu = parts.get("gpu")
    psu = parts.get("psu")
    cooler = parts.get("cooler")
    case = parts.get("case")

    cpu_pl2 = int(cpu.specs.get("pl2_tdp", 65)) if cpu else 65
    gpu_tdp = int(gpu.specs.get("tdp", 0)) if gpu else 0
    peak_w = compute_peak_power_w(cpu, gpu) if cpu else 120
    idle_w = 32 + (14 if gpu_tdp >= 250 else (8 if gpu else 0))
    load_w = int(round(cpu_pl2 * 0.62 + gpu_tdp * 0.88 + 48))

    daily_kwh = (load_w * 4.0 + idle_w * 3.0) / 1000.0
    monthly_rub = int(round(daily_kwh * 30.0 * 6.5))

    cooler_dba = float(cooler.specs.get("noise_dba", 27)) if cooler else 27.0
    cooler_tdp = int(cooler.specs.get("tdp_rating", 180)) if cooler else 180
    headroom = cooler_tdp / max(1, cpu_pl2)
    gpu_noise = 0.0 if not gpu else (2.5 if gpu_tdp >= 320 else (1.2 if gpu_tdp >= 220 else 0.0))
    psu_w = int(psu.specs.get("wattage", 650)) if psu else 650
    psu_load_pct = (peak_w / max(1, psu_w)) * 100.0
    psu_noise = 1.8 if psu_load_pct >= 75 else 0.0
    case_bonus = -1.2 if (case and int(case.specs.get("airflow_tier", 2)) >= 4) else 0.0

    est_dba = round(max(20.0, min(42.0, cooler_dba + (0.0 if headroom >= 1.7 else 2.0) + gpu_noise + psu_noise + case_bonus)), 1)
    if est_dba <= 25.0:
        noise_label = "Очень тихая"
    elif est_dba <= 29.0:
        noise_label = "Тихая"
    elif est_dba <= 33.5:
        noise_label = "Комфортная"
    else:
        noise_label = "Слышная под нагрузкой"

    return {
        "idle_w": idle_w,
        "load_w": load_w,
        "peak_w": peak_w,
        "psu_w": psu_w,
        "monthly_rub": monthly_rub,
        "noise_dba": est_dba,
        "noise_label": noise_label,
    }
