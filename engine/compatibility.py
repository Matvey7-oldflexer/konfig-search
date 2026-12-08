"""7-Layer PC Compatibility, Thermal, Electrical & Anti-Imbalance Engine.

Guarantees "каждый подходит к каждому" (every component properly matches every other):
Layer 1: Physical & Electrical compatibility (Socket, DDR, Form-factor, GPU/Cooler/PSU mm, Radiators, 12V-2x6)
Layer 2: Thermal & Reliability matching (CPU PL2 -> VRM Tier, Cooler TDP, PSU Wattage + PSU Tier Floor, Case Airflow)
Layer 3: Platform bandwidth & RAM rules (PCIe 4.0+ for x8 GPUs & AI, dual-channel RAM, RAM >= 2x VRAM in AI)
Layer 4: Resolution-aware & task-aware CPU <-> GPU Balance Band (mathematically blocks GPU 70k + CPU 5k traps!)
Layer 5: Budget proportion guardrails (prevents starving support parts OR overspending on GPU/CPU)
"""

from __future__ import annotations

from typing import Any

from .models import BalanceDiagnostics, CompatibilityIssue, Component, UserRequest
from .scoring import (
    compute_peak_power_w,
    compute_total_scores,
    estimate_real_world_performance,
    get_profile_cfg,
    required_psu_wattage,
    score_cpu,
    score_gpu,
)


def min_psu_tier_for(budget: int, gpu: Component | None) -> int:
    """Minimum safe PSU tier (1=F banned, 2=D, 3=C, 4=B, 5=A)."""
    gpu_price = gpu.price if gpu else 0
    gpu_tdp = int(gpu.specs.get("tdp", 0)) if gpu else 0
    if budget >= 260_000 or gpu_tdp >= 330 or gpu_price >= 170_000:
        return 5  # Tier A
    if budget >= 140_000 or gpu_tdp >= 220 or gpu_price >= 75_000:
        return 4  # Tier B+
    if budget >= 65_000 or gpu_tdp >= 120 or gpu_price >= 25_000:
        return 3  # Tier C+
    return 2  # Tier D allowed only in ultra-budget <65k low-TDP builds (Tier F ALWAYS banned!)


def min_ram_gb_for(req: UserRequest, gpu: Component | None) -> int:
    auto_min = 16
    if req.profile == "local_ai":
        vram = int(gpu.specs.get("vram_gb", 12)) if gpu else 12
        auto_min = 64 if (req.budget >= 360_000 and vram >= 16) else 32
    elif req.profile == "workstation":
        auto_min = 64 if (req.budget >= 310_000 or (req.work_focus == "dev" and req.budget >= 250_000)) else 32
    elif req.profile == "all_round":
        auto_min = 32 if req.budget >= 115_000 else 16
    elif req.profile == "gaming":
        auto_min = 32 if req.budget >= 125_000 else 16
    else:
        if req.office_focus == "multitask":
            auto_min = 32
        else:
            auto_min = 32 if req.budget >= 100_000 else 16
    return max(auto_min, int(req.min_ram_gb or 0))


def min_ssd_gb_for(req: UserRequest) -> int:
    if req.min_ssd_gb > 0:
        return req.min_ssd_gb
    if req.profile in ("local_ai", "workstation") and req.budget >= 240_000:
        return 2000
    if req.budget >= 105_000:
        return 1000
    return 500


def min_airflow_tier_for(cpu: Component, gpu: Component | None) -> int:
    heat_w = int(cpu.specs.get("pl2_tdp", 65)) + (int(gpu.specs.get("tdp", 0)) if gpu else 0)
    if heat_w >= 330:
        return 3  # Mesh high-airflow mandatory
    if heat_w >= 200:
        return 2  # At least medium airflow (blocks choking glass coffins!)
    return 2  # Always avoid Tier-1 glued-glass traps in normal builds


