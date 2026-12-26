"""Shared PassMark + Weighted Specs + Benefit (0-100) + CPU/GPU Heatmap Methodology.

Single source of truth for Python engine, autonomous sync, and static snapshot generator.
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
from typing import Any

from .models import Component

PASSMARK_CPU_SCORES: dict[str, int] = {
    "cpu_celeron_g5905": 2762,
    "cpu_i3_12100f": 13948,
    "cpu_r5_5500": 19000,
    "cpu_i5_12400f": 19511,
    "cpu_r5_5600g": 19850,
    "cpu_r5_5600": 21450,
    "cpu_r5_8400f": 24300,
    "cpu_i5_13400f": 24871,
    "cpu_r5_8600g": 25200,
    "cpu_i5_14400f": 25374,
    "cpu_r5_7500f": 26487,
    "cpu_r5_7600": 26950,
    "cpu_r7_5700x": 26536,
    "cpu_i5_12600kf": 27491,
    "cpu_r5_7600x": 28250,
    "cpu_r5_9600x": 30000,
    "cpu_ultra5_225f": 30926,
    "cpu_i7_12700kf": 33800,
    "cpu_r7_7800x3d": 34280,
    "cpu_r7_7700": 34300,
    "cpu_r7_7700x": 35450,
    "cpu_r7_9700x": 36900,
    "cpu_i5_13600kf": 37278,
    "cpu_i5_14600kf": 38203,
    "cpu_r7_9800x3d": 39913,
    "cpu_ultra5_245kf": 43008,
    "cpu_i7_13700kf": 45500,
    "cpu_r9_7900x": 51200,
    "cpu_i7_14700kf": 51900,
    "cpu_r9_9900x": 54300,
    "cpu_i9_14900kf": 58000,
    "cpu_ultra7_265k": 58450,
    "cpu_r9_9950x": 65650,
    "cpu_ultra9_285k": 67200,
    "cpu_r9_9950x3d": 70100,
}

PASSMARK_GPU_SCORES: dict[str, int] = {
    "gpu_rtx_3050_8g": 12444,
    "gpu_rx_7600_8g": 16447,
    "gpu_rtx_5050_8g": 16667,
    "gpu_rtx_3060_12g": 16693,
    "gpu_rx_7650_gre_8g": 17895,
    "gpu_rx_9060_8g": 18200,
    "gpu_rtx_4060_8g": 19474,
    "gpu_rx_9060_xt_8g": 19731,
    "gpu_rx_9060_xt_16g": 20150,
    "gpu_rtx_5060_8g": 20568,
    "gpu_rtx_5060_ti_8g": 21665,
    "gpu_rtx_5060ti_16g": 22641,
    "gpu_rx_9070_gre_12g": 22981,
    "gpu_rx_9070_16g": 25382,
    "gpu_rx_9070_xt": 26930,
    "gpu_rtx_5070": 28688,
    "gpu_rtx_5070_ti": 32340,
    "gpu_rtx_5080": 35652,
    "gpu_rtx_5090": 39047,
}

CATEGORY_WEIGHTS: dict[str, list[dict[str, Any]]] = {
    "cpu": [{"key": "passmark_cpu", "label": "PassMark CPU Mark", "weight": 1.0}],
    "gpu": [{"key": "passmark_gpu", "label": "PassMark G3D Mark", "weight": 1.0}],
    "ram": [
        {"key": "mhz", "label": "Частота памяти (МГц)", "weight": 0.40},
        {"key": "per_stick_gb", "label": "Объём 1 модуля (ГБ / планка)", "weight": 0.35},
        {"key": "latency_ns", "label": "Тайминги / латентность (CL в нс)", "weight": 0.25},
    ],
    "case": [
        {"key": "max_gpu_length_mm", "label": "Макс. длина видеокарты (мм)", "weight": 0.30},
        {"key": "max_cooler_height_mm", "label": "Макс. высота кулера (мм)", "weight": 0.25},
        {"key": "fans_included", "label": "Вентиляторы в комплекте", "weight": 0.20},
        {"key": "airflow_tier", "label": "Продуваемость шасси", "weight": 0.15},
        {"key": "radiators_psu", "label": "Поддержка СЖО и длина БП", "weight": 0.10},
    ],
    "mobo": [
        {"key": "vrm_tier", "label": "Подсистема питания VRM", "weight": 0.35},
        {"key": "m2_slots", "label": "Количество слотов M.2", "weight": 0.20},
        {"key": "ram_subsystem", "label": "DDR5 / слоты / макс. ОЗУ", "weight": 0.20},
        {"key": "pcie_gen", "label": "Версия PCIe (3.0 / 4.0 / 5.0)", "weight": 0.15},
        {"key": "has_wifi", "label": "Встроенный Wi-Fi", "weight": 0.10},
    ],
    "ssd": [
        {"key": "gb", "label": "Объём накопителя (лог. шкала)", "weight": 0.35},
        {"key": "read_mbs", "label": "Скорость чтения (МБ/с)", "weight": 0.30},
        {"key": "tbw", "label": "Ресурс записи (TBW)", "weight": 0.20},
        {"key": "dram_pcie", "label": "DRAM-кэш и PCIe", "weight": 0.15},
    ],
    "psu": [
        {"key": "psu_tier", "label": "Класс схемотехники (Tier)", "weight": 0.35},
        {"key": "wattage", "label": "Мощность (Вт)", "weight": 0.25},
        {"key": "efficiency", "label": "Сертификат КПД (80+)", "weight": 0.20},
        {"key": "has_12vhpwr", "label": "Разъём ATX 3.0/3.1 12V-2x6", "weight": 0.12},
        {"key": "modular", "label": "Модульные кабели", "weight": 0.08},
    ],
    "cooler": [
        {"key": "tdp_rating", "label": "Рассеиваемый теплопакет (TDP)", "weight": 0.50},
        {"key": "noise_dba", "label": "Уровень шума (дБА)", "weight": 0.30},
        {"key": "sockets_rad", "label": "Сокеты и формат радиатора", "weight": 0.20},
    ],
    "hdd": [
        {"key": "gb", "label": "Объём (ГБ)", "weight": 0.70},
        {"key": "rpm", "label": "Скорость шпинделя (об/мин)", "weight": 0.30},
    ],
}

_GPU_TITLE_PASSMARK: list[tuple[re.Pattern[str], int]] = [
    (re.compile(r"rtx\s*pro\s*6000.*max-?q", re.I), 38800),
    (re.compile(r"rtx\s*pro\s*6000", re.I), 41200),
    (re.compile(r"rtx\s*6000\s*ada", re.I), 38200),
    (re.compile(r"rtx\s*pro\s*5000", re.I), 36800),
    (re.compile(r"rtx\s*5000\s*ada", re.I), 34200),
    (re.compile(r"rtx\s*(?:pro\s*)?4500(?:\s*ada)?", re.I), 29500),
    (re.compile(r"rtx\s*(?:pro\s*)?4000(?:\s*ada)?", re.I), 24500),
    (re.compile(r"rtx\s*a6000", re.I), 28100),
    (re.compile(r"rtx\s*a5000", re.I), 24800),
    (re.compile(r"rtx\s*a4000", re.I), 20200),
    (re.compile(r"rtx\s*5090", re.I), 39047),
    (re.compile(r"rtx\s*5080", re.I), 35652),
    (re.compile(r"rtx\s*5070\s*ti", re.I), 32340),
    (re.compile(r"rtx\s*5070", re.I), 28688),
    (re.compile(r"rtx\s*5060\s*ti", re.I), 22150),
    (re.compile(r"rtx\s*5060", re.I), 20568),
    (re.compile(r"rtx\s*5050", re.I), 16667),
    (re.compile(r"rtx\s*4090", re.I), 38600),
    (re.compile(r"rtx\s*4080\s*super", re.I), 35100),
    (re.compile(r"rtx\s*4080", re.I), 34500),
    (re.compile(r"rtx\s*4070\s*ti\s*super", re.I), 32600),
    (re.compile(r"rtx\s*4070\s*ti", re.I), 31800),
    (re.compile(r"rtx\s*4070\s*super", re.I), 29800),
    (re.compile(r"rtx\s*4070", re.I), 26900),
    (re.compile(r"rtx\s*4060\s*ti", re.I), 22600),
    (re.compile(r"rtx\s*4060", re.I), 19474),
    (re.compile(r"rtx\s*3090", re.I), 26800),
    (re.compile(r"rtx\s*3080", re.I), 25000),
    (re.compile(r"rtx\s*3070\s*ti", re.I), 23200),
    (re.compile(r"rtx\s*3070", re.I), 22500),
    (re.compile(r"rtx\s*3060\s*ti", re.I), 20500),
    (re.compile(r"rtx\s*3060", re.I), 16693),
    (re.compile(r"rtx\s*3050", re.I), 12444),
    (re.compile(r"rtx\s*2060\s*super", re.I), 16300),
    (re.compile(r"rtx\s*2060", re.I), 14100),
    (re.compile(r"gtx\s*1660\s*(?:ti|super)", re.I), 12800),
    (re.compile(r"gtx\s*1660", re.I), 12200),
    (re.compile(r"gtx\s*1650\s*super", re.I), 10100),
    (re.compile(r"gtx\s*1650", re.I), 7800),
    (re.compile(r"gtx\s*1060", re.I), 9900),
    (re.compile(r"gtx\s*1050", re.I), 5500),
    (re.compile(r"gtx\s*750\s*ti", re.I), 3890),
    (re.compile(r"gtx\s*750\b", re.I), 3290),
    (re.compile(r"gt\s*1030", re.I), 2550),
    (re.compile(r"gt\s*740\b", re.I), 1620),
    (re.compile(r"gt\s*730", re.I), 850),
    (re.compile(r"gt\s*710", re.I), 550),
    (re.compile(r"gt\s*610\b", re.I), 270),
    (re.compile(r"gt\s*420\b", re.I), 240),
    (re.compile(r"geforce\s*210|\bg210\b", re.I), 180),
    (re.compile(r"rx\s*9070\s*xt", re.I), 26930),
    (re.compile(r"rx\s*9070\s*gre", re.I), 22981),
    (re.compile(r"rx\s*9070", re.I), 25382),
    (re.compile(r"rx\s*9060\s*xt", re.I), 19950),
    (re.compile(r"rx\s*9060", re.I), 18200),
    (re.compile(r"rx\s*7900\s*xtx", re.I), 31500),
    (re.compile(r"rx\s*7900\s*xt", re.I), 28800),
    (re.compile(r"rx\s*7900\s*gre", re.I), 25800),
    (re.compile(r"rx\s*7800\s*xt", re.I), 24500),
    (re.compile(r"rx\s*7700\s*xt", re.I), 22500),
    (re.compile(r"rx\s*7650\s*gre", re.I), 17895),
    (re.compile(r"rx\s*7600", re.I), 16447),
    (re.compile(r"rx\s*6750|rx\s*6700", re.I), 19600),
    (re.compile(r"rx\s*6650|rx\s*6600", re.I), 15500),
    (re.compile(r"rx\s*6500", re.I), 9600),
    (re.compile(r"rx\s*6400", re.I), 6900),
    (re.compile(r"rx\s*580|rx\s*570", re.I), 8400),
    (re.compile(r"rx\s*560\b", re.I), 4550),
    (re.compile(r"rx\s*550", re.I), 1800),
    (re.compile(r"r9\s*370\b", re.I), 4720),
    (re.compile(r"r7\s*350\b", re.I), 1240),
    (re.compile(r"r7\s*240\b", re.I), 920),
    (re.compile(r"r5\s*230\b|r5\s*220\b", re.I), 420),
    (re.compile(r"radeon\s*(?:ai\s*pro|pro\s*ai)\s*r9700", re.I), 27750),
    (re.compile(r"arc\s*pro\s*b70", re.I), 22500),
    (re.compile(r"arc\s*b580", re.I), 16800),
    (re.compile(r"arc\s*a770", re.I), 14500),
    (re.compile(r"arc\s*a750", re.I), 13400),
    (re.compile(r"arc\s*a580", re.I), 11800),
    (re.compile(r"arc\s*a380", re.I), 6500),
]

_CPU_TITLE_PASSMARK: list[tuple[re.Pattern[str], int]] = [
    (re.compile(r"9950x3d", re.I), 70100),
    (re.compile(r"9950x", re.I), 65650),
    (re.compile(r"9900x", re.I), 54300),
    (re.compile(r"9800x3d", re.I), 39913),
    (re.compile(r"9700x", re.I), 36900),
    (re.compile(r"9600x", re.I), 30000),
    (re.compile(r"7950x3d|7950x", re.I), 62500),
    (re.compile(r"7900x3d|7900x", re.I), 51200),
    (re.compile(r"7900\b", re.I), 48800),
    (re.compile(r"7800x3d", re.I), 34280),
    (re.compile(r"7700x", re.I), 35450),
    (re.compile(r"7700\b", re.I), 34300),
    (re.compile(r"7600x", re.I), 28250),
    (re.compile(r"7600\b", re.I), 26950),
    (re.compile(r"7500f", re.I), 26487),
    (re.compile(r"8700g", re.I), 31500),
    (re.compile(r"8600g", re.I), 25200),
    (re.compile(r"8500g", re.I), 21500),
    (re.compile(r"8400f", re.I), 24300),
    (re.compile(r"5950x", re.I), 45600),
    (re.compile(r"5900x", re.I), 39200),
    (re.compile(r"5800x3d|5800x", re.I), 28400),
    (re.compile(r"5700x3d", re.I), 26307),
    (re.compile(r"5700x", re.I), 26536),
    (re.compile(r"5700g", re.I), 24500),
    (re.compile(r"5600gt|5600g", re.I), 19850),
    (re.compile(r"5600x", re.I), 21900),
    (re.compile(r"5600\b", re.I), 21450),
    (re.compile(r"5500gt", re.I), 20200),
    (re.compile(r"5500\b", re.I), 19000),
    (re.compile(r"4600g|4500\b", re.I), 15800),
    (re.compile(r"3600\b", re.I), 17700),
    (re.compile(r"ultra\s*9\s*285", re.I), 67200),
    (re.compile(r"ultra\s*7\s*265", re.I), 58450),
    (re.compile(r"ultra\s*5\s*245", re.I), 43008),
    (re.compile(r"ultra\s*5\s*225", re.I), 30926),
    (re.compile(r"14900", re.I), 58000),
    (re.compile(r"14700", re.I), 51900),
    (re.compile(r"14600", re.I), 38203),
    (re.compile(r"14400", re.I), 25374),
    (re.compile(r"14100", re.I), 15200),
    (re.compile(r"13900", re.I), 56500),
    (re.compile(r"13700", re.I), 45500),
    (re.compile(r"13600", re.I), 37278),
    (re.compile(r"13400", re.I), 24871),
    (re.compile(r"13100", re.I), 14600),
    (re.compile(r"12900", re.I), 41500),
    (re.compile(r"12700", re.I), 33800),
    (re.compile(r"12600", re.I), 27491),
    (re.compile(r"12400", re.I), 19511),
    (re.compile(r"12100", re.I), 13948),
    (re.compile(r"11700", re.I), 21000),
    (re.compile(r"11400", re.I), 17100),
    (re.compile(r"10700", re.I), 16800),
    (re.compile(r"10400", re.I), 12300),
    (re.compile(r"10100", re.I), 8800),
    (re.compile(r"xeon\s*silver\s*4110\b", re.I), 10165),
    (re.compile(r"pentium.*g7400", re.I), 6800),
    (re.compile(r"pentium.*g6400|pentium", re.I), 5100),
    (re.compile(r"celeron.*g6900", re.I), 4471),
    (re.compile(r"celeron.*g5905|celeron", re.I), 2762),
    (re.compile(r"athlon\s*3000g|athlon\s*300ge|athlon", re.I), 4500),
]


def _clamp(lo: float, hi: float, val: float) -> float:
    return max(lo, min(hi, val))


def _round1(val: float) -> float:
    return round(val * 10.0) / 10.0


def estimate_passmark_from_title(category: str, name: str, specs: dict[str, Any]) -> int:
    txt = name or ""
    if category == "gpu":
        for pat, sc in _GPU_TITLE_PASSMARK:
            if pat.search(txt):
                return sc
        vram = int(specs.get("vram_gb", 2) or 2)
        if vram >= 16:
            return 20000
        if vram >= 12:
            return 16500
        if vram >= 8:
            return 13000
        if vram >= 4:
            return 5500
        return 800
    if category == "cpu":
        for pat, sc in _CPU_TITLE_PASSMARK:
            if pat.search(txt):
                return sc
        cores = int(specs.get("cores", 4) or 4)
        return max(2000, cores * 2600)
    return 0


def extract_pc_part_specs_from_text(category: str, title: str, desc: str) -> dict[str, Any]:
    """Extracts structured hardware parameters for non-canonical PC parts from listing text."""
    low = f"{title} {desc}".lower().replace("ё", "е")
    specs: dict[str, Any] = {}

    if category == "gpu":
        vm = re.search(r"(\d{1,2})\s*(?:gb|гб|g)\b", low)
        specs["vram_gb"] = int(vm.group(1)) if vm else (1 if "210" in low or "710" in low else 8)
        specs["vendor"] = (
            "nvidia"
            if ("rtx" in low or "gtx" in low or "geforce" in low or "gt " in low)
            else ("amd" if ("rx" in low or "radeon" in low) else "intel")
        )
        specs["has_cuda"] = specs["vendor"] == "nvidia"
        return specs

    if category == "cpu":
        for sk in ("AM5", "AM4", "LGA1851", "LGA1700", "LGA1200", "LGA1151"):
            if sk.lower() in low:
                specs["socket"] = sk
                break
        cm = re.search(r"(\d{1,2})\s*(?:ядер|ядр|core)", low)
        if cm:
            specs["cores"] = int(cm.group(1))
        return specs

    if category == "ram":
        if "ddr5" in low or "ddr-v" in low:
            ram_type = "DDR5"
        elif "ddr4" in low or "ddr-iv" in low:
            ram_type = "DDR4"
        else:
            ram_type = "DDR3"
        specs["ram_type"] = ram_type

        kit_m = re.search(r"(\d)\s*[xх×]\s*(\d{1,3})\s*(?:gb|гб)?", low)
        gb_m = re.search(r"(\d{1,3})\s*(?:gb|гб)", low)
        if kit_m:
            sticks = max(1, int(kit_m.group(1)))
            per = int(kit_m.group(2))
            specs["sticks"] = sticks
            specs["gb"] = sticks * per
        else:
            specs["sticks"] = 2 if ("2x" in low or "kit" in low or "комплект" in low) else 1
            specs["gb"] = int(gb_m.group(1)) if gb_m else 16

        mhz_m = re.search(r"(\d{4})\s*(?:mhz|мгц|mt/s)?", low)
        if mhz_m and 1066 <= int(mhz_m.group(1)) <= 9000:
            specs["mhz"] = int(mhz_m.group(1))
        else:
            specs["mhz"] = 5600 if ram_type == "DDR5" else (3200 if ram_type == "DDR4" else 1600)

        cl_m = re.search(r"\bcl\s*[-]?\s*(\d{2})\b", low)
        if cl_m:
            specs["cl"] = int(cl_m.group(1))
        else:
            specs["cl"] = 36 if ram_type == "DDR5" else (16 if ram_type == "DDR4" else 11)
        return specs

    if category == "case":
        gpu_m = re.search(r"(?:gpu|видеокарт[а-я]*)\s*(?:до\s*)?(\d{3})\s*(?:мм|mm)", low)
        cool_m = re.search(r"(?:кулер[а-я]*|охлажден[а-я]*)\s*(?:до\s*)?(\d{3})\s*(?:мм|mm)", low)
        fan_m = re.search(r"(\d)\s*(?:x|×)?\s*(?:вент|fan|argb|кулер)", low)
        specs["max_gpu_length_mm"] = int(gpu_m.group(1)) if gpu_m else 320
        specs["max_cooler_height_mm"] = int(cool_m.group(1)) if cool_m else 160
        specs["fans_included"] = min(6, int(fan_m.group(1))) if fan_m else (3 if "mesh" in low else 1)
        specs["airflow_tier"] = 3 if ("mesh" in low or "сетк" in low or "flow" in low) else 2
        rads = []
        if "360" in low:
            rads.append(360)
        if "280" in low:
            rads.append(280)
        if "240" in low:
            rads.append(240)
        specs["supported_radiators"] = rads
        return specs

    if category == "mobo":
        for sk in ("AM5", "AM4", "LGA1851", "LGA1700", "LGA1200"):
            if sk.lower() in low:
                specs["socket"] = sk
                break
        specs["ram_type"] = "DDR5" if ("ddr5" in low or "d5" in low) else ("DDR4" if ("ddr4" in low or "d4" in low) else "DDR4")
        specs["has_wifi"] = "wifi" in low or "wi-fi" in low or "ax" in low
        if any(ch in low for ch in ("x870", "x670", "z890", "z790")):
            specs["vrm_tier"] = 4
            specs["m2_slots"] = 4
            specs["pcie_gen"] = 5
            specs["ram_slots"] = 4
        elif any(ch in low for ch in ("b850", "b860", "b650", "b760", "b550")):
            specs["vrm_tier"] = 3 if ("pro" in low or "tuf" in low or "gaming" in low or "aorus" in low) else 2
            specs["m2_slots"] = 2
            specs["pcie_gen"] = 5 if ("b850" in low or "b860" in low) else 4
            specs["ram_slots"] = 4
        else:
            specs["vrm_tier"] = 1
            specs["m2_slots"] = 1
            specs["pcie_gen"] = 3 if "a520" in low else 4
            specs["ram_slots"] = 2
        return specs

    if category == "ssd":
        tb = re.search(r"(\d)\s*(?:тб|tb)", low)
        gb = re.search(r"(\d{3,4})\s*(?:гб|gb)", low)
        cap = int(tb.group(1)) * 1000 if tb else (int(gb.group(1)) if gb else 512)
        pcie = 5 if ("pcie 5" in low or "gen5" in low or "5.0" in low) else (4 if ("pcie 4" in low or "gen4" in low or "4.0" in low or "nvme" in low) else 3)
        read_m = re.search(r"(\d{4,5})\s*(?:мб/с|mb/s)", low)
        read_mbs = int(read_m.group(1)) if read_m else (12000 if pcie == 5 else (5000 if pcie == 4 else 2200))
        specs["gb"] = cap
        specs["pcie_gen"] = pcie
        specs["read_mbs"] = read_mbs
        specs["tbw"] = int(cap * 0.5)
        specs["has_dram"] = "pro" in low or "kc3000" in low or "990" in low or "980 pro" in low or "sn850" in low
        return specs

    if category == "psu":
        wm = re.search(r"(\d{3,4})\s*(?:w|вт)", low)
        watt = int(wm.group(1)) if wm else 500
        eff = "80+ Platinum" if "platinum" in low else ("80+ Gold" if "gold" in low else ("80+ Bronze" if "bronze" in low else ("80+ White" if "80+" in low else "No 80+")))
        tier = 5 if ("platinum" in low or ("gold" in low and watt >= 850)) else (4 if "gold" in low or "atx 3" in low else (3 if "bronze" in low else (2 if "80+" in low else 1)))
        specs["wattage"] = watt
        specs["efficiency"] = eff
        specs["psu_tier"] = tier
        specs["has_12vhpwr"] = "12vhpwr" in low or "12v-2x6" in low or "atx 3" in low or "pcie 5" in low
        specs["modular"] = "модул" in low or "modular" in low
        return specs

    if category == "cooler":
        rad = 360 if "360" in low else (280 if "280" in low else (240 if "240" in low else 0))
        tdp_m = re.search(r"(\d{3})\s*(?:w|вт)", low)
        tdp = int(tdp_m.group(1)) if tdp_m else (320 if rad == 360 else (280 if rad == 280 else (240 if rad == 240 else 150)))
        dba_m = re.search(r"(\d{2}(?:[.,]\d)?)\s*(?:дб|db)", low)
        dba = float(dba_m.group(1).replace(",", ".")) if dba_m else (25.0 if rad > 0 else 28.0)
        specs["radiator_mm"] = rad
        specs["tdp_rating"] = tdp
        specs["noise_dba"] = dba
        specs["supported_sockets"] = ["AM4", "AM5", "LGA1700", "LGA1851"]
        return specs

    return specs


def compute_raw_component_score(
    category: str,
    item_id: str,
    name: str,
    specs: dict[str, Any],
    benchmarks: dict[str, Any],
) -> tuple[float, str]:
    cat = str(category)
    s = specs or {}
    b = benchmarks or {}

    if cat == "cpu":
        pm = float(b.get("passmark_score") or PASSMARK_CPU_SCORES.get(item_id, 0) or 0)
        if pm <= 0:
            pm = float(estimate_passmark_from_title("cpu", name, s))
        return pm, "passmark_cpu"

    if cat == "gpu":
        pm = float(b.get("passmark_score") or PASSMARK_GPU_SCORES.get(item_id, 0) or 0)
        if pm <= 0:
            pm = float(estimate_passmark_from_title("gpu", name, s))
        return pm, "passmark_gpu"

    if cat == "ram":
        ram_type = str(s.get("ram_type") or "DDR4").upper()
        def_mhz = 5600 if ram_type == "DDR5" else (1600 if ram_type == "DDR3" else 3200)
        def_cl = 36 if ram_type == "DDR5" else (11 if ram_type == "DDR3" else 16)
        mhz = float(s.get("mhz") or def_mhz)
        total_gb = float(s.get("gb") or 16)
        sticks = max(1, int(s.get("sticks") or 2))
        per_stick_gb = total_gb / sticks
        cl = float(s.get("cl") or def_cl)
        ns = (2000.0 * cl) / max(800.0, mhz)

        freq_s = min(100.0, (mhz / 7200.0) * 100.0)
        cap_s = min(100.0, (per_stick_gb / 32.0) * 100.0)
        lat_s = _clamp(0.0, 100.0, ((18.0 - ns) / 10.0) * 100.0)
        return _round1(0.40 * freq_s + 0.35 * cap_s + 0.25 * lat_s), "weighted_specs"

    if cat == "case":
        gpu_mm = float(s.get("max_gpu_length_mm") or 300)
        cool_mm = float(s.get("max_cooler_height_mm") or 155)
        fans = float(s.get("fans_included") if s.get("fans_included") is not None else 1)
        air = float(s.get("airflow_tier") or 2)
        rads = [int(x) for x in (s.get("supported_radiators") or [])]
        psu_mm = float(s.get("max_psu_length_mm") or 165)

        gpu_s = _clamp(0.0, 100.0, ((gpu_mm - 220.0) / 220.0) * 100.0)
        cool_s = _clamp(0.0, 100.0, ((cool_mm - 130.0) / 60.0) * 100.0)
        fan_s = min(100.0, (fans / 4.0) * 100.0)
        air_s = _clamp(0.0, 100.0, (air / 4.0) * 100.0)
        rad_s = 100.0 if 360 in rads else (65.0 if (280 in rads or 240 in rads) else 20.0)
        psu_s = _clamp(0.0, 100.0, ((psu_mm - 140.0) / 80.0) * 100.0)
        return _round1(0.30 * gpu_s + 0.25 * cool_s + 0.20 * fan_s + 0.15 * air_s + 0.10 * (0.60 * rad_s + 0.40 * psu_s)), "weighted_specs"

    if cat == "mobo":
        vrm = float(s.get("vrm_tier") or 2)
        m2 = float(s.get("m2_slots") or 1)
        pcie = int(s.get("pcie_gen") or 4)
        is_ddr5 = str(s.get("ram_type") or "").upper() == "DDR5"
        slots = int(s.get("ram_slots") or 2)
        max_ram = float(s.get("max_ram_gb") or 128)
        wifi = bool(s.get("has_wifi"))

        vrm_s = _clamp(0.0, 100.0, (vrm / 5.0) * 100.0)
        m2_s = min(100.0, (m2 / 4.0) * 100.0)
        pcie_s = 100.0 if pcie >= 5 else (72.0 if pcie == 4 else 40.0)
        ram_sub_s = 0.45 * (100.0 if is_ddr5 else 60.0) + 0.35 * (100.0 if slots >= 4 else 50.0) + 0.20 * min(100.0, (max_ram / 256.0) * 100.0)
        wifi_s = 100.0 if wifi else 35.0
        return _round1(0.35 * vrm_s + 0.20 * m2_s + 0.20 * ram_sub_s + 0.15 * pcie_s + 0.10 * wifi_s), "weighted_specs"

    if cat == "ssd":
        gb = float(s.get("gb") or 500)
        pcie = int(s.get("pcie_gen") or 4)
        read = float(s.get("read_mbs") or (12000 if pcie >= 5 else (5000 if pcie == 4 else 2500)))
        tbw = float(s.get("tbw") or round(gb * 0.5))
        has_dram = bool(s.get("has_dram"))

        cap_s = _clamp(10.0, 100.0, (math.log2(max(250.0, gb) / 250.0) / math.log2(4000.0 / 250.0)) * 100.0)
        read_s = min(100.0, (read / 14000.0) * 100.0)
        tbw_s = min(100.0, (tbw / 2400.0) * 100.0)
        dram_pcie_s = 0.60 * (100.0 if has_dram else 40.0) + 0.40 * (100.0 if pcie >= 5 else (75.0 if pcie == 4 else 45.0))
        return _round1(0.35 * cap_s + 0.30 * read_s + 0.20 * tbw_s + 0.15 * dram_pcie_s), "weighted_specs"

    if cat == "psu":
        tier = float(s.get("psu_tier") or 2)
        watt = float(s.get("wattage") or 550)
        eff = str(s.get("efficiency") or "").lower()
        if "plat" in eff or "titan" in eff:
            eff_s = 100.0
        elif "gold" in eff and "bronze" not in eff:
            eff_s = 88.0
        elif "bronze/gold" in eff:
            eff_s = 72.0
        elif "bronze" in eff:
            eff_s = 64.0
        elif "white" in eff:
            eff_s = 45.0
        elif "no" in eff:
            eff_s = 10.0
        else:
            eff_s = 58.0
        tier_s = 10.0 if tier <= 1 else _clamp(0.0, 100.0, (tier / 5.0) * 100.0)
        watt_s = min(100.0, (watt / 1200.0) * 100.0)
        pwr12_s = 100.0 if s.get("has_12vhpwr") else 30.0
        mod_s = 100.0 if s.get("modular") else 45.0
        return _round1(0.35 * tier_s + 0.25 * watt_s + 0.20 * eff_s + 0.12 * pwr12_s + 0.08 * mod_s), "weighted_specs"

    if cat == "cooler":
        rad = int(s.get("radiator_mm") or 0)
        tdp = float(s.get("tdp_rating") or (320 if rad >= 360 else (250 if rad >= 240 else 150)))
        dba = float(s.get("noise_dba") or 29.0)
        socks = len(s.get("supported_sockets") or []) or 4

        tdp_s = min(100.0, (tdp / 330.0) * 100.0)
        noise_s = _clamp(15.0, 100.0, ((38.0 - dba) / 18.0) * 100.0)
        compat_s = 0.60 * min(100.0, (socks / 4.0) * 100.0) + 0.40 * (100.0 if rad >= 360 else (92.0 if rad >= 280 else (80.0 if rad >= 240 else 65.0)))
        return _round1(0.50 * tdp_s + 0.30 * noise_s + 0.20 * compat_s), "weighted_specs"

    if cat == "hdd":
        gb = float(s.get("gb") or 1000)
        rpm = int(s.get("rpm") or 5400)
        return _round1(0.70 * min(100.0, (gb / 16000.0) * 100.0) + 0.30 * (100.0 if rpm >= 7200 else 55.0)), "weighted_specs"

    ov = float(b.get("overall_score") or b.get("quality") or b.get("reliability") or b.get("cooling_quality") or b.get("case_quality") or 50.0)
    return _clamp(1.0, 100.0, ov), "catalog_specs"


class AnalyticsMap(dict):
    """Dict of per-item analytics carrying optional global heatmap normalization bounds."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.heatmap_norm_bounds: dict[str, float] | None = None


