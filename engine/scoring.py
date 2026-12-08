"""Task-aware scoring engine for PC components and full builds.

Implements:
- Task-specific component normalization (Gaming 1080p/1440p/4K, Local AI/LLM, Workstation, Office)
- Step-function VRAM + memory bandwidth + CUDA ecosystem scoring for Local AI
- Saturation curves for RAM, SSD, Mobo, Cooler, Case (prevents wasteful overspending)
- Weighted harmonic mean P_core (mathematically penalizes any weak link)
- Asymmetric bottleneck penalty (prevents CPU/GPU imbalance)
- Reliability index Q_rel and Upgradability index Q_upg
- Power-law Marginal ValueScore (balances performance vs price without picking junk)
"""

from __future__ import annotations

import math
from typing import Any

from .models import Component, UserRequest


# Profile configuration: harmonic weights, ideal CPU/GPU ratio, and allowed bands
PROFILE_CONFIG: dict[str, dict[str, Any]] = {
    "gaming_1080p": {
        "w_gpu": 0.55,
        "w_cpu": 0.35,
        "w_ram": 0.10,
        "ideal_ratio": 1.00,
        "min_ratio": 0.78,
        "max_ratio": 1.36,
        "max_tier_gap": 1,
        "max_gpu_share": 0.62,
        "min_cpu_share": 0.06,
        "bottleneck_k": 55.0,
        "reverse_k": 28.0,
    },
    "gaming_1440p": {
        "w_gpu": 0.61,
        "w_cpu": 0.29,
        "w_ram": 0.10,
        "ideal_ratio": 0.92,
        "min_ratio": 0.68,
        "max_ratio": 1.36,
        "max_tier_gap": 1,
        "max_gpu_share": 0.65,
        "min_cpu_share": 0.055,
        "bottleneck_k": 50.0,
        "reverse_k": 24.0,
    },
    "gaming_4k": {
        "w_gpu": 0.67,
        "w_cpu": 0.24,
        "w_ram": 0.09,
        "ideal_ratio": 0.82,
        "min_ratio": 0.58,
        "max_ratio": 1.35,
        "max_tier_gap": 2,
        "max_gpu_share": 0.72,
        "min_cpu_share": 0.045,
        "bottleneck_k": 42.0,
        "reverse_k": 20.0,
    },
    "local_ai": {
        "w_gpu": 0.64,
        "w_cpu": 0.18,
        "w_ram": 0.18,
        "ideal_ratio": 0.88,
        "min_ratio": 0.55,
        "max_ratio": 1.75,
        "max_tier_gap": 2,
        "max_gpu_share": 0.75,
        "min_cpu_share": 0.04,
        "bottleneck_k": 38.0,
        "reverse_k": 4.0,
    },
    "workstation": {
        "w_gpu": 0.42,
        "w_cpu": 0.42,
        "w_ram": 0.16,
        "ideal_ratio": 1.02,
        "min_ratio": 0.68,
        "max_ratio": 1.45,
        "max_tier_gap": 1,
        "max_gpu_share": 0.62,
        "min_cpu_share": 0.07,
        "bottleneck_k": 42.0,
        "reverse_k": 18.0,
    },
    "office": {
        "w_gpu": 0.14,
        "w_cpu": 0.58,
        "w_ram": 0.28,
        "ideal_ratio": 1.00,
        "min_ratio": 0.45,
        "max_ratio": 2.50,
        "max_tier_gap": 3,
        "max_gpu_share": 0.45,
        "min_cpu_share": 0.15,
        "bottleneck_k": 10.0,
        "reverse_k": 0.0,
    },
    "all_round": {
        "w_gpu": 0.49,
        "w_cpu": 0.37,
        "w_ram": 0.14,
        "ideal_ratio": 0.98,
        "min_ratio": 0.70,
        "max_ratio": 1.45,
        "max_tier_gap": 1,
        "max_gpu_share": 0.62,
        "min_cpu_share": 0.065,
        "bottleneck_k": 44.0,
        "reverse_k": 18.0,
    },
}

VALUE_ALPHA = 0.42


def get_profile_key(req: UserRequest) -> str:
    if req.profile == "gaming":
        return f"gaming_{req.resolution}"
    return req.profile