def is_cpu_gpu_pair_balanced(
    cpu: Component,
    gpu: Component | None,
    req: UserRequest,
) -> tuple[bool, list[str]]:
    """Layer 4 Fast Filter: checks pairwise CPU <-> GPU harmony BEFORE building support parts."""
    reasons: list[str] = []
    cfg = get_profile_cfg(req)

    if gpu is None:
        if req.profile != "office":
            return False, ["Для выбранного профиля требуется дискретная видеокарта"]
        if not cpu.specs.get("has_igpu"):
            return False, ["Процессор без встроенной графики не может работать без видеокарты"]
        return True, []

    # 1. User's explicit VRAM floor (e.g. for Local AI)
    vram = int(gpu.specs.get("vram_gb", 8))
    if req.min_vram_gb > 0 and vram < req.min_vram_gb:
        reasons.append(f"VRAM {vram} ГБ меньше запрошенного минимума {req.min_vram_gb} ГБ")

    # 2. Local AI hard minimums: no weak 2-4 core CPUs, no PCIe 3.0, CUDA check
    if req.profile == "local_ai":
        if int(cpu.specs.get("cores", 2)) < 6:
            reasons.append("Для локальных нейросетей нужен минимум 6-ядерный CPU")
        if int(cpu.specs.get("pcie_gen", 3)) < 4:
            reasons.append("CPU с PCIe 3.0 тормозит загрузку весов моделей в VRAM")
        if req.prefer_cuda and not gpu.specs.get("has_cuda") and req.budget >= 75_000:
            reasons.append("Выбран приоритет NVIDIA CUDA для нейросетей")
        if vram < 8:
            reasons.append("Видеокарта с <8 ГБ VRAM непригодна для локальных нейросетей")

    # 3. Workstation & All-round hard minimums
    if req.profile in ("workstation", "all_round"):
        if int(cpu.specs.get("cores", 2)) < 6:
            reasons.append("Для универсальной и рабочей сборки требуется минимум 6-ядерный процессор")
        if vram < 8:
            reasons.append("Видеокарта с <8 ГБ VRAM недостаточна для универсальных и рабочих задач")

    # 4. Gaming & Office hard minimums: never use obsolete 4GB GPUs or 2-core Celeron
    if req.profile == "gaming":
        if int(cpu.specs.get("cores", 2)) < 4:
            reasons.append("2-ядерный процессор не подходит для современных игр")
        if vram < 8 and req.budget >= 55_000:
            reasons.append("4 ГБ видеопамяти недостаточно для современных игр")
    if req.profile == "office":
        if int(cpu.specs.get("cores", 2)) < 4:
            reasons.append("Для комфортной многозадачности нужен минимум 4-ядерный процессор")
        if vram < 8:
            reasons.append("Устаревшая дискретная карта на 4 ГБ хуже современной встроенной графики для офисного ПК")

    # 5. PCIe x8 Gen4/5 GPU + PCIe 3.0 CPU check (Layer 3)
    if (
        int(gpu.specs.get("pcie_lanes", 16)) == 8
        and int(gpu.specs.get("pcie_gen", 4)) >= 4
        and int(cpu.specs.get("pcie_gen", 4)) < 4
    ):
        reasons.append(
            f"Видеокарта {gpu.name} использует 8 линий PCIe — на процессоре с PCIe 3.0 ({cpu.name}) будет потеря FPS"
        )

    # 6. Score ratio & tier gap check (THE ANTI-TRAP CORE!)
    s_gpu = score_gpu(gpu, req, cpu)
    s_cpu = score_cpu(cpu, req)
    ratio = s_cpu / max(5.0, s_gpu)

    if ratio < cfg["min_ratio"]:
        reasons.append(
            f"Жёсткий ботлнек CPU: индекс CPU ({s_cpu:.0f}) слишком слаб для GPU ({s_gpu:.0f}), соотношение {ratio:.2f} < {cfg['min_ratio']:.2f}"
        )
    if ratio > cfg["max_ratio"] and req.profile != "office":
        reasons.append(
            f"Обратный перекос: CPU ({s_cpu:.0f}) чрезмерно избыточен для GPU ({s_gpu:.0f})"
        )

    if cpu.tier < gpu.tier - cfg["max_tier_gap"]:
        reasons.append(
            f"Несоответствие классов: CPU класса {cpu.tier} не раскрывает GPU класса {gpu.tier}"
        )

    # 7. Budget share bounds relative to target budget (blocks GPU 70k + CPU 5k in 100k budget!)
    gpu_budget_share = gpu.price / max(30_000, req.budget)
    cpu_budget_share = cpu.price / max(30_000, req.budget)
    if gpu_budget_share > cfg["max_gpu_share"]:
        reasons.append(
            f"Перекос бюджета: видеокарта съедает {gpu_budget_share*100:.0f}% бюджета (лимит {cfg['max_gpu_share']*100:.0f}%)"
        )
    if cpu_budget_share < cfg["min_cpu_share"] and cpu.tier < 4:
        reasons.append(
            f"Слишком дешёвый процессор ({cpu_budget_share*100:.1f}% бюджета, минимум {cfg['min_cpu_share']*100:.0f}%)"
        )

    return len(reasons) == 0, reasons