def compute_catalog_analytics(by_category: dict[str, list[Component]]) -> AnalyticsMap:
    result = AnalyticsMap()
    for items in by_category.values():
        if not items:
            continue
        raw_entries = []
        for it in items:
            raw_sc, src = compute_raw_component_score(it.category, it.id, it.name, it.specs, it.benchmarks)
            raw_entries.append((it, raw_sc, src))

        ref_pool = [e for e in raw_entries if not e[0].is_trap and e[0].in_stock and e[0].price > 0]
        score_pool = ref_pool or raw_entries
        max_raw_score = max([1e-6] + [e[1] for e in score_pool])

        scored = []
        for it, raw_sc, src in raw_entries:
            sc = _clamp(0.0, 100.0, _round1(100.0 * raw_sc / max_raw_score))
            raw_ben = (sc / it.price) if it.price > 0 else 0.0
            scored.append((it, raw_sc, src, sc, raw_ben))

        ben_pool = [e for e in scored if not e[0].is_trap and e[0].in_stock and e[0].price > 0]
        active_ben_pool = ben_pool or [e for e in scored if e[0].price > 0]
        max_raw_ben = max([1e-9] + [e[4] for e in active_ben_pool])

        for it, raw_sc, src, sc, raw_ben in scored:
            ben = _clamp(0.0, 100.0, _round1(100.0 * raw_ben / max_raw_ben)) if it.price > 0 else 0.0
            result[it.id] = {
                "raw_score": round(raw_sc, 1),
                "score": sc,
                "raw_benefit": raw_ben,
                "benefit": ben,
                "score_source": src,
            }

    cpu_items = [c for c in by_category.get("cpu", []) if c.in_stock and c.price > 0 and not c.is_trap]
    gpu_items = [g for g in by_category.get("gpu", []) if g.in_stock and g.price > 0 and not g.is_trap]
    if cpu_items and gpu_items:
        dedup_cpus, dedup_gpus = _build_deduplicated_heatmap_axes(cpu_items, gpu_items, result)
        result.heatmap_norm_bounds = compute_heatmap_norm_bounds(dedup_cpus, dedup_gpus)
    return result