def get_profile_cfg(req: UserRequest) -> dict[str, Any]:
    cfg = dict(PROFILE_CONFIG[get_profile_key(req)])
    if req.profile == "gaming":
        cpu_shift = 0.0
        if req.target_hz >= 240:
            cpu_shift += 0.06
        elif req.target_hz <= 60:
            cpu_shift -= 0.03
        if req.game_genre == "esports":
            cpu_shift += 0.05
        elif req.game_genre == "aaa":
            cpu_shift -= 0.03
        if cpu_shift != 0.0:
            cfg["w_cpu"] = round(max(0.18, min(0.46, cfg["w_cpu"] + cpu_shift)), 3)
            cfg["w_gpu"] = round(1.0 - cfg["w_cpu"] - cfg["w_ram"], 3)
            cfg["ideal_ratio"] = round(max(0.76, min(1.18, cfg["ideal_ratio"] + cpu_shift * 1.4)), 3)
            cfg["min_ratio"] = round(max(0.55, cfg["min_ratio"] + cpu_shift * 0.6), 3)
    elif req.profile == "workstation":
        if req.work_focus == "3d":
            cfg["w_gpu"], cfg["w_cpu"], cfg["w_ram"] = 0.50, 0.36, 0.14
            cfg["ideal_ratio"] = 0.94
        elif req.work_focus == "dev":
            cfg["w_gpu"], cfg["w_cpu"], cfg["w_ram"] = 0.24, 0.54, 0.22
            cfg["ideal_ratio"] = 1.15
            cfg["max_ratio"] = 1.85
            cfg["max_tier_gap"] = 2
    return cfg


def _vram_step_score(vram_gb: int) -> float:
    """Non-linear step value of VRAM for Local LLMs & Image Generation."""
    if vram_gb >= 32:
        return 100.0
    if vram_gb >= 24:
        return 91.0
    if vram_gb >= 16:
        return 74.0
    if vram_gb >= 12:
        return 52.0
    if vram_gb >= 8:
        return 26.0
    return 8.0


def score_gpu(gpu: Component | None, req: UserRequest, cpu: Component | None = None) -> float:
    """Computes normalized 0..100 GPU score for the requested task."""
    if gpu is None:
        # iGPU path (primarily for office profile)
        if cpu is not None and cpu.specs.get("has_igpu"):
            igpu = float(cpu.specs.get("igpu_score", 25))
            if req.profile == "office":
                return min(100.0, 86.0 + igpu * 0.25)
            return max(5.0, igpu * 0.4)
        return 1.0

    b = gpu.benchmarks
    s = gpu.specs
    vram = int(s.get("vram_gb", 8))

    if req.profile == "gaming":
        key = f"gaming_{req.resolution}"
        base = float(b.get(key, b.get("gaming_1440p", 50.0)))
        if req.ray_tracing:
            rt = float(b.get("rt_score", base * 0.7))
            base = 0.70 * base + 0.30 * rt
        # VRAM sufficiency penalty by resolution
        if req.resolution == "1080p" and vram < 8:
            base *= 0.68
        elif req.resolution == "1440p":
            if vram < 8:
                base *= 0.60
            elif vram < 12:
                base *= 0.90  # 8GB starts choking in modern 1440p Ultra
        elif req.resolution == "4k":
            if vram < 12:
                base *= 0.75
            elif vram < 16:
                base *= 0.92
        return max(5.0, min(100.0, base))

    if req.profile == "local_ai":
        vram_score = _vram_step_score(vram)
        bw = float(s.get("mem_bw_gbs", 250))
        bw_score = min(100.0, max(10.0, (math.log2(max(bw, 128) / 128.0) / math.log2(1792.0 / 128.0)) * 100.0))
        tflops = float(b.get("ai_tflops", 40.0))
        if req.ai_focus == "image_video":
            raw = 0.44 * vram_score + 0.24 * bw_score + 0.32 * tflops
        elif req.ai_focus == "training":
            raw = 0.62 * vram_score + 0.20 * bw_score + 0.18 * tflops
        else:
            raw = 0.56 * vram_score + 0.29 * bw_score + 0.15 * tflops
        has_cuda = bool(s.get("has_cuda", False))
        if not has_cuda:
            eco_mult = 0.54 if req.prefer_cuda else 0.84
            raw *= eco_mult
        return max(5.0, min(100.0, raw))

    if req.profile == "workstation":
        render = float(b.get("render_score", 50.0))
        vram_bonus = min(12.0, max(0.0, (vram - 8) * 0.75))
        cuda_mult = 1.0 if s.get("has_cuda") else (0.78 if req.work_focus == "3d" else 0.88)
        return max(5.0, min(100.0, (render + vram_bonus) * cuda_mult))

    if req.profile == "all_round":
        g1440 = float(b.get("gaming_1440p", 50.0))
        render = float(b.get("render_score", 50.0))
        vram_bonus = min(8.0, max(0.0, (vram - 8) * 0.55))
        cuda_bonus = 3.0 if s.get("has_cuda") else 0.0
        return max(5.0, min(100.0, 0.55 * g1440 + 0.35 * render + vram_bonus + cuda_bonus))

    # Office with discrete GPU: modern iGPU already covers office tasks; discrete GPU adds noise/heat
    if vram < 8:
        return 62.0
    return min(98.0, 82.0 + float(b.get("gaming_1080p", 30.0)) * 0.14)