def audit_build(
    parts: dict[str, Component | None], req: UserRequest
) -> tuple[list[CompatibilityIssue], list[CompatibilityIssue]]:
    """Performs full 7-layer audit on ANY complete build (used by solver & 1-click user swaps).

    Returns (errors, warnings).
    """
    errors: list[CompatibilityIssue] = []
    warnings: list[CompatibilityIssue] = []

    cpu = parts.get("cpu")
    gpu = parts.get("gpu")
    mobo = parts.get("mobo")
    ram = parts.get("ram")
    ssd = parts.get("ssd")
    psu = parts.get("psu")
    cooler = parts.get("cooler")
    case = parts.get("case")

    if not all([cpu, mobo, ram, ssd, psu, cooler, case]):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="MISSING_PART",
                title="Неполный комплект",
                detail="В сборке отсутствуют обязательные комплектующие.",
                categories=[],
            )
        )
        return errors, warnings

    assert cpu and mobo and ram and ssd and psu and cooler and case
    total_price = sum(p.price for p in parts.values() if p is not None)

    # --- LAYER 1: PHYSICAL & ELECTRICAL ---
    if cpu.specs.get("socket") != mobo.specs.get("socket"):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="SOCKET_MISMATCH",
                title="Несовместимые сокеты CPU и платы",
                detail=f"{cpu.name} ({cpu.specs.get('socket')}) не встанет в {mobo.name} ({mobo.specs.get('socket')}).",
                categories=["cpu", "mobo"],
            )
        )

    if mobo.specs.get("ram_type") != ram.specs.get("ram_type"):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="RAM_TYPE_MISMATCH",
                title="Несовместимый тип ОЗУ",
                detail=f"Плата поддерживает {mobo.specs.get('ram_type')}, а выбрана память {ram.specs.get('ram_type')}.",
                categories=["mobo", "ram"],
            )
        )

    if int(ram.specs.get("sticks", 2)) > int(mobo.specs.get("ram_slots", 2)):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="RAM_SLOTS",
                title="Не хватает слотов ОЗУ",
                detail=f"В комплекте {ram.specs.get('sticks')} планок, а на плате {mobo.specs.get('ram_slots')} слота.",
                categories=["mobo", "ram"],
            )
        )

    if int(ram.specs.get("sticks", 2)) < 2:
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="SINGLE_CHANNEL_RAM",
                title="Одноканальный режим памяти (ловушка)",
                detail="1 планка ОЗУ режет пропускную способность памяти вдвое и вызывает фризы. Нужен комплект из 2 планок.",
                categories=["ram"],
            )
        )

    if mobo.specs.get("form_factor") not in case.specs.get("supported_form_factors", []):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="FORM_FACTOR_MISMATCH",
                title="Плата не помещается в корпус",
                detail=f"Плата {mobo.specs.get('form_factor')} не поддерживается корпусом {case.name}.",
                categories=["mobo", "case"],
            )
        )

    if gpu is not None:
        gpu_len = int(gpu.specs.get("length_mm", 250))
        case_gpu = int(case.specs.get("max_gpu_length_mm", 300))
        if gpu_len > case_gpu:
            errors.append(
                CompatibilityIssue(
                    severity="error",
                    code="GPU_LENGTH",
                    title="Видеокарта не влезет в корпус",
                    detail=f"Длина GPU {gpu_len} мм превышает лимит корпуса {case_gpu} мм.",
                    categories=["gpu", "case"],
                )
            )
    elif not cpu.specs.get("has_igpu"):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="NO_VIDEO_OUTPUT",
                title="Нет видеовыхода",
                detail=f"У {cpu.name} нет встроенной графики — без дискретной видеокарты ПК не даст изображение.",
                categories=["cpu", "gpu"],
            )
        )

    if cpu.specs.get("socket") not in cooler.specs.get("supported_sockets", []):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="COOLER_SOCKET",
                title="Нет крепления кулера под сокет",
                detail=f"{cooler.name} не поддерживает сокет {cpu.specs.get('socket')}.",
                categories=["cpu", "cooler"],
            )
        )

    rad = int(cooler.specs.get("radiator_mm", 0))
    if rad > 0:
        if rad not in case.specs.get("supported_radiators", []):
            errors.append(
                CompatibilityIssue(
                    severity="error",
                    code="RADIATOR_FIT",
                    title="Радиатор СЖО не помещается в корпус",
                    detail=f"СЖО {rad} мм не поддерживается корпусом {case.name}.",
                    categories=["cooler", "case"],
                )
            )
    else:
        c_h = int(cooler.specs.get("height_mm", 150))
        max_h = int(case.specs.get("max_cooler_height_mm", 160))
        if c_h > max_h:
            errors.append(
                CompatibilityIssue(
                    severity="error",
                    code="COOLER_HEIGHT",
                    title="Кулер упрётся в стенку корпуса",
                    detail=f"Высота кулера {c_h} мм > лимита корпуса {max_h} мм.",
                    categories=["cooler", "case"],
                )
            )

    if int(psu.specs.get("length_mm", 140)) > int(case.specs.get("max_psu_length_mm", 170)):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="PSU_LENGTH",
                title="БП не помещается по длине",
                detail=f"Длина БП {psu.specs.get('length_mm')} мм > лимита корпуса {case.specs.get('max_psu_length_mm')} мм.",
                categories=["psu", "case"],
            )
        )

    # --- LAYER 2: ELECTRICAL, THERMAL & RELIABILITY MATCHING ---
    req_vrm = int(cpu.specs.get("required_vrm_tier", 2))
    vrm = int(mobo.specs.get("vrm_tier", 2))
    if vrm < req_vrm:
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="WEAK_VRM",
                title="Слабый VRM материнской платы под этот CPU",
                detail=f"{cpu.name} (PL2 {cpu.specs.get('pl2_tdp')} Вт) требует VRM уровня ≥{req_vrm}, а у {mobo.name} уровень {vrm} — будет перегрев и троттлинг.",
                categories=["cpu", "mobo"],
            )
        )

    cpu_pl2 = int(cpu.specs.get("pl2_tdp", 88))
    cooler_tdp = int(cooler.specs.get("tdp_rating", 150))
    if cooler_tdp < int(cpu_pl2 * 1.20):
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="WEAK_COOLER",
                title="Недостаточное охлаждение процессора",
                detail=f"{cooler.name} ({cooler_tdp} Вт) не справится с пиковым теплопакетом {cpu.name} ({cpu_pl2} Вт, нужен запас ≥20%).",
                categories=["cpu", "cooler"],
            )
        )

    min_psu_w = required_psu_wattage(cpu, gpu)
    psu_w = int(psu.specs.get("wattage", 500))
    if psu_w < min_psu_w:
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="PSU_UNDERPOWERED",
                title="Не хватает мощности блока питания",
                detail=f"Пиковая нагрузка системы требует БП от {min_psu_w} Вт (с запасом под скачки GPU), выбран {psu_w} Вт.",
                categories=["psu", "gpu", "cpu"],
            )
        )

    psu_tier = int(psu.specs.get("psu_tier", 1))
    req_psu_tier = min_psu_tier_for(max(req.budget, total_price), gpu)
    if psu_tier <= 1:
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="PSU_TIER_F",
                title="Опасный блок питания (Tier F)",
                detail=f"{psu.name} относится к ненадёжной категории Tier F — риск выхода из строя всей сборки.",
                categories=["psu"],
            )
        )
    elif psu_tier < req_psu_tier:
        warnings.append(
            CompatibilityIssue(
                severity="warning",
                code="PSU_LOW_TIER",
                title="Класс БП ниже уровня сборки",
                detail=f"Для сборки такого класса рекомендуется БП уровня ≥{req_psu_tier} (Tier B/A), выбран {psu.specs.get('tier_label')}.",
                categories=["psu", "gpu"],
            )
        )

    if gpu is not None and gpu.specs.get("needs_12vhpwr") and not psu.specs.get("has_12vhpwr"):
        if int(gpu.specs.get("tdp", 0)) >= 280:
            errors.append(
                CompatibilityIssue(
                    severity="error",
                    code="MISSING_12VHPWR",
                    title="Нужен современный БП ATX 3.0/3.1 (12V-2x6)",
                    detail=f"Для прожорливой {gpu.name} ({gpu.specs.get('tdp')} Вт) нужен нативный кабель 12V-2x6 без переходников.",
                    categories=["psu", "gpu"],
                )
            )
        else:
            warnings.append(
                CompatibilityIssue(
                    severity="warning",
                    code="ADAPTER_12VHPWR",
                    title="Подключение GPU через переходник",
                    detail=f"У {psu.name} нет нативного 12V-2x6 — потребуется комплектный переходник для {gpu.name}.",
                    categories=["psu", "gpu"],
                )
            )

    req_air = min_airflow_tier_for(cpu, gpu)
    if int(case.specs.get("airflow_tier", 1)) < req_air:
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="POOR_AIRFLOW",
                title="Плохая продуваемость корпуса",
                detail=f"Корпус {case.name} (глухая панель) не обеспечит охлаждение при тепловыделении {cpu_pl2 + (int(gpu.specs.get('tdp', 0)) if gpu else 0)} Вт.",
                categories=["case", "gpu", "cpu"],
            )
        )

    # --- LAYER 3: PLATFORM BANDWIDTH & RAM / SSD RULES ---
    eff_pcie = min(int(cpu.specs.get("pcie_gen", 4)), int(mobo.specs.get("pcie_gen", 4)))
    if gpu is not None and int(gpu.specs.get("pcie_lanes", 16)) == 8 and int(gpu.specs.get("pcie_gen", 4)) >= 4 and eff_pcie < 4:
        errors.append(
            CompatibilityIssue(
                severity="error",
                code="PCIE_BOTTLENECK",
                title="Ограничение по линиям PCIe 3.0 x8",
                detail=f"{gpu.name} работает по 8 линиям; связка с PCIe 3.0 ({cpu.name} / {mobo.name}) обрежет пропускную способность.",
                categories=["gpu", "cpu", "mobo"],
            )
        )

    if req.need_wifi and not mobo.specs.get("has_wifi"):
        warnings.append(
            CompatibilityIssue(
                severity="warning",
                code="NO_WIFI",
                title="На плате нет встроенного Wi-Fi",
                detail="Вы указали необходимость Wi-Fi, но выбранная плата не оснащена модулем.",
                categories=["mobo"],
            )
        )

    req_ram = min_ram_gb_for(req, gpu)
    if int(ram.specs.get("gb", 16)) < req_ram:
        issue_sev = "error" if req.profile == "local_ai" else "warning"
        target_list = errors if issue_sev == "error" else warnings
        target_list.append(
            CompatibilityIssue(
                severity=issue_sev,
                code="LOW_RAM",
                title="Недостаточный объём ОЗУ под задачу",
                detail=f"Выбрано {ram.specs.get('gb')} ГБ, для сценария и объёма VRAM рекомендуется минимум {req_ram} ГБ.",
                categories=["ram", "gpu"],
            )
        )

    req_ssd = min_ssd_gb_for(req)
    if int(ssd.specs.get("gb", 500)) < req_ssd:
        warnings.append(
            CompatibilityIssue(
                severity="warning",
                code="LOW_SSD",
                title="Малый объём SSD",
                detail=f"Выбрано {ssd.specs.get('gb')} ГБ, рекомендуется от {req_ssd} ГБ.",
                categories=["ssd"],
            )
        )

    # --- LAYER 4 & 5: PAIRWISE CPU <-> GPU BALANCE & BUDGET PROPORTIONS ---
    ok_pair, pair_reasons = is_cpu_gpu_pair_balanced(cpu, gpu, req)
    if not ok_pair:
        for reason in pair_reasons:
            errors.append(
                CompatibilityIssue(
                    severity="error",
                    code="CPU_GPU_IMBALANCE",
                    title="Дисбаланс связки CPU ↔ GPU",
                    detail=reason,
                    categories=["cpu", "gpu"],
                )
            )

    if total_price > req.budget:
        warnings.append(
            CompatibilityIssue(
                severity="warning",
                code="OVER_BUDGET",
                title="Превышение бюджета",
                detail=f"Итоговая сумма {total_price:,} ₽ превышает заданный бюджет {req.budget:,} ₽ на {total_price - req.budget:,} ₽.".replace(",", " "),
                categories=[],
            )
        )

    return errors, warnings