_FALLBACK_REF_BEN_PER_1K: dict[str, float] = {
    "cpu": 4.8,
    "gpu": 1.6,
    "ram": 11.5,
    "case": 14.5,
    "mobo": 7.5,
    "ssd": 11.0,
    "psu": 13.5,
    "cooler": 30.0,
    "hdd": 10.0,
    "monitor": 4.5,
    "laptop": 1.1,
}


def get_item_analytics(comp: Component, analytics_map: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    if analytics_map and comp.id in analytics_map:
        return analytics_map[comp.id]
    if comp.analytics:
        return comp.analytics
    b = comp.benchmarks or {}
    raw_sc, src = compute_raw_component_score(comp.category, comp.id, comp.name, comp.specs, b)
    if isinstance(b.get("methodology_score"), (int, float)) and isinstance(b.get("methodology_benefit"), (int, float)):
        sc = _clamp(0.0, 100.0, _round1(float(b["methodology_score"])))
        ben = _clamp(0.0, 100.0, _round1(float(b["methodology_benefit"])))
        raw_ben = (sc / comp.price) if comp.price > 0 else 0.0
        return {
            "raw_score": round(float(b.get("raw_score") or raw_sc), 1),
            "score": sc,
            "raw_benefit": raw_ben,
            "benefit": ben,
            "score_source": str(b.get("score_source") or src),
        }
    if comp.category == "cpu":
        sc = _clamp(0.0, 100.0, _round1(100.0 * raw_sc / 70100.0))
    elif comp.category == "gpu":
        sc = _clamp(0.0, 100.0, _round1(100.0 * raw_sc / 39047.0))
    else:
        sc = _clamp(0.0, 100.0, _round1(raw_sc))
    raw_ben = (sc / comp.price) if comp.price > 0 else 0.0
    ref_1k = _FALLBACK_REF_BEN_PER_1K.get(comp.category, 6.0)
    ben = _clamp(1.0, 100.0, _round1(100.0 * (raw_ben * 1000.0) / ref_1k)) if comp.price > 0 else 0.0
    return {
        "raw_score": round(raw_sc, 1),
        "score": sc,
        "raw_benefit": raw_ben,
        "benefit": ben,
        "score_source": src,
    }


GPU_TO_CPU_TARGET = 1.25
OPTIMAL_DIFF_EPS = 250.0
CURVE_BAND_MAX_PCT = 10.0
CORRIDOR_GAP_MAX = 10.0
RIDGE_GAP_MAX = 4.0
DEFAULT_HEATMAP_NORM_BOUNDS: dict[str, float] = {
    "z_raw_min": 0.002,
    "z_raw_max": 500.0,
    "eps": OPTIMAL_DIFF_EPS,
}


def compute_raw_heatmap_cell_z(
    raw_cpu: float,
    cpu_benefit: float,
    raw_gpu: float,
    gpu_benefit: float,
    eps: float = OPTIMAL_DIFF_EPS,
) -> dict[str, float]:
    cpu = max(0.0, float(raw_cpu or 0.0))
    gpu = max(0.0, float(raw_gpu or 0.0))
    b_cpu = max(0.0, float(cpu_benefit or 0.0))
    b_gpu = max(0.0, float(gpu_benefit or 0.0))
    abs_diff = abs(cpu * GPU_TO_CPU_TARGET - gpu)
    safe_eps = max(1e-6, float(eps or OPTIMAL_DIFF_EPS))
    optimal_factor = math.sqrt(1.0 / max(safe_eps, abs_diff))
    pair_benefit = b_cpu * b_gpu
    z_raw = pair_benefit * optimal_factor
    return {
        "z_raw": z_raw,
        "pair_benefit": _round1(pair_benefit),
        "optimal_factor": optimal_factor,
        "abs_diff": _round1(abs_diff),
    }


def normalize_heatmap_z(
    z_raw: float,
    bounds: dict[str, float] | None = None,
) -> float:
    v = float(z_raw or 0.0)
    if v <= 0.0:
        return 0.0
    b = bounds or DEFAULT_HEATMAP_NORM_BOUNDS
    z_min = max(0.0, float(b.get("z_raw_min", 0.0)))
    z_max = max(z_min + 1e-6, float(b.get("z_raw_max", 1.0)))
    lo = math.log1p(z_min)
    hi = math.log1p(z_max)
    if hi <= lo + 1e-9:
        return 100.0
    t = _clamp(0.0, 1.0, (math.log1p(v) - lo) / (hi - lo))
    return _clamp(0.1, 100.0, _round1(100.0 * t))


def compute_heatmap_norm_bounds(
    cpus: list[dict[str, Any]],
    gpus: list[dict[str, Any]],
    eps: float = OPTIMAL_DIFF_EPS,
) -> dict[str, float]:
    safe_eps = max(1e-6, float(eps or OPTIMAL_DIFF_EPS))
    min_raw = float("inf")
    max_raw = 0.0
    for c in cpus:
        c_ben = max(0.0, float(c.get("benefit", 0.0)))
        if c_ben <= 0.0:
            continue
        c_target = max(0.0, float(c.get("raw_score", c.get("score", 0.0)))) * GPU_TO_CPU_TARGET
        for g in gpus:
            g_ben = max(0.0, float(g.get("benefit", 0.0)))
            if g_ben <= 0.0:
                continue
            g_raw = max(0.0, float(g.get("raw_score", g.get("score", 0.0))))
            abs_diff = abs(c_target - g_raw)
            z_raw = c_ben * g_ben * math.sqrt(1.0 / max(safe_eps, abs_diff))
            if z_raw > 0.0:
                if z_raw < min_raw:
                    min_raw = z_raw
                if z_raw > max_raw:
                    max_raw = z_raw
    if not math.isfinite(min_raw) or max_raw <= 0.0:
        return {**DEFAULT_HEATMAP_NORM_BOUNDS, "eps": safe_eps}
    return {
        "z_raw_min": min_raw,
        "z_raw_max": max_raw,
        "eps": safe_eps,
    }


def evaluate_cpu_gpu_balance(raw_cpu: float, raw_gpu: float) -> dict[str, Any]:
    cpu = max(0.0, float(raw_cpu or 0.0))
    gpu = max(0.0, float(raw_gpu or 0.0))
    exact_target_gpu = cpu * GPU_TO_CPU_TARGET
    target_gpu = round(exact_target_gpu)
    target_cpu = round(gpu / GPU_TO_CPU_TARGET)
    abs_diff = abs(exact_target_gpu - gpu)
    ref = max(1.0, exact_target_gpu)
    diff = _round1((abs_diff / ref) * 100.0)
    perf_optimal = gpu > 0.0 and gpu + 1e-6 >= exact_target_gpu
    optimal_factor = math.sqrt(1.0 / max(OPTIMAL_DIFF_EPS, abs_diff))

    corridor_lo = target_gpu
    corridor_hi = round(cpu / 0.75)
    gap_raw = 0.0
    if gpu < corridor_lo:
        gap_raw = corridor_lo - gpu
    elif gpu > corridor_hi:
        gap_raw = gpu - corridor_hi

    corridor_gap = _round1((gap_raw / ref) * 100.0)
    in_corridor = corridor_gap <= CORRIDOR_GAP_MAX
    ratio = cpu / max(1.0, gpu)

    status = "Ниже порога GPU ≥ 1,25 × CPU"
    if diff <= 5.0:
        status = "На кривой оптимума (GPU ≈ 1,25 × CPU)"
    elif perf_optimal and corridor_gap <= CORRIDOR_GAP_MAX:
        status = "Оптимально по производительности (GPU ≥ 1,25 × CPU)"
    elif perf_optimal and corridor_gap <= 24.0:
        status = "Запас по GPU (GPU > 1,25 × CPU)"
    elif perf_optimal:
        status = "Ботлнек CPU (GPU значительно выше 1,25 × CPU)"
    elif diff <= CORRIDOR_GAP_MAX:
        status = "Близко к порогу 1,25 × CPU"

    return {
        "score_cpu": round(cpu),
        "score_gpu": round(gpu),
        "target_gpu": target_gpu,
        "target_cpu": target_cpu,
        "abs_diff": _round1(abs_diff),
        "diff": diff,
        "perf_optimal": perf_optimal,
        "optimal_factor": round(optimal_factor, 4),
        "corridor_lo": corridor_lo,
        "corridor_hi": corridor_hi,
        "corridor_gap": corridor_gap,
        "in_corridor": in_corridor,
        "ratio": ratio,
        "status": status,
    }


def compute_heatmap_cell_z(
    cpu_a: dict[str, Any],
    gpu_a: dict[str, Any],
    norm_bounds: dict[str, float] | None = None,
) -> dict[str, Any]:
    cpu_raw = float(cpu_a.get("raw_score", cpu_a.get("score", 0.0)))
    gpu_raw = float(gpu_a.get("raw_score", gpu_a.get("score", 0.0)))
    cpu_ben = float(cpu_a.get("benefit", 0.0))
    gpu_ben = float(gpu_a.get("benefit", 0.0))
    bounds = norm_bounds or DEFAULT_HEATMAP_NORM_BOUNDS
    bal = evaluate_cpu_gpu_balance(cpu_raw, gpu_raw)
    raw_calc = compute_raw_heatmap_cell_z(cpu_raw, cpu_ben, gpu_raw, gpu_ben, float(bounds.get("eps", OPTIMAL_DIFF_EPS)))
    z = normalize_heatmap_z(raw_calc["z_raw"], bounds)
    opt_rounded = round(raw_calc["optimal_factor"], 4)
    return {
        "z": z,
        "z_raw": round(raw_calc["z_raw"], 3),
        "pair_benefit": raw_calc["pair_benefit"],
        "optimal_factor": opt_rounded,
        "perf_optimal": bal["perf_optimal"],
        "on_curve": bal["diff"] <= CURVE_BAND_MAX_PCT,
        "diff": bal["diff"],
        "balance_factor": opt_rounded,
        "target_gpu": bal["target_gpu"],
        "target_cpu": bal["target_cpu"],
        "corridor_gap": bal["corridor_gap"],
        "in_corridor": bal["perf_optimal"],
    }


def _heatmap_cpu_key(brand: str, name: str) -> str:
    s = (name or "").lower().replace("ё", "е")
    s = re.sub(r"^процессор\s+", "", s)
    s = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", s)
    s = re.sub(r"\b(oem|box|mpk|tray|wof|woz|bulk|retail|кулер|с\s+кулером|без\s+кулера|w/o\s+cooler|processor)\b", " ", s)
    s = re.sub(r"\b(intel|amd)\b", " ", s)
    s = re.sub(r"\b(i[3579])\s+(\d{4,5}[a-z]{0,3})\b", r"\1-\2", s)
    if "/" in s:
        s = s.split("/", 1)[0]
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    if s in ("core ultra 7 265k", "core ultra 7 265kf"):
        s = "core ultra 7 265kf"
    if s in ("ryzen 5 5600gt", "ryzen 5 5600g"):
        s = "ryzen 5 5600g"
    if s in ("ryzen 5 7600x", "ryzen 5 7600"):
        s = "ryzen 5 7600"
    if s in ("celeron g6900", "celeron g5905"):
        s = "celeron g5905"
    br = (brand or "").lower().strip()
    if re.search(r"\b(ryzen|athlon|epyc|threadripper|fx)\b", s):
        br = "amd"
    elif re.search(r"\b(core|xeon|celeron|pentium|i[3579])\b", s):
        br = "intel"
    return f"cpu:{br}:{s}"


_GPU_CHIP_PATTERNS: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"\brtx\s*pro\s*6000\b", re.I), "RTX PRO 6000", "NVIDIA"),
    (re.compile(r"\brtx\s*pro\s*5000\b", re.I), "RTX PRO 5000", "NVIDIA"),
    (re.compile(r"\brtx\s*pro\s*4500\b", re.I), "RTX PRO 4500", "NVIDIA"),
    (re.compile(r"\brtx\s*pro\s*4000\b", re.I), "RTX PRO 4000", "NVIDIA"),
    (re.compile(r"\brtx\s*pro\s*2000\b", re.I), "RTX PRO 2000", "NVIDIA"),
    (re.compile(r"\brtx\s*6000\s*ada\b", re.I), "RTX 6000 Ada", "NVIDIA"),
    (re.compile(r"\brtx\s*a?(\d{4})\b", re.I), "", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5090\s*d\b", re.I), "RTX 5090 D", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5090\b", re.I), "RTX 5090", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5080\b", re.I), "RTX 5080", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5070\s*ti\b", re.I), "RTX 5070 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5070\b", re.I), "RTX 5070", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5060\s*ti\b", re.I), "RTX 5060 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5060\b", re.I), "RTX 5060", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*5050\b", re.I), "RTX 5050", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4090\b", re.I), "RTX 4090", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4080\s*super\b", re.I), "RTX 4080 Super", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4080\b", re.I), "RTX 4080", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4070\s*ti\s*super\b", re.I), "RTX 4070 Ti Super", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4070\s*ti\b", re.I), "RTX 4070 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4070\s*super\b", re.I), "RTX 4070 Super", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4070\b", re.I), "RTX 4070", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4060\s*ti\b", re.I), "RTX 4060 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*4060\b", re.I), "RTX 4060", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3090\s*ti\b", re.I), "RTX 3090 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3090\b", re.I), "RTX 3090", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3080\s*ti\b", re.I), "RTX 3080 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3080\b", re.I), "RTX 3080", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3070\s*ti\b", re.I), "RTX 3070 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3070\b", re.I), "RTX 3070", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3060\s*ti\b", re.I), "RTX 3060 Ti", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3060\b", re.I), "RTX 3060", "NVIDIA"),
    (re.compile(r"\b(?:geforce\s+)?rtx\s*3050\b", re.I), "RTX 3050", "NVIDIA"),
    (re.compile(r"\bgtx\s*1660\s*(?:ti|super)\b", re.I), "", "NVIDIA"),
    (re.compile(r"\bgtx\s*1660\b", re.I), "GTX 1660", "NVIDIA"),
    (re.compile(r"\bgtx\s*1650\b", re.I), "GTX 1650", "NVIDIA"),
    (re.compile(r"\bgtx\s*1050\s*ti\b", re.I), "GTX 1050 Ti", "NVIDIA"),
    (re.compile(r"\bgt\s*(1030|740|730|710|610|210)\b", re.I), "", "NVIDIA"),
    (re.compile(r"\b(?:nvidia\s+)?(l40s|l40|l4)\b", re.I), "", "NVIDIA"),
    (re.compile(r"\b(?:quadro\s+)?(t1000|t600|t400|p400|p620|p1000)\b", re.I), "", "NVIDIA"),
    (re.compile(r"\brx\s*9070\s*xt\b", re.I), "RX 9070 XT", "AMD"),
    (re.compile(r"\brx\s*9070\s*gre\b", re.I), "RX 9070 GRE", "AMD"),
    (re.compile(r"\brx\s*9070\b", re.I), "RX 9070", "AMD"),
    (re.compile(r"\brx\s*9060\s*xt\b", re.I), "RX 9060 XT", "AMD"),
    (re.compile(r"\brx\s*9060\b", re.I), "RX 9060", "AMD"),
    (re.compile(r"\brx\s*7900\s*xtx\b", re.I), "RX 7900 XTX", "AMD"),
    (re.compile(r"\brx\s*7900\s*xt\b", re.I), "RX 7900 XT", "AMD"),
    (re.compile(r"\brx\s*7900\s*gre\b", re.I), "RX 7900 GRE", "AMD"),
    (re.compile(r"\brx\s*7800\s*xt\b", re.I), "RX 7800 XT", "AMD"),
    (re.compile(r"\brx\s*7700\s*xt\b", re.I), "RX 7700 XT", "AMD"),
    (re.compile(r"\brx\s*7650\s*gre\b", re.I), "RX 7650 GRE", "AMD"),
    (re.compile(r"\brx\s*7600\s*xt\b", re.I), "RX 7600 XT", "AMD"),
    (re.compile(r"\brx\s*7600\b", re.I), "RX 7600", "AMD"),
    (re.compile(r"\brx\s*6600\b", re.I), "RX 6600", "AMD"),
    (re.compile(r"\brx\s*6500\s*xt\b", re.I), "RX 6500 XT", "AMD"),
    (re.compile(r"\brx\s*6400\b", re.I), "RX 6400", "AMD"),
    (re.compile(r"\brx\s*5500\s*xt\b", re.I), "RX 5500 XT", "AMD"),
    (re.compile(r"\brx\s*5500\b", re.I), "RX 5500", "AMD"),
    (re.compile(r"\brx\s*590\s*gme\b", re.I), "RX 590 GME", "AMD"),
    (re.compile(r"\brx\s*(590|580|570|560|550)\b", re.I), "", "AMD"),
    (re.compile(r"\b(?:radeon\s+)?(r7\s*350|r7\s*240|r5\s*230|r5\s*220)\b", re.I), "", "AMD"),
    (re.compile(r"\barc\s*pro\s*([ab]\d{2,3}\w*)\b", re.I), "", "Intel"),
    (re.compile(r"\barc\s*([ab]\d{3}\w*)\b", re.I), "", "Intel"),
]