def score_cpu(cpu: Component, req: UserRequest) -> float:
    """Computes normalized 0..100 CPU score for the requested task."""
    b = cpu.benchmarks
    s = cpu.specs
    ipc = float(b.get("gaming_ipc", 50.0))
    mc = float(b.get("multicore", 50.0))
    mem_bw = float(b.get("ai_mem_bw", s.get("mem_bw_score", 65.0)))
    pcie_bonus = 100.0 if int(s.get("pcie_gen", 4)) >= 4 else 55.0
    is_x3d = "x3d" in cpu.name.lower()

    if req.profile == "gaming":
        x3d_bonus = 4.5 if (is_x3d and (req.target_hz >= 240 or req.game_genre == "esports")) else (2.0 if is_x3d else 0.0)
        if req.resolution == "1080p":
            return max(5.0, min(100.0, 0.82 * ipc + 0.18 * mc + x3d_bonus))
        if req.resolution == "1440p":
            return max(5.0, min(100.0, 0.76 * ipc + 0.24 * mc + x3d_bonus))
        return max(5.0, min(100.0, 0.70 * ipc + 0.30 * mc + x3d_bonus * 0.5))

    if req.profile == "local_ai":
        raw = 0.48 * mc + 0.32 * mem_bw + 0.20 * pcie_bonus
        if raw > 78.0:
            raw = 78.0 + (raw - 78.0) * 0.45
        return max(5.0, min(100.0, raw))

    if req.profile == "workstation":
        if req.work_focus == "dev":
            return max(5.0, min(100.0, 0.36 * ipc + 0.64 * mc))
        if req.work_focus == "video":
            igpu_qs = 3.0 if (cpu.brand == "Intel" and s.get("has_igpu")) else 0.0
            return max(5.0, min(100.0, 0.32 * ipc + 0.68 * mc + igpu_qs))
        return max(5.0, min(100.0, 0.28 * ipc + 0.72 * mc))

    if req.profile == "all_round":
        return max(5.0, min(100.0, 0.52 * ipc + 0.48 * mc))

    # Office: snappy single-thread + moderate multi-core + saturation
    raw = 0.52 * ipc + 0.48 * mc if req.office_focus == "multitask" else 0.60 * ipc + 0.40 * mc
    if raw > 80.0 and req.office_focus != "multitask":
        raw = 80.0 + (raw - 80.0) * 0.40
    return max(5.0, min(100.0, raw))