def build_diagnostics_and_explanations(
    parts: dict[str, Component | None],
    scores: dict[str, Any],
    req: UserRequest,
) -> tuple[BalanceDiagnostics, list[str], dict[str, str]]:
    """Constructs rich, human-readable Russian diagnostics and per-part rationale."""
    cpu = parts["cpu"]
    gpu = parts.get("gpu")
    mobo = parts["mobo"]
    ram = parts["ram"]
    ssd = parts["ssd"]
    psu = parts["psu"]
    cooler = parts["cooler"]
    case = parts["case"]
    assert cpu and mobo and ram and ssd and psu and cooler and case

    errors, warnings = audit_build(parts, req)
    total_price = sum(p.price for p in parts.values() if p is not None)

    cfg = get_profile_cfg(req)
    ratio = scores["ratio"]
    ideal = cfg["ideal_ratio"]

    if gpu is None:
        cpu_gpu_status = "Встроенная графика (iGPU)"
    elif abs(ratio - ideal) <= 0.16:
        cpu_gpu_status = "Идеальный баланс CPU ↔ GPU"
    elif ratio < ideal - 0.24:
        cpu_gpu_status = "Ботлнек процессора"
    elif ratio < ideal - 0.16:
        cpu_gpu_status = "Лёгкий упор в GPU (норма)"
    elif ratio > ideal + 0.30:
        cpu_gpu_status = "Запас по процессору"
    else:
        cpu_gpu_status = "Отличный баланс с запасом CPU"

    peak_w = compute_peak_power_w(cpu, gpu)
    psu_w = int(psu.specs.get("wattage", 600))
    psu_load_pct = round((peak_w / max(1, psu_w)) * 100.0, 1)

    vrm_delta = int(mobo.specs.get("vrm_tier", 2)) - int(cpu.specs.get("required_vrm_tier", 2))
    vrm_status = (
        f"Запас VRM отличный (уровень {mobo.specs.get('vrm_tier')} при требуемом {cpu.specs.get('required_vrm_tier')})"
        if vrm_delta >= 1
        else f"Точное соответствие VRM (уровень {mobo.specs.get('vrm_tier')})"
        if vrm_delta == 0
        else "Недостаточный VRM!"
    )

    cpu_pl2 = int(cpu.specs.get("pl2_tdp", 88))
    cooler_tdp = int(cooler.specs.get("tdp_rating", 150))
    cooler_status = f"Кулер {cooler_tdp} Вт на CPU {cpu_pl2} Вт (запас {round(cooler_tdp / max(1, cpu_pl2), 1)}×, {cooler.specs.get('noise_dba')} дБА)"

    eff_pcie = min(int(cpu.specs.get("pcie_gen", 4)), int(mobo.specs.get("pcie_gen", 4)))
    pcie_status = f"PCIe {eff_pcie}.0 · без потерь пропускной способности" if eff_pcie >= 4 else "PCIe 3.0 (ограничение для современных x8 GPU)"

    ram_status = f"{ram.specs.get('gb')} ГБ ({ram.specs.get('sticks')} планки, {ram.specs.get('ram_type')}-{ram.specs.get('mhz')} CL{ram.specs.get('cl')})"
    airflow_status = (
        f"Mesh-продув, {case.specs.get('fans_included')} вент."
        if int(case.specs.get("airflow_tier", 1)) >= 3
        else f"Базовый продув, {case.specs.get('fans_included')} вент."
        if int(case.specs.get("airflow_tier", 1)) == 2
        else "Глухая панель (риск перегрева!)"
    )

    gpu_len = int(gpu.specs.get("length_mm", 0)) if gpu else 0
    max_gpu = int(case.specs.get("max_gpu_length_mm", 350))
    clearance_status = (
        f"GPU {gpu_len} мм / корпус до {max_gpu} мм (запас {max_gpu - gpu_len} мм)"
        if gpu
        else f"Запас под будущую GPU до {max_gpu} мм"
    )

    # Holistic Balance Index 0..100 (asymmetric: CPU bottleneck hurts much more than harmless surplus in AI/Office)
    if gpu is None:
        ratio_penalty = 0.0
    elif ratio < ideal:
        ratio_penalty = min(48.0, (ideal - ratio) * 65.0)
    else:
        surplus = max(0.0, ratio - ideal - (0.20 if req.profile == "local_ai" else 0.08))
        surplus_k = 18.0 if req.profile == "local_ai" else 42.0
        ratio_penalty = min(35.0, surplus * surplus_k)

    balance_index = 100.0 - ratio_penalty - len(errors) * 22.0 - len(warnings) * 6.0
    if scores["q_rel"] < 70:
        balance_index -= (70.0 - scores["q_rel"]) * 0.4
    balance_index = round(max(10.0, min(100.0, balance_index)), 1)

    perf_est = estimate_real_world_performance(parts, req, scores["p_core"])

    diagnostics = BalanceDiagnostics(
        balance_index=balance_index,
        cpu_gpu_ratio=round(ratio, 2),
        ideal_cpu_gpu_ratio=round(ideal, 2),
        cpu_gpu_status=cpu_gpu_status,
        gpu_budget_share_pct=round(((gpu.price if gpu else 0) / max(1, total_price)) * 100.0, 1),
        cpu_budget_share_pct=round((cpu.price / max(1, total_price)) * 100.0, 1),
        peak_power_w=peak_w,
        psu_wattage_w=psu_w,
        psu_load_pct=psu_load_pct,
        psu_tier_label=str(psu.specs.get("tier_label", "")),
        vrm_status=vrm_status,
        cooler_status=cooler_status,
        pcie_status=pcie_status,
        ram_status=ram_status,
        airflow_status=airflow_status,
        clearance_status=clearance_status,
        performance_estimate=perf_est,
        warnings=warnings,
        errors=errors,
    )

    explanations = [
        f"Связка {cpu.name} + {gpu.name if gpu else 'встроенная графика'} прошла проверку баланса (индекс гармонии {balance_index}/100, {cpu_gpu_status.lower()}).",
        f"Питание и термопакет согласованы: пиковая нагрузка ~{peak_w} Вт на БП {psu_w} Вт ({psu_load_pct}%, {psu.specs.get('tier_label')}), кулер с запасом {round(cooler_tdp / max(1, cpu_pl2), 1)}×.",
        perf_est,
    ]

    part_reasons = {
        "cpu": f"{cpu.specs.get('cores')} ядер/{cpu.specs.get('threads')} потоков, PCIe {cpu.specs.get('pcie_gen')}.0 — сбалансирован под {'выбранную GPU' if gpu else 'задачи'} без ботлнека.",
        "gpu": (
            f"{gpu.specs.get('vram_gb')} ГБ VRAM, шина {gpu.specs.get('mem_bw_gbs')} ГБ/с — оптимум под {('4K' if req.resolution == '4k' else req.resolution) if req.profile == 'gaming' else 'локальные нейросети' if req.profile == 'local_ai' else 'рабочие задачи'}."
            if gpu
            else "Используется встроенная графика CPU — не переплачиваем за лишнюю дискретную карту."
        ),
        "mobo": f"Сокет {mobo.specs.get('socket')}, {mobo.specs.get('ram_type')}, VRM ур. {mobo.specs.get('vrm_tier')} ({'с Wi-Fi' if mobo.specs.get('has_wifi') else 'без Wi-Fi'}) — стабильно держит {cpu.name}.",
        "ram": f"Двухканал {ram.specs.get('gb')} ГБ ({ram.specs.get('ram_type')}-{ram.specs.get('mhz')} CL{ram.specs.get('cl')}) — без просадок по пропускной способности.",
        "ssd": f"NVMe PCIe {ssd.specs.get('pcie_gen')}.0 на {ssd.specs.get('gb')} ГБ ({ssd.specs.get('read_mbs')} МБ/с, ресурс {ssd.specs.get('tbw')} TBW).",
        "psu": f"{psu_w} Вт ({psu.specs.get('tier_label')}), нагрузка {psu_load_pct}% — тихая работа и защита от скачков питания.",
        "cooler": f"Рассеивает до {cooler_tdp} Вт при {cooler.specs.get('noise_dba')} дБА — комфортный запас для {cpu.name}.",
        "case": f"Вмещает GPU до {max_gpu} мм и кулер до {case.specs.get('max_cooler_height_mm')} мм · {airflow_status}.",
    }

    return diagnostics, explanations, part_reasons


def check_swap_candidate(
    base_parts: dict[str, Component | None],
    category: str,
    candidate: Component | None,
    req: UserRequest,
) -> dict[str, Any]:
    """Pre-checks compatibility of replacing `category` with `candidate` inside the current build."""
    trial = dict(base_parts)
    trial[category] = candidate
    errors, warnings = audit_build(trial, req)

    # Filter issues specifically involving the swapped category (or global missing-part errors)
    rel_errors = [e for e in errors if not e.categories or category in e.categories]
    rel_warnings = [w for w in warnings if not w.categories or category in w.categories]

    if rel_errors:
        return {
            "compatible": False,
            "status": "error",
            "reason": rel_errors[0].title,
            "detail": rel_errors[0].detail,
        }
    if rel_warnings:
        return {
            "compatible": True,
            "status": "warning",
            "reason": rel_warnings[0].title,
            "detail": rel_warnings[0].detail,
        }
    return {
        "compatible": True,
        "status": "ok",
        "reason": "Полностью совместимо",
        "detail": "",
    }