def _extract_gpu_chip_label(vendor: str, brand: str, name: str, specs: dict[str, Any]) -> tuple[str, str]:
    vram_gb = max(0, int(specs.get("vram_gb") or 0))
    raw_model = str(specs.get("gpu_model") or "").strip()
    haystack = f"{raw_model} {name}".replace("ё", "е")
    for pat, fixed_chip, std_vendor in _GPU_CHIP_PATTERNS:
        m = pat.search(haystack)
        if not m:
            continue
        chip = fixed_chip
        if not chip:
            if "rtx" in pat.pattern:
                chip = f"RTX {re.sub(r'^rtx\\s*', '', m.group(0), flags=re.I).upper()}"
            elif "1660" in pat.pattern:
                chip = re.sub(r"\s+", " ", m.group(0)).upper().replace("SUPER", "Super").replace("TI", "Ti")
            elif "gt\\s*" in pat.pattern:
                chip = f"GT {m.group(1)}"
            elif "rx\\s*(" in pat.pattern:
                chip = f"RX {m.group(1)}"
            elif "arc\\s*pro" in pat.pattern:
                chip = f"Arc Pro {m.group(1).upper()}"
            elif "arc\\s*(" in pat.pattern:
                chip = f"Arc {m.group(1).upper()}"
            else:
                chip = re.sub(r"\s+", " ", m.group(0).strip().upper())
        if std_vendor == "NVIDIA":
            line = f"NVIDIA GeForce {chip}" if (re.match(r"^(RTX|GTX|GT)\s+\d{3,4}", chip) and not chip.startswith("RTX 6000")) else f"NVIDIA {chip}"
        elif std_vendor == "AMD":
            line = f"AMD Radeon {chip}"
        else:
            line = f"Intel {chip}"
        label = f"{line} {vram_gb}GB" if vram_gb > 0 else line
        key = f"{std_vendor.lower()}:{re.sub(r'\s+', ' ', chip.lower())}:{vram_gb}gb"
        return key, label
    fallback = re.sub(r"[^a-z0-9]+", " ", re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", re.sub(r"^видеокарта\s+", "", (name or "").lower()))).strip()
    vlow = (vendor or brand or "gpu").lower().strip()
    return f"{vlow}:{fallback}:{vram_gb}gb", name


def _is_canonical_id(iid: str) -> bool:
    return ("_cd_" not in iid) and ("_kns_" not in iid) and ("_dns_" not in iid)


def _build_deduplicated_heatmap_axes(
    cpus_raw: list[Component],
    gpus_raw: list[Component],
    analytics_map: dict[str, dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    cpu_groups: dict[str, list[dict[str, Any]]] = {}
    for c in cpus_raw:
        a = get_item_analytics(c, analytics_map)
        cpu_groups.setdefault(_heatmap_cpu_key(c.brand, c.name), []).append({
            "id": c.id,
            "name": c.name,
            "brand": c.brand,
            "price": c.price,
            "raw_score": a["raw_score"],
            "score": a["score"],
            "benefit": a["benefit"],
            "tier": c.tier,
            "cores": int(c.specs.get("cores", 0) or 0),
            "socket": str(c.specs.get("socket", "")),
        })
    cpus = []
    for grp in cpu_groups.values():
        grp.sort(key=lambda x: (x["price"], 0 if _is_canonical_id(x["id"]) else 1, -x["raw_score"]))
        cpus.append({**grp[0], "variants_count": len(grp)})
    cpus.sort(key=lambda x: (x["score"], x["raw_score"], x["price"]))

    gpu_groups: dict[str, tuple[list[dict[str, Any]], str]] = {}
    for g in gpus_raw:
        a = get_item_analytics(g, analytics_map)
        low_name = f"{g.name or ''} {g.brand or ''}".lower()
        raw_vendor = str(g.specs.get("vendor") or "").strip()
        vendor = (
            raw_vendor
            or (
                "NVIDIA"
                if any(tok in low_name for tok in ("nvidia", "geforce", "rtx", "gtx", "gt ", "quadro"))
                else (
                    "AMD"
                    if any(tok in low_name for tok in ("radeon", "rx ", "amd"))
                    else ("Intel" if ("intel" in low_name or "arc" in low_name) else str(g.brand or ""))
                )
            )
        )
        gkey, glabel = _extract_gpu_chip_label(vendor, g.brand, g.name, g.specs)
        item = {
            "id": g.id,
            "name": g.name,
            "brand": g.brand,
            "vendor": vendor,
            "price": g.price,
            "raw_score": a["raw_score"],
            "score": a["score"],
            "benefit": a["benefit"],
            "tier": g.tier,
            "vram_gb": int(g.specs.get("vram_gb", 0) or 0),
        }
        if gkey in gpu_groups:
            gpu_groups[gkey][0].append(item)
        else:
            gpu_groups[gkey] = ([item], glabel)
    gpus = []
    for grp, glabel in gpu_groups.values():
        grp.sort(key=lambda x: (x["price"], 0 if _is_canonical_id(x["id"]) else 1, -x["raw_score"]))
        win = grp[0]
        disp = glabel if (not _is_canonical_id(win["id"]) and len(grp) > 1) else win["name"]
        gpus.append({**win, "name": disp, "variants_count": len(grp)})
    gpu_name_counts: dict[str, int] = {}
    for g in gpus:
        nk = g["name"].strip().lower()
        gpu_name_counts[nk] = gpu_name_counts.get(nk, 0) + 1
    for g in gpus:
        if gpu_name_counts.get(g["name"].strip().lower(), 0) > 1 and int(g.get("vram_gb") or 0) > 0:
            g["name"] = f"{g['name']} ({int(g['vram_gb'])}GB)"
    gpus.sort(key=lambda x: (-x["score"], -x["raw_score"], x["price"]))
    return cpus, gpus


def build_cpu_gpu_heatmap(
    catalog: dict[str, list[Component]],
    cpu_brand: str = "all",
    gpu_brand: str = "all",
    max_pair_price: int = 0,
    include_traps: bool = False,
) -> dict[str, Any]:
    analytics_map = compute_catalog_analytics(catalog)
    cb = (cpu_brand or "all").lower()
    gb = (gpu_brand or "all").lower()

    support_baseline = 0
    for cat in ("mobo", "ram", "ssd", "psu", "cooler", "case"):
        pool = [x.price for x in catalog.get(cat, []) if not x.is_trap and x.in_stock and x.price > 0]
        if pool:
            support_baseline += min(pool)

    all_cpus_raw = [c for c in catalog.get("cpu", []) if c.in_stock and c.price > 0 and (include_traps or not c.is_trap)]
    all_gpus_raw = [g for g in catalog.get("gpu", []) if g.in_stock and g.price > 0 and (include_traps or not g.is_trap)]

    all_cpus, all_gpus = _build_deduplicated_heatmap_axes(all_cpus_raw, all_gpus_raw, analytics_map)
    norm_bounds = compute_heatmap_norm_bounds(all_cpus, all_gpus)

    cpus = [c for c in all_cpus if cb in ("all", "any") or str(c["brand"]).lower() == cb]
    gpus = [g for g in all_gpus if gb in ("all", "any") or str(g.get("vendor") or g["brand"] or "").lower() == gb]

    max_z = 0.0
    top_pairs = []
    matrix = []
    for c in cpus:
        out_row = []
        for g in gpus:
            pair_price = c["price"] + g["price"]
            calc = compute_heatmap_cell_z(c, g, norm_bounds)
            within_price = max_pair_price <= 0 or pair_price <= max_pair_price
            z = calc["z"] if within_price else 0.0
            z_raw = calc["z_raw"] if within_price else 0.0
            if z > max_z:
                max_z = z
            nc = {
                "cpu_id": c["id"],
                "gpu_id": g["id"],
                "z": z,
                "z_norm": z,
                "z_raw": z_raw,
                "pair_benefit": calc["pair_benefit"],
                "optimal_factor": calc["optimal_factor"],
                "perf_optimal": calc["perf_optimal"],
                "on_curve": calc["on_curve"],
                "diff": calc["diff"],
                "balance_factor": calc["balance_factor"],
                "corridor_gap": calc["corridor_gap"],
                "in_corridor": calc["perf_optimal"],
                "target_gpu": calc["target_gpu"],
                "target_cpu": calc["target_cpu"],
                "pair_price": pair_price,
                "est_build_price": pair_price + support_baseline,
            }
            out_row.append(nc)
            if z > 0.0:
                top_pairs.append({
                    **nc,
                    "cpu_name": c["name"],
                    "gpu_name": g["name"],
                    "cpu_score": c["score"],
                    "gpu_score": g["score"],
                    "cpu_benefit": c["benefit"],
                    "gpu_benefit": g["benefit"],
                    "cpu_raw": c["raw_score"],
                    "gpu_raw": g["raw_score"],
                })
        matrix.append(out_row)

    top_pairs.sort(key=lambda x: (-x["z_raw"], -x["z"], x["diff"], x["pair_price"]))

    return {
        "ok": True,
        "cpus": cpus,
        "gpus": gpus,
        "matrix": matrix,
        "max_z": _round1(max_z),
        "norm_bounds": norm_bounds,
        "top_pairs": top_pairs[:8],
        "methodology": {
            "formula_z": "Z = normalize_0_100(benefit_CPU × benefit_GPU × optimal(cpu, gpu))",
            "formula_optimal": "optimal(cpu, gpu) = sqrt(1 / |1,25 × score_cpu − score_gpu|)",
            "formula_benefit": "benefit_pair = benefit_CPU × benefit_GPU, где benefit = normalize_0_100(score / price)",
            "gpu_target": "PassMark GPU ≥ 1,25 × PassMark CPU",
            "cpu_target": "PassMark CPU ≤ PassMark GPU / 1,25",
            "category_weights": CATEGORY_WEIGHTS,
        },
    }


def normalize_sqlite_catalog(conn: sqlite3.Connection) -> dict[str, int]:
    """Recomputes per-category normalized score (0..100) and benefit (0..100) across catalog_items in SQLite."""
    rows = conn.execute(
        "SELECT id, category, name, is_trap, in_stock, best_price, specs_json, benchmarks_json FROM catalog_items"
    ).fetchall()

    by_cat: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        try:
            specs = json.loads(r["specs_json"] or "{}")
        except Exception:
            specs = {}
        try:
            bm = json.loads(r["benchmarks_json"] or "{}")
        except Exception:
            bm = {}
        raw_sc, src = compute_raw_component_score(r["category"], r["id"], r["name"], specs, bm)
        by_cat.setdefault(r["category"], []).append({
            "id": r["id"],
            "category": r["category"],
            "is_trap": int(r["is_trap"] or 0),
            "in_stock": int(r["in_stock"] or 0),
            "price": int(r["best_price"] or 0),
            "bm": bm,
            "raw_score": raw_sc,
            "score_source": src,
        })

    updates = []
    for cat, items in by_cat.items():
        ref_pool = [x for x in items if x["is_trap"] == 0 and x["in_stock"] == 1 and x["price"] > 0]
        score_pool = ref_pool or items
        max_raw = max([1e-6] + [x["raw_score"] for x in score_pool])

        for x in items:
            sc = _clamp(0.0, 100.0, _round1(100.0 * x["raw_score"] / max_raw))
            x["score"] = sc
            x["raw_benefit"] = (sc / x["price"]) if x["price"] > 0 else 0.0

        ben_pool = [x for x in items if x["is_trap"] == 0 and x["in_stock"] == 1 and x["price"] > 0]
        active_ben = ben_pool or [x for x in items if x["price"] > 0]
        max_ben = max([1e-9] + [x["raw_benefit"] for x in active_ben])

        for x in items:
            ben = _clamp(0.0, 100.0, _round1(100.0 * x["raw_benefit"] / max_ben)) if x["price"] > 0 else 0.0
            bm = dict(x["bm"])
            bm["methodology_score"] = x["score"]
            bm["methodology_benefit"] = ben
            bm["raw_score"] = round(x["raw_score"], 1)
            bm["score_source"] = x["score_source"]
            updates.append((
                json.dumps(bm, ensure_ascii=False),
                int(round(x["score"])),
                ben,
                x["id"],
            ))

    conn.executemany(
        "UPDATE catalog_items SET benchmarks_json = ?, overall_score = ?, value_index = ? WHERE id = ?",
        updates,
    )
    return {"items_normalized": len(updates)}