def score_ram(ram: Component, req: UserRequest, gpu: Component | None = None) -> float:
    """Saturation-based RAM score (rewards sweet spot without wasting budget)."""
    gb = int(ram.specs.get("gb", 16))
    sticks = int(ram.specs.get("sticks", 2))
    speed = float(ram.benchmarks.get("speed_score", 75.0))
    # Compress realistic DDR4-3200 vs DDR5-6000 gap to realistic ~7% gaming delta
    speed_norm = 72.0 + (speed / 100.0) * 28.0

    # Heavy penalty for single-channel trap
    channel_mult = 1.0 if sticks >= 2 else 0.55

    if req.profile == "local_ai":
        vram = int(gpu.specs.get("vram_gb", 12)) if gpu else 12
        target_gb = max(32, vram * 2)
        if gb >= 96:
            cap_score = 100.0
        elif gb >= 64:
            cap_score = 96.0 if target_gb <= 64 else 90.0
        elif gb >= 32:
            cap_score = 84.0 if target_gb <= 32 else 66.0
        else:
            cap_score = 35.0
        return max(5.0, min(100.0, (0.76 * cap_score + 0.24 * speed_norm) * channel_mult))

    if req.profile == "workstation":
        if gb >= 64:
            cap_score = 99.0
        elif gb >= 32:
            cap_score = 88.0
        else:
            cap_score = 52.0
        return max(5.0, min(100.0, (0.74 * cap_score + 0.26 * speed_norm) * channel_mult))

    if req.profile == "gaming":
        # Strong saturation at 32 GB: 64 GB barely adds gaming value
        if gb >= 64:
            cap_score = 96.0
        elif gb >= 32:
            cap_score = 94.0
        elif gb >= 16:
            cap_score = 72.0
        else:
            cap_score = 30.0
        return max(5.0, min(100.0, (0.68 * cap_score + 0.32 * speed_norm) * channel_mult))

    # Office: 32 GB gives noticeable multitasking smoothness over 16 GB
    cap_score = 98.0 if gb >= 32 else (78.0 if gb >= 16 else 40.0)
    return max(5.0, min(100.0, (0.78 * cap_score + 0.22 * speed_norm) * channel_mult))


def score_ssd(ssd: Component, req: UserRequest) -> float:
    """Task-aware SSD score with diminishing returns."""
    gb = int(ssd.specs.get("gb", 1000))
    base = float(ssd.benchmarks.get("ssd_score", 75.0))
    if req.profile in ("local_ai", "workstation"):
        # Model weights & project media love 2TB+
        if gb >= 4000:
            cap_bonus = 6.0
        elif gb >= 2000:
            cap_bonus = 4.0
        elif gb >= 1000:
            cap_bonus = 0.0
        else:
            cap_bonus = -25.0
        return max(10.0, min(100.0, base + cap_bonus))
    if req.profile == "office":
        # 500GB-1TB saturates quickly for office
        return min(96.0, base + (12.0 if gb >= 500 else -15.0))
    return max(10.0, min(100.0, base))


def compute_peak_power_w(cpu: Component, gpu: Component | None) -> int:
    cpu_pl2 = int(cpu.specs.get("pl2_tdp", cpu.specs.get("tdp", 65)))
    gpu_tdp = int(gpu.specs.get("tdp", 0)) if gpu else 0
    return cpu_pl2 + int(round(gpu_tdp * 1.20)) + 80


def required_psu_wattage(cpu: Component, gpu: Component | None) -> int:
    peak = compute_peak_power_w(cpu, gpu)
    # 22% headroom keeps PSU near peak efficiency & absorbs GPU transients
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
    # 1. PSU reliability + sweet-spot load margin (avoid rewarding absurdly oversized PSUs in low-power office PCs)
    psu_rel = float(psu.benchmarks.get("reliability", 70.0))
    peak_w = compute_peak_power_w(cpu, gpu)
    psu_w = max(300, int(psu.specs.get("wattage", 600)))
    load_ratio = peak_w / psu_w
    if 0.38 <= load_ratio <= 0.72:
        psu_margin = 100.0
    elif load_ratio < 0.25 and req.profile == "office":
        psu_margin = 78.0  # Wasteful oversized PSU in an office PC
    elif load_ratio < 0.38:
        psu_margin = 92.0
    elif load_ratio <= 0.82:
        psu_margin = 82.0
    else:
        psu_margin = 50.0
    if req.profile == "office":
        # Tier C (74+) already fully covers an office iGPU PC without wasting money on 850W Gold
        psu_rel_eff = min(84.0, psu_rel)
        psu_score = 0.70 * psu_rel_eff + 0.30 * psu_margin
    else:
        psu_score = 0.75 * psu_rel + 0.25 * psu_margin

    # 2. Motherboard VRM headroom vs CPU PL2 requirement
    req_vrm = int(cpu.specs.get("required_vrm_tier", 2))
    vrm_tier = int(mobo.specs.get("vrm_tier", 2))
    mobo_q = float(mobo.benchmarks.get("quality", 75.0))
    vrm_delta = vrm_tier - req_vrm
    vrm_bonus = 10.0 if vrm_delta >= 1 else (0.0 if vrm_delta == 0 else -40.0)
    mobo_score = max(10.0, min(100.0, mobo_q + vrm_bonus))

    # 3. Cooler thermal headroom & noise
    cpu_pl2 = int(cpu.specs.get("pl2_tdp", 88))
    cooler_tdp = int(cooler.specs.get("tdp_rating", 150))
    noise_dba = float(cooler.specs.get("noise_dba", 29.0))
    tdp_ratio = cooler_tdp / max(50, cpu_pl2)
    cool_q = float(cooler.benchmarks.get("cooling_quality", 75.0))
    quiet_score = max(30.0, min(100.0, 100.0 - (noise_dba - 22.0) * 5.0))
    if req.quiet_priority:
        cooler_score = 0.45 * cool_q + 0.55 * quiet_score
    else:
        cooler_score = 0.70 * cool_q + 0.30 * quiet_score
    if tdp_ratio < 1.25:
        cooler_score *= 0.65

    # 4. Case airflow & build quality
    case_score = float(case.benchmarks.get("case_quality", 75.0))

    # 5. SSD endurance
    ssd_end = float(ssd.benchmarks.get("endurance", 75.0))

    return (
        0.34 * psu_score
        + 0.24 * mobo_score
        + 0.20 * cooler_score
        + 0.12 * case_score
        + 0.10 * ssd_end
    )


def score_upgradability(
    cpu: Component,
    gpu: Component | None,
    mobo: Component,
    psu: Component,
    case: Component,
) -> float:
    """Computes 0..100 future-proofing & upgradeability score (Q_upg)."""
    socket = str(mobo.specs.get("socket", ""))
    socket_scores = {"AM5": 100.0, "LGA1851": 86.0, "LGA1700": 54.0, "AM4": 34.0}
    sock_s = socket_scores.get(socket, 50.0)

    ram_slots = int(mobo.specs.get("ram_slots", 2))
    m2_slots = int(mobo.specs.get("m2_slots", 1))
    slots_s = min(100.0, (55.0 if ram_slots >= 4 else 25.0) + min(45.0, m2_slots * 18.0))

    peak_w = compute_peak_power_w(cpu, gpu)
    psu_w = int(psu.specs.get("wattage", 600))
    headroom = psu_w - peak_w
    psu_upg = min(100.0, max(20.0, (headroom / 320.0) * 80.0 + (20.0 if psu.specs.get("has_12vhpwr") else 0.0)))

    case_gpu_max = int(case.specs.get("max_gpu_length_mm", 300))
    case_upg = min(100.0, max(30.0, ((case_gpu_max - 260) / 140.0) * 100.0))

    return 0.42 * sock_s + 0.22 * slots_s + 0.22 * psu_upg + 0.14 * case_upg


def compute_core_and_penalty(
    s_gpu: float, s_cpu: float, s_ram: float, req: UserRequest
) -> tuple[float, float, float]:
    """Computes weighted harmonic mean P_core and smooth bottleneck penalty."""
    cfg = get_profile_cfg(req)
    w_gpu = cfg["w_gpu"]
    w_cpu = cfg["w_cpu"]
    w_ram = cfg["w_ram"]

    denom = (w_gpu / max(5.0, s_gpu)) + (w_cpu / max(5.0, s_cpu)) + (w_ram / max(5.0, s_ram))
    p_core = 1.0 / denom

    ratio = s_cpu / max(5.0, s_gpu)
    ideal = cfg["ideal_ratio"]

    # Asymmetric quadratic bottleneck penalty
    penalty = 0.0
    if ratio < ideal - 0.08:
        gap = (ideal - 0.08) - ratio
        penalty = cfg["bottleneck_k"] * (gap ** 2)
    elif ratio > ideal + 0.22 and req.profile != "office":
        gap = ratio - (ideal + 0.22)
        penalty = cfg["reverse_k"] * (gap ** 2)

    return p_core, min(35.0, penalty), ratio


def compute_total_scores(
    parts: dict[str, Component | None],
    total_price: int,
    req: UserRequest,
) -> dict[str, Any]:
    """Computes all holistic metrics for a complete PC build."""
    cpu = parts["cpu"]
    gpu = parts.get("gpu")
    mobo = parts["mobo"]
    ram = parts["ram"]
    ssd = parts["ssd"]
    psu = parts["psu"]
    cooler = parts["cooler"]
    case = parts["case"]

    assert cpu and mobo and ram and ssd and psu and cooler and case

    s_gpu = score_gpu(gpu, req, cpu)
    s_cpu = score_cpu(cpu, req)
    s_ram = score_ram(ram, req, gpu)
    s_ssd = score_ssd(ssd, req)

    p_core, b_pen, ratio = compute_core_and_penalty(s_gpu, s_cpu, s_ram, req)
    q_rel = score_reliability(cpu, gpu, mobo, ssd, psu, cooler, case, req)
    q_upg = score_upgradability(cpu, gpu, mobo, psu, case)

    # Anti-waste penalty: don't sink excessive budget into case+mobo+cooler at the expense of core
    overhead_share = (mobo.price + cooler.price + case.price) / max(1, total_price)
    overhead_cap = 0.36 if req.profile == "office" else 0.30
    waste_pen = max(0.0, (overhead_share - overhead_cap) * 45.0)

    # PCIe 3.0 x8 GPU penalty (if pinned manually despite rule)
    pcie_pen = 0.0
    if gpu is not None:
        eff_pcie = min(int(cpu.specs.get("pcie_gen", 4)), int(mobo.specs.get("pcie_gen", 4)))
        if eff_pcie < 4 and int(gpu.specs.get("pcie_lanes", 16)) == 8 and int(gpu.specs.get("pcie_gen", 4)) >= 4:
            pcie_pen = 6.5

    effective_core = max(5.0, p_core - b_pen - pcie_pen)

    p_total = max(
        1.0,
        min(
            100.0,
            0.78 * effective_core + 0.08 * s_ssd + 0.14 * q_rel - waste_pen,
        ),
    )

    p_quiet_upg = max(
        1.0,
        min(
            100.0,
            0.62 * effective_core + 0.06 * s_ssd + 0.18 * q_rel + 0.14 * q_upg - waste_pen * 0.5,
        ),
    )

    # Marginal ValueScore relative to user's budget B
    price_ratio = max(0.45, total_price / max(30_000, req.budget))
    value_score = p_total / (price_ratio ** VALUE_ALPHA)

    return {
        "s_gpu": s_gpu,
        "s_cpu": s_cpu,
        "s_ram": s_ram,
        "s_ssd": s_ssd,
        "p_core": p_core,
        "b_pen": b_pen,
        "pcie_pen": pcie_pen,
        "waste_pen": waste_pen,
        "ratio": ratio,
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
        # Realistic AAA Ultra-High FPS estimate calibrated to modern titles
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
        # Memory-bandwidth bound token speed estimate for Q4 model fitting in VRAM
        if vram >= 32:
            tok_32b = max(35, int(bw / 20))
            return f"До 32B–70B (Q4/Q3) в VRAM (~{tok_32b} tok/s на 32B) + Flux/SDXL на лету · {stack} · ОЗУ {ram_gb} ГБ"
        if vram >= 24:
            tok_32b = max(22, int(bw / 22))
            return f"Уверенно тянет 32B Q4 (~{tok_32b} tok/s) и LoRA fine-tuning + Flux.1 Dev · {stack} · ОЗУ {ram_gb} ГБ"
        if vram >= 16:
            tok_14b = max(28, int(bw / 11))
            return f"Комфортно 14B–24B Q4 (~{tok_14b} tok/s на 14B) + SDXL / Flux FP8 · {stack} · ОЗУ {ram_gb} ГБ"
        if vram >= 12:
            tok_14b = max(20, int(bw / 11))
            return f"Комфортно 8B–14B Q4 (~{tok_14b} tok/s) + SDXL · {stack} · ОЗУ {ram_gb} ГБ"
        return f"Базовый уровень: модели 7B–8B Q4 в VRAM · {stack} · ОЗУ {ram_gb} ГБ"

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

    # Realistic residential electricity estimate: 4h load + 3h idle daily at 6.5 RUB/kWh
    daily_kwh = (load_w * 4.0 + idle_w * 3.0) / 1000.0
    monthly_rub = int(round(daily_kwh * 30.0 * 6.5))

    # Acoustics estimation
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
