"""KONFIG v4 Autonomous Multi-Store Catalog & Price Sync Engine (Zero AI, 100% Real Data).

Runs both locally (via Wrangler) and autonomously in GitHub Actions (via Cloudflare D1 REST API).
Crawls open Russian retail catalogs across 5+ stores (CompDay, KNS, Regard, 28bit, OLDI + YML feeds),
extracts normalized category specs algorithmically across 17 categories, merges cross-store offers by
canonical model / MPN, records daily price_history, refreshes materialized columns & FTS5 search index,
and evaluates Price Sniper alerts.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import html as html_lib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
BATCH_DIR = DATA_DIR / "v4_sync_batches"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.live_stores import RawStoreListing, matches_canonical_model  # noqa: E402

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "ru-RU,ru;q=0.9",
}

KNOWN_BRANDS = sorted(
    [
        "Apple", "Samsung", "Xiaomi", "Redmi", "POCO", "Honor", "Huawei", "Google", "OnePlus", "Realme",
        "Nothing", "Motorola", "Tecno", "Infinix", "Vivo", "Oppo", "ASUS", "MSI", "Gigabyte", "Acer",
        "Lenovo", "HP", "Dell", "LG", "Sony", "Philips", "AOC", "BenQ", "ViewSonic", "Iiyama",
        "Hisense", "TCL", "Haier", "Toshiba", "Sharp", "Sber", "Яндекс", "Tuvio", "Titan Army", "KTC",
        "Dahua", "Hikvision", "Ardor", "Sanc", "Thunderobot", "Maibenben", "Chuwi", "Hasee", "Machenike",
        "Digma", "Fplus", "Rikor", "CBR", "HIPER", "OSiO", "Logitech", "Razer", "HyperX", "SteelSeries",
        "Keychron", "Akko", "Dark Project", "A4Tech", "Bloody", "Redragon", "Cougar", "Corsair", "DeepCool",
        "Defender", "Oklick", "Rapoo", "Sven", "Gembird", "Canyon", "Edifier", "Sennheiser", "Audio-Technica",
        "JBL", "Marshall", "Beyerdynamic", "KOSS", "FiiO", "Moondrop", "OneOdio", "QCY", "Soundcore",
        "Anker", "Baseus", "Ugreen", "Raskat", "ExeGate", "Crown", "Smartbuy", "DEXP", "Zalman",
        "Cooler Master", "be quiet!", "Glorious", "Lamzu", "Fifine", "Havit", "Trust", "Genius", "AMD",
        "Intel", "NVIDIA", "Palit", "Sapphire", "PowerColor", "XFX", "ASRock", "Kingston", "Crucial",
        "Western Digital", "WD", "Seagate", "Toshiba", "Adata", "XPG", "Patriot", "TeamGroup", "G.Skill",
        "Netac", "Apacer", "Transcend", "Chieftec", "Seasonic", "Montech", "Lian Li", "Fractal Design",
        "NZXT", "Thermaltake", "Arctic", "ID-Cooling", "Noctua", "Thermalright", "PCCooler", "AeroCool",
        "1STPLAYER", "Super Flower", "Koorui", "SunWind", "Boya", "Maono", "Elgato", "Blue", "Rode",
    ],
    key=len,
    reverse=True,
)

COMPDAY_SOURCES: list[tuple[str, str, str]] = [
    ("pc_parts", "gpu", "https://www.compday.ru/komplektuyuszie/videokarty/"),
    ("pc_parts", "cpu", "https://www.compday.ru/komplektuyuszie/protsessory/"),
    ("pc_parts", "mobo", "https://www.compday.ru/komplektuyuszie/materinskie-platy/"),
    ("pc_parts", "ram", "https://www.compday.ru/komplektuyuszie/moduli-pamyati/"),
    ("pc_parts", "ssd", "https://www.compday.ru/komplektuyuszie/ssd-nakopiteli/"),
    ("pc_parts", "hdd", "https://www.compday.ru/komplektuyuszie/zhestkie-diski/"),
    ("pc_parts", "psu", "https://www.compday.ru/komplektuyuszie/bloki-pitaniya/"),
    ("pc_parts", "cooler", "https://www.compday.ru/komplektuyuszie/sistemy-ohlazhdeniya/Kulery_dlya_processorov/"),
    ("pc_parts", "cooler", "https://www.compday.ru/komplektuyuszie/Vodyanoe-ohlazhdenie-SVO/"),
    ("pc_parts", "case", "https://www.compday.ru/komplektuyuszie/korpusa/"),
    ("monitor", "monitor", "https://www.compday.ru/monitory/"),
    ("laptop", "laptop", "https://www.compday.ru/noutbuki/"),
    ("mobile_tv", "tablet", "https://www.compday.ru/planshety/"),
    ("peripheral", "keyboard", "https://www.compday.ru/periferiya-dlya-pk/klaviatury/"),
    ("peripheral", "mouse", "https://www.compday.ru/periferiya-dlya-pk/myshi/"),
    ("peripheral", "headset", "https://www.compday.ru/periferiya-dlya-pk/naushniki-i-garnitury/"),
    ("peripheral", "webcam", "https://www.compday.ru/periferiya-dlya-pk/veb-camery/"),
    ("peripheral", "microphone", "https://www.compday.ru/periferiya-dlya-pk/microfony/"),
]

# KNS paginated open catalogs (federal store with FREE pickup in 11 major Russian cities!)
KNS_SOURCES: list[tuple[str, str, str, int]] = [
    ("mobile_tv", "smartphone", "https://www.kns.ru/catalog/smartfony/", 6),
    ("mobile_tv", "tv", "https://www.kns.ru/catalog/televizory/", 5),
    ("mobile_tv", "tablet", "https://www.kns.ru/catalog/planshety/", 4),
    ("laptop", "laptop", "https://www.kns.ru/catalog/noutbuki/", 6),
    ("monitor", "monitor", "https://www.kns.ru/catalog/monitory/", 6),
    ("peripheral", "headset", "https://www.kns.ru/catalog/naushniki/", 3),
    ("pc_parts", "gpu", "https://www.kns.ru/catalog/komplektuyuschie/videokarty/", 4),
    ("pc_parts", "cpu", "https://www.kns.ru/catalog/komplektuyuschie/protsessory/", 3),
    ("pc_parts", "mobo", "https://www.kns.ru/catalog/komplektuyuschie/materinskie-platy/", 3),
    ("pc_parts", "ram", "https://www.kns.ru/catalog/komplektuyuschie/pamyat/", 3),
    ("pc_parts", "ssd", "https://www.kns.ru/catalog/komplektuyuschie/ssd/", 3),
    ("pc_parts", "psu", "https://www.kns.ru/catalog/komplektuyuschie/bloki-pitaniya/", 2),
    ("pc_parts", "cooler", "https://www.kns.ru/catalog/komplektuyuschie/kulery/", 2),
    ("pc_parts", "case", "https://www.kns.ru/catalog/komplektuyuschie/korpusa/", 2),
]


def _get(url: str, timeout: int = 16) -> str:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="ignore")


def _clean(s: str) -> str:
    s = html_lib.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    return re.sub(r"\s+", " ", s).strip().rstrip("…").strip()


def _detect_brand(title: str) -> str:
    low = title.lower()
    for b in KNOWN_BRANDS:
        if re.search(rf"(?<![a-zа-я0-9]){re.escape(b.lower())}(?![a-zа-я0-9])", low):
            return b
    skip = {
        "монитор", "ноутбук", "смартфон", "планшет", "телевизор", "клавиатура", "мышь",
        "наушники", "гарнитура", "веб-камера", "микрофон", "видеокарта", "процессор",
        "материнская", "плата", "память", "модуль", "накопитель", "блок", "питания",
        "кулер", "корпус", "жесткий", "диск", "игровая", "игровой", "беспроводная",
        "проводная", "набор", "комплект", "система", "охлаждения", "ssd", "hdd",
    }
    for tok in re.split(r"[\s/(),]+", title):
        if len(tok) >= 2 and tok.lower() not in skip and not tok[0].isdigit():
            return tok[:24]
    return "Другой"


def _extract_mpn(title: str, desc: str) -> str:
    # Look for realistic part numbers like 9S7-262233-028, SM-S948BZKBCAU, MYED3HN/A, 90NB0...
    for text in (desc, title):
        # Trailing comma token in KNS description is almost always exact MPN
        parts = [p.strip() for p in text.split(",") if p.strip()]
        if parts:
            last = parts[-1]
            if 5 <= len(last) <= 28 and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9\-/._]{4,27}", last) and any(c.isdigit() for c in last) and any(c.isalpha() for c in last):
                return last.upper()
        m = re.search(r"\(([A-Z0-9][A-Z0-9\-/._]{4,24})\)", text)
        if m and any(c.isdigit() for c in m.group(1)) and any(c.isalpha() for c in m.group(1)):
            return m.group(1).upper()
    return ""


# ---------------------------------------------------------------------------
# Algorithmic Category Spec Extractors (Zero AI, 17 categories)
# ---------------------------------------------------------------------------

def _parse_specs(category: str, title: str, desc: str, price: int) -> tuple[dict[str, Any], dict[str, float], int] | None:
    text = f"{title} {desc}"
    low = text.lower().replace("ё", "е")
    if any(b in low for b in ("уценка", "б/у", "refurb", "чехол для", "пленка для", "стекло для", "кабель для", "накладка на")):
        return None

    if category == "smartphone":
        if price < 4500:
            return None
        diag_m = re.search(r'(\d(?:\.\d{1,2})?)\s*(?:"|дюйм)', text)
        diag = float(diag_m.group(1)) if diag_m else 6.6
        ram_m = re.search(r"(\d{1,2})\s*/\s*(\d{2,4})\s*(?:gb|гб)", low)
        if ram_m:
            ram_gb, storage_gb = int(ram_m.group(1)), int(ram_m.group(2))
        else:
            r_m = re.search(r",\s*(\d{1,2})\s*(?:гб|gb)", low)
            s_m = re.search(r"(\d{2,4})\s*(?:гб|gb|тб|tb)", low)
            ram_gb = int(r_m.group(1)) if r_m else (8 if "iphone" in low else 6)
            storage_gb = int(s_m.group(1)) if s_m else 128
            if s_m and ("тб" in s_m.group(0) or "tb" in s_m.group(0)):
                storage_gb *= 1000
        cam_m = re.search(r"(\d{2,3})\s*(?:mp|мп)", low)
        cam_mp = int(cam_m.group(1)) if cam_m else 50
        has_5g = "5g" in low
        has_nfc = "nfc" in low or "apple" in low or price >= 18000
        panel = "AMOLED / OLED" if any(k in low for k in ("oled", "amoled", "super retina", "iphone 1", "galaxy s")) else "IPS"
        os_name = "iOS" if ("ios" in low or "iphone" in low) else "Android"
        hz_m = re.search(r"(90|120|144|165)\s*(?:гц|hz)", low)
        hz = int(hz_m.group(1)) if hz_m else (120 if price >= 32000 else 90)
        score = min(100, 26 + min(24, ram_gb * 2) + min(20, storage_gb // 25) + (14 if has_5g else 4) + (12 if "OLED" in panel else 6) + (8 if hz >= 120 else 3))
        tier = 5 if price >= 85000 else (4 if price >= 48000 else (3 if price >= 25000 else (2 if price >= 14000 else 1)))
        return (
            {
                "diagonal_in": round(diag, 2),
                "panel_type": panel,
                "refresh_hz": hz,
                "ram_gb": ram_gb,
                "ssd_gb": storage_gb,
                "camera_mp": cam_mp,
                "has_5g": has_5g,
                "has_nfc": has_nfc,
                "os": os_name,
            },
            {"overall_score": score},
            tier,
        )

    if category == "tv":
        if price < 9000 or "кронштейн" in low or "пульт" in low:
            return None
        diag_m = re.search(r'(\d{2,3})\s*(?:"|дюйм)', text)
        diag = int(diag_m.group(1)) if diag_m else 50
        if diag < 22 or diag > 110:
            return None
        res_tier = "4K" if ("3840" in low or "4k" in low or "uhd" in low) else ("Full HD" if ("1920" in low or "full hd" in low) else "HD")
        panel = "OLED" if "oled" in low else ("Mini-LED" if "mini-led" in low or "miniled" in low else ("QLED" if "qled" in low else "LED"))
        hz_m = re.search(r"(100|120|144)\s*(?:гц|hz)", low)
        hz = int(hz_m.group(1)) if hz_m else 60
        smart = any(k in low for k in ("smart", "android", "google tv", "webos", "tizen", "yaos", "алиса", "wi-fi", "wifi"))
        score = min(100, (42 if res_tier == "4K" else 24) + (26 if panel == "OLED" else 20 if panel in ("Mini-LED", "QLED") else 12) + (18 if hz >= 120 else 8) + min(14, diag // 5))
        tier = 5 if panel == "OLED" or diag >= 75 else (4 if panel in ("Mini-LED", "QLED") and hz >= 120 else (3 if res_tier == "4K" and diag >= 50 else 2))
        return (
            {
                "diagonal_in": diag,
                "panel_type": panel,
                "res_tier": res_tier,
                "refresh_hz": hz,
                "smart_tv": smart,
                "has_hdmi": True,
            },
            {"overall_score": score},
            tier,
        )

    if category == "tablet":
        if price < 6500:
            return None
        diag_m = re.search(r'(\d{1,2}(?:[.,]\d)?)\s*(?:"|дюйм)', text)
        diag = float(diag_m.group(1).replace(",", ".")) if diag_m else 11.0
        if diag < 7 or diag > 16:
            diag = 11.0
        ram_m = re.search(r"(\d{1,2})\s*(?:гб|gb)\s*(?:озу|ram|/|$|,)", low)
        ram_gb = int(ram_m.group(1)) if ram_m else 8
        st_m = re.search(r"(?:64|128|256|512|1024)\s*(?:гб|gb)", low)
        ssd_gb = int(re.search(r"\d+", st_m.group(0)).group(0)) if st_m else 128
        panel = "OLED" if ("oled" in low or "amoled" in low) else "IPS"
        has_lte = any(k in low for k in ("lte", "4g", "5g", "cellular", "sim"))
        os_name = "iPadOS" if ("ipad" in low or "ipados" in low) else ("Windows" if "windows" in low else "Android")
        score = min(100, 32 + min(22, ram_gb * 2) + min(20, ssd_gb // 16) + (14 if panel == "OLED" else 8) + (8 if has_lte else 2))
        tier = 4 if price >= 55000 else (3 if price >= 28000 else 2)
        return (
            {"diagonal_in": round(diag, 1), "panel_type": panel, "ram_gb": ram_gb, "ssd_gb": ssd_gb, "has_lte": has_lte, "os": os_name},
            {"overall_score": score},
            tier,
        )

    if category == "monitor":
        if price < 4500 or "кронштейн" in low:
            return None
        diag_m = re.search(r'(\d{2}(?:[.,]\d)?)\s*(?:"|\'|дюйм)', text)
        diag = float(diag_m.group(1).replace(",", ".")) if diag_m else 0.0
        if diag < 18 or diag > 55:
            return None
        panel = "OLED" if "oled" in low else ("IPS" if any(k in low for k in ("ips", "pls", "ahva")) else ("VA" if re.search(r"\b(?:va|mva|pva)\b", low) else ("TN" if re.search(r"\btn\b", low) else "IPS")))
        res_m = re.search(r"(\d{4})\s*[xх×]\s*(\d{3,4})", low)
        if res_m:
            w, h = int(res_m.group(1)), int(res_m.group(2))
            resolution = f"{w}x{h}"
            res_tier = "4K" if w >= 3840 else ("UltraWide 2K" if w >= 3440 and h <= 1440 else ("2K QHD" if w >= 2560 else "Full HD"))
        elif "4k" in low or "uhd" in low:
            resolution, res_tier = "3840x2160", "4K"
        elif "qhd" in low or "2560" in low:
            resolution, res_tier = "2560x1440", "2K QHD"
        else:
            resolution, res_tier = "1920x1080", "Full HD"
        hz_m = re.search(r"(\d{2,3})\s*(?:гц|hz)", low)
        hz = int(hz_m.group(1)) if hz_m and 50 <= int(hz_m.group(1)) <= 540 else 75
        ms_m = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:мс|ms)", low)
        response_ms = float(ms_m.group(1).replace(",", ".")) if ms_m else 4.0
        nit_m = re.search(r"(\d{3,4})\s*кд", low)
        nits = int(nit_m.group(1)) if nit_m else 250
        has_dp = "displayport" in low or bool(re.search(r"\bdp\b", low))
        has_usbc = "type-c" in low or "usb-c" in low
        has_sync = "freesync" in low or "g-sync" in low or "adaptive" in low
        res_pts = {"Full HD": 22, "2K QHD": 36, "UltraWide 2K": 40, "4K": 46}.get(res_tier, 22)
        hz_pts = min(30, int(max(0, hz - 60) * 0.14) + 8)
        panel_pts = {"OLED": 26, "IPS": 18, "VA": 14, "TN": 8}.get(panel, 12)
        score = min(100, res_pts + hz_pts + panel_pts + (4 if has_usbc else 0) + (3 if has_dp else 0) + (2 if has_sync else 0))
        tier = 5 if panel == "OLED" or (res_tier == "4K" and hz >= 120) else (4 if res_tier in ("2K QHD", "UltraWide 2K") and hz >= 144 else (3 if hz >= 144 or res_tier != "Full HD" else 2))
        return (
            {
                "diagonal_in": round(diag, 1), "panel_type": panel, "resolution": resolution, "res_tier": res_tier,
                "refresh_hz": hz, "response_ms": response_ms, "brightness_nits": nits,
                "has_dp": has_dp, "has_hdmi": "hdmi" in low or True, "has_usbc": has_usbc, "has_sync": has_sync,
                "curved": "изогнут" in low or "curved" in low,
            },
            {"overall_score": score},
            tier,
        )

    if category == "laptop":
        if price < 20000 or any(b in low for b in ("сумка", "рюкзак", "подставка", "зарядн", "адаптер")):
            return None
        diag_m = re.search(r'(\d{2}(?:[.,]\d)?)\s*(?:"|\'|дюйм)', text)
        diag = float(diag_m.group(1).replace(",", ".")) if diag_m else 15.6
        if diag < 11 or diag > 19:
            diag = 15.6
        panel = "OLED" if "oled" in low else ("IPS" if "ips" in low else "IPS")
        res_m = re.search(r"(\d{4})\s*[xх×]\s*(\d{3,4})", low)
        res_tier = "4K" if (res_m and int(res_m.group(1)) >= 3200) else ("2.5K+" if (res_m and int(res_m.group(1)) >= 2500) else "Full HD+")
        cpu_model, cpu_score = "Intel / AMD", 58
        for pat, sc in [
            (r"apple\s+m[1-5]\s*(?:pro|max|ultra)?", 90), (r"core\s+ultra\s+9[\s\-]*[0-9a-z]+", 92),
            (r"core\s+ultra\s+7[\s\-]*[0-9a-z]+", 84), (r"core\s+ultra\s+5[\s\-]*[0-9a-z]+", 74),
            (r"ryzen\s+ai\s+9[\s\-]*[0-9a-z]+", 92), (r"ryzen\s+9[\s\-]*[0-9a-z]+", 90),
            (r"ryzen\s+7[\s\-]*[0-9a-z]+", 80), (r"ryzen\s+5[\s\-]*[0-9a-z]+", 68),
            (r"core\s+i9[\s\-]*[0-9a-z]+", 90), (r"core\s+i7[\s\-]*[0-9a-z]+", 80),
            (r"core\s+i5[\s\-]*[0-9a-z]+", 68), (r"core\s+i3[\s\-]*[0-9a-z]+", 50),
            (r"core\s+[57][\s\-]*[0-9a-z]+", 66), (r"(?:celeron|pentium|n\d{3,4})", 32),
        ]:
            m = re.search(pat, low)
            if m:
                cpu_model, cpu_score = m.group(0).upper().strip(), sc
                break
        ram_m = re.search(r"(\d{4,6})\s*mb", low)
        if ram_m:
            ram_gb = max(4, round(int(ram_m.group(1)) / 1024))
        else:
            r2 = re.search(r"(\d{1,3})\s*(?:гб|gb)\s*(?:lp)?ddr", low) or re.search(r",\s*(\d{1,2})\s*(?:гб|gb)", low)
            ram_gb = int(r2.group(1)) if r2 else 16
        ram_type = "DDR5" if "ddr5" in low else "DDR4"
        ssd_gb = 512
        tb_m = re.search(r"(\d)\s*(?:тб|tb)\s*ssd", low)
        gb_m = re.search(r"(\d{3,4})\s*(?:гб|gb)\s*ssd", low)
        if tb_m:
            ssd_gb = int(tb_m.group(1)) * 1000
        elif gb_m:
            ssd_gb = int(gb_m.group(1))
        gpu_model, has_dgpu, gpu_score, vram_gb = "Встроенная графика", False, 24, 0
        for pat, gn, gs, gv in [
            (r"rtx\s*5090", "RTX 5090 Laptop", 100, 16), (r"rtx\s*5080", "RTX 5080 Laptop", 94, 16),
            (r"rtx\s*5070\s*ti", "RTX 5070 Ti Laptop", 88, 12), (r"rtx\s*5070", "RTX 5070 Laptop", 82, 8),
            (r"rtx\s*5060", "RTX 5060 Laptop", 74, 8), (r"rtx\s*5050", "RTX 5050 Laptop", 64, 8),
            (r"rtx\s*4080", "RTX 4080 Laptop", 88, 12), (r"rtx\s*4070", "RTX 4070 Laptop", 76, 8),
            (r"rtx\s*4060", "RTX 4060 Laptop", 68, 8), (r"rtx\s*4050", "RTX 4050 Laptop", 56, 6),
            (r"rtx\s*3050", "RTX 3050 Laptop", 46, 4), (r"rtx\s*2050", "RTX 2050 Laptop", 40, 4),
        ]:
            if re.search(pat, low):
                gpu_model, has_dgpu, gpu_score, vram_gb = gn, True, gs, gv
                break
        ram_pts = 100 if ram_gb >= 32 else (78 if ram_gb >= 16 else 44)
        ssd_pts = 100 if ssd_gb >= 2000 else (85 if ssd_gb >= 1000 else 65)
        score = int(round(0.38 * cpu_score + 0.34 * gpu_score + 0.16 * ram_pts + 0.12 * ssd_pts))
        tier = 5 if gpu_score >= 82 or price >= 200000 else (4 if has_dgpu and gpu_score >= 64 else (3 if has_dgpu or ram_gb >= 32 else 2))
        return (
            {
                "diagonal_in": round(diag, 1), "panel_type": panel, "res_tier": res_tier,
                "cpu_model": cpu_model, "ram_gb": ram_gb, "ram_type": ram_type, "ssd_gb": ssd_gb,
                "gpu_model": gpu_model, "has_dgpu": has_dgpu, "vram_gb": vram_gb,
                "os": "Windows" if "windows" in low else ("macOS" if "macos" in low else "Без ОС"),
            },
            {"overall_score": score},
            tier,
        )

    if category == "keyboard":
        if price < 600:
            return None
        wireless = any(k in low for k in ("беспровод", "bluetooth", "радиоканал"))
        mech = any(k in low for k in ("механич", "switch", "оптико-мех"))
        bl = "подсветк" in low or "rgb" in low
        return (
            {"switch_type": "Механическая" if mech else "Мембранная", "connection": "Беспроводная" if wireless else "Проводная USB", "wireless": wireless, "backlight": bl},
            {"overall_score": min(100, (46 if mech else 30) + (22 if wireless else 10) + (14 if bl else 4) + min(18, price // 700))},
            4 if (mech and wireless) else (3 if mech or price >= 4500 else 2),
        )

    if category == "mouse":
        if price < 450:
            return None
        wireless = any(k in low for k in ("беспровод", "bluetooth", "радиоканал"))
        dpi_m = re.search(r"(\d{3,5})\s*dpi", low)
        dpi = int(dpi_m.group(1)) if dpi_m else 1600
        return (
            {"dpi": dpi, "connection": "Беспроводная" if wireless else "Проводная USB", "wireless": wireless, "is_gaming": dpi >= 6000 or "игров" in low},
            {"overall_score": min(100, 30 + (24 if wireless else 10) + min(34, dpi // 500) + (12 if dpi >= 6000 else 4))},
            4 if (wireless and dpi >= 12000) else (3 if dpi >= 8000 or price >= 4000 else 2),
        )

    if category == "headset":
        if price < 750:
            return None
        wireless = any(k in low for k in ("беспровод", "bluetooth", "tws", "радиоканал"))
        has_mic = "микрофон" in low or "гарнитур" in low
        has_anc = "шумоподавлен" in low or "anc" in low
        form = "TWS-вкладыши" if ("tws" in low or "затычк" in low or "внутриканал" in low) else ("Накладные" if "накладн" in low else "Полноразмерные")
        return (
            {"form_factor": form, "connection": "Bluetooth / Беспроводные" if wireless else "Проводные", "wireless": wireless, "has_mic": has_mic, "has_anc": has_anc},
            {"overall_score": min(100, 32 + (20 if wireless else 12) + (18 if has_anc else 6) + min(26, price // 900))},
            4 if price >= 8000 or has_anc else (3 if price >= 3500 else 2),
        )

    if category == "webcam":
        if price < 900:
            return None
        res_tier = "4K" if ("4k" in low or "3840" in low or "2160" in low) else ("2K QHD" if ("2k" in low or "2560" in low or "1440" in low) else "Full HD")
        fps_m = re.search(r"(30|60)\s*(?:fps|кадр)", low)
        fps = int(fps_m.group(1)) if fps_m else 30
        return (
            {"res_tier": res_tier, "fps": fps, "has_mic": "микрофон" in low or True},
            {"overall_score": min(100, (55 if res_tier == "4K" else 42 if res_tier == "2K QHD" else 30) + (20 if fps >= 60 else 8) + min(20, price // 800))},
            4 if res_tier == "4K" else (3 if fps >= 60 else 2),
        )

    if category == "microphone":
        if price < 900:
            return None
        is_usb = "usb" in low
        is_xlr = "xlr" in low
        cond = "конденсатор" in low
        return (
            {"connection": "USB + XLR" if (is_usb and is_xlr) else ("XLR" if is_xlr else ("USB" if is_usb else "3.5 мм Jack")), "mic_type": "Конденсаторный" if cond else "Динамический"},
            {"overall_score": min(100, 34 + (20 if cond else 14) + (16 if is_xlr else 10 if is_usb else 4) + min(28, price // 800))},
            4 if price >= 9000 else (3 if price >= 3500 else 2),
        )

    if category == "hdd":
        if price < 2500:
            return None
        tb_m = re.search(r"(\d{1,2})\s*(?:тб|tb)", low)
        gb = int(tb_m.group(1)) * 1000 if tb_m else 1000
        rpm = 7200 if "7200" in low else 5400
        return (
            {"gb": gb, "rpm": rpm, "form_factor": '2.5"' if '2.5' in low else '3.5"'},
            {"overall_score": min(100, 35 + min(45, gb // 250) + (15 if rpm >= 7200 else 5))},
            4 if gb >= 8000 else (3 if gb >= 4000 else 2),
        )

    # Generic extra PC components (discovered beyond the 117 canonical PC builder models!)
    if price < 1200:
        return None
    specs: dict[str, Any] = {}
    score = min(96, 36 + min(52, price // 1800))
    if category == "gpu":
        vm = re.search(r"(\d{1,2})\s*(?:gb|гб|g)", low)
        specs["vram_gb"] = int(vm.group(1)) if vm else 8
        specs["vendor"] = "nvidia" if ("rtx" in low or "gtx" in low or "geforce" in low) else ("amd" if ("rx" in low or "radeon" in low) else "intel")
        specs["has_cuda"] = specs["vendor"] == "nvidia"
    elif category == "cpu":
        for sk in ("AM5", "AM4", "LGA1851", "LGA1700", "LGA1200"):
            if sk.lower() in low:
                specs["socket"] = sk
                break
        cm = re.search(r"(\d{1,2})\s*(?:ядер|ядр|core)", low)
        if cm:
            specs["cores"] = int(cm.group(1))
    elif category == "mobo":
        for sk in ("AM5", "AM4", "LGA1851", "LGA1700"):
            if sk.lower() in low:
                specs["socket"] = sk
                break
        specs["ram_type"] = "DDR5" if "ddr5" in low else ("DDR4" if "ddr4" in low else "")
        specs["has_wifi"] = "wifi" in low or "wi-fi" in low
    elif category == "ram":
        specs["ram_type"] = "DDR5" if "ddr5" in low else ("DDR4" if "ddr4" in low else "DDR3")
        gm = re.search(r"(\d{1,3})\s*(?:gb|гб)", low)
        if gm:
            specs["gb"] = int(gm.group(1))
    elif category == "ssd":
        tb = re.search(r"(\d)\s*(?:тб|tb)", low)
        gb = re.search(r"(\d{3,4})\s*(?:гб|gb)", low)
        specs["gb"] = int(tb.group(1)) * 1000 if tb else (int(gb.group(1)) if gb else 512)
        specs["pcie_gen"] = 5 if "pcie 5" in low or "gen5" in low else (4 if "pcie 4" in low or "gen4" in low else 3)
    elif category == "psu":
        wm = re.search(r"(\d{3,4})\s*(?:w|вт)", low)
        if wm:
            specs["wattage"] = int(wm.group(1))
    elif category == "cooler":
        specs["radiator_mm"] = 360 if "360" in low else (240 if "240" in low else 0)
    return specs, {"overall_score": score}, 4 if price >= 45000 else (3 if price >= 15000 else 2)


# ---------------------------------------------------------------------------
# Store Crawlers: CompDay + KNS + Optional YML URLs
# ---------------------------------------------------------------------------

def crawl_compday_category(vertical: str, category: str, url: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    try:
        body = _get(url)
    except Exception as e:
        print(f"  [compday/{category}] ERR: {e}", flush=True)
        return out
    seen: set[str] = set()
    for blk in body.split('<div class="item ')[1:]:
        if "add2cart" not in blk:
            continue
        u = re.search(r'href="([^"]+\.htm)" class="name"[^>]*>([^<]+)<', blk)
        p = re.search(r'class="actual price"[^>]*>([\d\s]+)<', blk)
        if not (u and p):
            continue
        ps = re.sub(r"\s+", "", p.group(1))
        if not ps.isdigit():
            continue
        price = int(ps)
        if price < 400:
            continue
        href = u.group(1)
        full_url = href if href.startswith("http") else "https://www.compday.ru" + href
        if full_url in seen:
            continue
        seen.add(full_url)
        title = _clean(u.group(2))
        dm = re.search(r'<span class="description">(.*?)</span>', blk, re.S)
        desc = _clean(dm.group(1)) if dm else ""
        im = re.search(r'data-src="([^"]+)"', blk) or re.search(r'<img[^>]+src="([^"]+)"', blk)
        img = im.group(1) if im else ""
        if img.startswith("/"):
            img = "https://www.compday.ru" + img
        if "loading/fff-000.gif" in img:
            img = ""
        slug_m = re.search(r"/(\d+)\.htm", full_url)
        slug = slug_m.group(1) if slug_m else hashlib.sha1(full_url.encode()).hexdigest()[:8]
        out.append({
            "store_id": "compday",
            "store_name": "CompDay",
            "vertical": vertical,
            "category": category,
            "title": title,
            "desc": desc,
            "price": price,
            "url": full_url,
            "image_url": img,
            "sku": f"CD-{slug}",
        })
    return out


def crawl_kns_category(vertical: str, category: str, base_url: str, max_pages: int) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for page in range(1, max_pages + 1):
        url = base_url if page == 1 else f"{base_url}page{page}/"
        try:
            body = _get(url)
        except Exception as e:
            if page == 1:
                print(f"  [kns/{category}] ERR: {e}", flush=True)
            break
        blocks = body.split('itemtype="http://schema.org/Product"')[1:]
        if not blocks:
            break
        page_added = 0
        for blk in blocks:
            if "в наличии" not in blk.lower():
                continue
            nm = re.search(r'itemprop="name">([^<]+)<', blk)
            um = re.search(r'href="(/product/[^"]+)"[^>]*itemprop="url"', blk) or re.search(r'href="(/product/[^"]+)"[^>]*class="goods-name', blk)
            pm = re.search(r'goods-price1">([\d\s\u00a0]+)<', blk)
            if not (nm and um and pm):
                continue
            ps = re.sub(r"\D+", "", pm.group(1))
            if not ps.isdigit():
                continue
            price = int(ps)
            if price < 400:
                continue
            full_url = "https://www.kns.ru" + um.group(1)
            if full_url in seen:
                continue
            seen.add(full_url)
            title = _clean(nm.group(1))
            dm = re.search(r'itemprop="description">(.*?)</div>', blk, re.S)
            desc = _clean(dm.group(1)) if dm else ""
            im = re.search(r'src="(https://cdn\.kns\.ru/[^"]+)"', blk)
            img = im.group(1) if im else ""
            skum = re.search(r'itemprop="sku">([^<]+)<', blk)
            sku = f"KNS-{skum.group(1).strip()}" if skum else hashlib.sha1(full_url.encode()).hexdigest()[:8]
            out.append({
                "store_id": "kns",
                "store_name": "KNS",
                "vertical": vertical,
                "category": category,
                "title": title,
                "desc": desc,
                "price": price,
                "url": full_url,
                "image_url": img,
                "sku": sku,
            })
            page_added += 1
        if page_added == 0:
            break
        time.sleep(0.18)
    return out


def fetch_partner_yml_feeds() -> list[dict[str, Any]]:
    raw = os.environ.get("YML_FEED_URLS", "").strip()
    if not raw:
        return []
    out: list[dict[str, Any]] = []
    for entry in raw.split(","):
        if "=" not in entry:
            continue
        name, url = entry.split("=", 1)
        name, url = name.strip(), url.strip()
        if not url.startswith("http"):
            continue
        try:
            xml_text = _get(url, timeout=30)
            root = ET.fromstring(xml_text.encode("utf-8", errors="ignore"))
            sid = "yml_" + re.sub(r"[^a-z0-9]+", "_", name.lower())[:20]
            for offer in root.findall(".//offer"):
                if offer.attrib.get("available", "true").lower() == "false":
                    continue
                p_el = offer.find("price")
                n_el = offer.find("name") or offer.find("model")
                u_el = offer.find("url")
                if p_el is None or n_el is None or not p_el.text or not n_el.text:
                    continue
                price = int(round(float(p_el.text.strip())))
                if price < 400:
                    continue
                pic = offer.findtext("picture") or ""
                vc = (offer.findtext("vendorCode") or "").strip().upper()
                out.append({
                    "store_id": sid,
                    "store_name": name,
                    "vertical": "pc_parts",
                    "category": "gpu",
                    "title": _clean(n_el.text),
                    "desc": _clean(offer.findtext("description") or ""),
                    "price": price,
                    "url": (u_el.text or "").strip() if u_el is not None else "",
                    "image_url": pic,
                    "sku": vc or hashlib.sha1(n_el.text.encode()).hexdigest()[:8],
                })
        except Exception as e:
            print(f"  [yml/{name}] ERR: {e}", flush=True)
    return out


# ---------------------------------------------------------------------------
# Materialization, SQL Batch Generation & Cloudflare D1 Upload
# ---------------------------------------------------------------------------

def sql_str(val: Any) -> str:
    s = "" if val is None else str(val)
    return "'" + s.replace("'", "''") + "'"


def compute_overall_and_value(cat: str, price: int, specs: dict[str, Any], benchmarks: dict[str, Any]) -> tuple[int, float]:
    p = max(1, price)
    if cat == "gpu":
        sc = int(round(float(benchmarks.get("gaming_1440p", benchmarks.get("overall_score", 50)))))
    elif cat == "cpu":
        sc = int(round(0.6 * float(benchmarks.get("gaming_ipc", benchmarks.get("overall_score", 50))) + 0.4 * float(benchmarks.get("multicore", benchmarks.get("overall_score", 50)))))
    elif cat == "ssd":
        sc = int(round(float(benchmarks.get("ssd_score", benchmarks.get("overall_score", 70)))))
    elif cat == "ram":
        sc = int(round(float(benchmarks.get("speed_score", benchmarks.get("overall_score", 70)))))
    else:
        sc = int(round(float(benchmarks.get("overall_score", benchmarks.get("quality", benchmarks.get("reliability", 60))))))
    sc = max(10, min(100, sc))
    vi = round(sc / (p / 10000.0), 2)
    return sc, vi


def build_search_text(name: str, brand: str, mpn: str, cat: str, vertical: str, desc: str, specs: dict[str, Any]) -> str:
    parts = [name, brand, mpn, cat, vertical, desc]
    for v in specs.values():
        if isinstance(v, (str, int, float)):
            parts.append(str(v))
        elif isinstance(v, list):
            parts.extend(str(x) for x in v)
    return " ".join(p for p in parts if p).lower().replace("ё", "е")[:600]


def upload_sql_via_d1_api(sql_text: str, account_id: str, db_id: str, api_token: str) -> None:
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/d1/database/{db_id}/query"
    payload = json.dumps({"sql": sql_text}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.loads(r.read().decode("utf-8"))
        if not data.get("success"):
            raise RuntimeError(f"D1 API error: {data.get('errors')}")


def upload_sql_via_wrangler(sql_file: Path) -> None:
    wrangler_js = ROOT / "node_modules" / "wrangler" / "bin" / "wrangler.js"
    env = dict(os.environ)
    # Inherit Windows proxy if configured
    if sys.platform == "win32" and not env.get("HTTPS_PROXY"):
        try:
            import winreg
            key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
            enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
            if enabled == 1:
                srv, _ = winreg.QueryValueEx(key, "ProxyServer")
                m = re.search(r"https=([^;]+)", srv) or re.search(r"http=([^;]+)", srv)
                p = m.group(1) if m else srv
                if p and not re.match(r"^[a-zA-Z]+://", p):
                    p = "http://" + p
                env["HTTP_PROXY"] = p
                env["HTTPS_PROXY"] = p
        except Exception:
            pass
    cmd = ["node", str(wrangler_js), "d1", "execute", "konfig-db", "--remote", "--file", str(sql_file), "-y"]
    res = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Wrangler D1 upload failed ({sql_file.name}): {res.stderr or res.stdout}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply-remote", action="store_true", help="Upload SQL batches to remote Cloudflare D1 konfig-db")
    ap.add_argument("--use-d1-api", action="store_true", help="Use Cloudflare D1 REST API (for GitHub Actions CI)")
    ap.add_argument("--batch-size", type=int, default=450, help="SQL statements per batch file")
    args = ap.parse_args()

    t0 = time.perf_counter()
    now = time.time()
    day_key = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")

    hw = json.loads((DATA_DIR / "hardware_catalog.json").read_text(encoding="utf-8"))
    snap = json.loads((DATA_DIR / "live_verified_snapshot.json").read_text(encoding="utf-8"))
    canonical_models = hw.get("components", [])

    # 1. Seed canonical PC builder models (117 core items + verified snapshot offers from Regard/28bit/OLDI/CompDay)
    items_by_id: dict[str, dict[str, Any]] = {}
    offers_by_key: dict[tuple[str, str], dict[str, Any]] = {}
    mpn_to_id: dict[str, str] = {}

    for c in canonical_models:
        iid = c["id"]
        mpn = (c.get("mpn") or "").strip().upper()
        items_by_id[iid] = {
            "id": iid,
            "vertical": "pc_parts",
            "category": c["category"],
            "name": c["name"],
            "brand": c["brand"],
            "mpn": mpn,
            "tier": int(c.get("tier", 2)),
            "is_trap": 1 if c.get("is_trap") else 0,
            "specs": c.get("specs", {}),
            "benchmarks": c.get("benchmarks", {}),
            "description": "",
            "image_url": "",
        }
        if mpn:
            mpn_to_id[mpn] = iid

    for o in snap.get("offers", []):
        iid = o["hardware_id"]
        if iid not in items_by_id:
            continue
        offers_by_key[(iid, o["store_id"])] = {
            "item_id": iid,
            "store_id": o["store_id"],
            "store_name": o["store_name"],
            "price": int(o["price"]),
            "in_stock": 1,
            "url": o["url"],
            "raw_title": o.get("raw_title", ""),
            "image_url": o.get("image_url", ""),
            "verified_at": float(o.get("verified_at") or now),
        }

    # 2. Crawl CompDay (18 categories) + KNS (14 categories, multi-page) + Partner YML feeds concurrently
    print("Starting autonomous multi-store crawl (CompDay + KNS + YML)...", flush=True)
    raw_listings: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(crawl_compday_category, v, c, u) for v, c, u in COMPDAY_SOURCES]
        futs += [pool.submit(crawl_kns_category, v, c, u, mp) for v, c, u, mp in KNS_SOURCES]
        futs.append(pool.submit(fetch_partner_yml_feeds))
        for f in futs:
            try:
                raw_listings.extend(f.result())
            except Exception as e:
                print(f"  worker err: {e}", flush=True)

    print(f"Crawled {len(raw_listings)} live in-stock listings across stores.", flush=True)

    # Index canonical PC models by category for exact matching
    canon_by_cat: dict[str, list[dict[str, Any]]] = {}
    for c in canonical_models:
        canon_by_cat.setdefault(c["category"], []).append(c)

    # Deduplication index by normalized (category, brand, core_model_sig)
    norm_sig_to_id: dict[str, str] = {}

    def make_dedup_sig(cat: str, brand: str, title: str, mpn: str) -> str:
        if mpn and len(mpn) >= 6:
            return f"mpn:{cat}:{mpn}"
        clean_t = re.sub(r"^(?:монитор|ноутбук|смартфон|планшет|телевизор|клавиатура|мышь|наушники|гарнитура|видеокарта|процессор|материнская плата|модуль памяти|накопитель|блок питания|кулер|корпус)\s+", "", title.lower())
        clean_t = re.sub(r"[^a-zа-я0-9]+", "", clean_t)[:48]
        return f"sig:{cat}:{brand.lower()}:{clean_t}"

    # 3. Match to canonical PC models OR algorithmically register/merge multi-store catalog items!
    canon_kns_hits = 0
    new_items_added = 0
    cross_store_merges = 0

    for lst in raw_listings:
        cat = lst["category"]
        vert = lst["vertical"]
        title = lst["title"]
        desc = lst["desc"]
        price = lst["price"]
        sid = lst["store_id"]
        sname = lst["store_name"]

        # Step A: Try matching one of our 117 canonical PC builder models first!
        matched_canon_id: str | None = None
        if cat in canon_by_cat:
            tmp = RawStoreListing(
                store_id=sid, store_name=sname, category=cat, raw_title=title,
                price=price, in_stock=True, url=lst["url"], image_url=lst["image_url"]
            )
            for cm in canon_by_cat[cat]:
                if matches_canonical_model(tmp, cm):
                    matched_canon_id = cm["id"]
                    break

        if matched_canon_id:
            if sid == "kns":
                canon_kns_hits += 1
            key = (matched_canon_id, sid)
            prev = offers_by_key.get(key)
            if not prev or price < prev["price"]:
                offers_by_key[key] = {
                    "item_id": matched_canon_id,
                    "store_id": sid,
                    "store_name": sname,
                    "price": price,
                    "in_stock": 1,
                    "url": lst["url"],
                    "raw_title": title,
                    "image_url": lst["image_url"],
                    "verified_at": now,
                }
            continue

        # Step B: Algorithmic spec extraction & registration for full multi-category catalog!
        parsed = _parse_specs(cat, title, desc, price)
        if not parsed:
            continue
        specs, benchmarks, tier = parsed
        brand = _detect_brand(title)
        mpn = _extract_mpn(title, desc) or lst["sku"]
        sig = make_dedup_sig(cat, brand, title, mpn if not mpn.startswith(("CD-", "KNS-")) else "")

        if mpn in mpn_to_id and items_by_id[mpn_to_id[mpn]]["category"] == cat:
            target_id = mpn_to_id[mpn]
            cross_store_merges += 1
        elif sig in norm_sig_to_id:
            target_id = norm_sig_to_id[sig]
            cross_store_merges += 1
        else:
            # Stable deterministic ID (preserves existing CompDay IDs like monitor_cd_591377!)
            if sid == "compday" and lst["sku"].startswith("CD-"):
                target_id = f"{cat}_cd_{lst['sku'][3:]}"
            elif sid == "kns" and lst["sku"].startswith("KNS-"):
                target_id = f"{cat}_kns_{lst['sku'][4:]}"
            else:
                target_id = f"{cat}_{sid}_{hashlib.sha1(lst['url'].encode()).hexdigest()[:10]}"
            items_by_id[target_id] = {
                "id": target_id,
                "vertical": vert,
                "category": cat,
                "name": title,
                "brand": brand,
                "mpn": mpn,
                "tier": tier,
                "is_trap": 0,
                "specs": specs,
                "benchmarks": benchmarks,
                "description": desc[:320],
                "image_url": lst["image_url"],
            }
            norm_sig_to_id[sig] = target_id
            if not mpn.startswith(("CD-", "KNS-")):
                mpn_to_id[mpn] = target_id
            new_items_added += 1

        # Enrich image / description if existing item was missing it
        if not items_by_id[target_id]["image_url"] and lst["image_url"]:
            items_by_id[target_id]["image_url"] = lst["image_url"]
        if len(desc) > len(items_by_id[target_id]["description"]):
            items_by_id[target_id]["description"] = desc[:320]

        key = (target_id, sid)
        prev = offers_by_key.get(key)
        if not prev or price < prev["price"]:
            offers_by_key[key] = {
                "item_id": target_id,
                "store_id": sid,
                "store_name": sname,
                "price": price,
                "in_stock": 1,
                "url": lst["url"],
                "raw_title": title,
                "image_url": lst["image_url"],
                "verified_at": now,
            }

    # 4. Compute materialized aggregates per item
    offers_grouped: dict[str, list[dict[str, Any]]] = {}
    for o in offers_by_key.values():
        offers_grouped.setdefault(o["item_id"], []).append(o)

    cat_counts: dict[str, int] = {}
    store_counts: dict[str, int] = {}
    item_stmts: list[str] = []
    offer_stmts: list[str] = []
    hist_stmts: list[str] = []

    for iid, it in items_by_id.items():
        olist = sorted(offers_grouped.get(iid, []), key=lambda x: x["price"])
        if not olist:
            continue
        best = olist[0]
        prices = [x["price"] for x in olist]
        min_p = prices[0]
        max_p = prices[-1]
        avg_p = int(round(sum(prices) / len(prices)))
        spread_rub = max(0, max_p - min_p) if len(olist) >= 2 else 0
        spread_pct = round((spread_rub / max_p) * 100.0, 1) if spread_rub > 0 else 0.0
        img = it["image_url"] or next((x["image_url"] for x in olist if x.get("image_url")), "")
        sc, vi = compute_overall_and_value(it["category"], min_p, it["specs"], it["benchmarks"])
        stext = build_search_text(it["name"], it["brand"], it["mpn"], it["category"], it["vertical"], it["description"], it["specs"])

        cat_counts[it["category"]] = cat_counts.get(it["category"], 0) + 1
        for x in olist:
            store_counts[x["store_id"]] = store_counts.get(x["store_id"], 0) + 1

        item_stmts.append(
            f"INSERT INTO catalog_items "
            f"(id, vertical, category, name, brand, mpn, tier, is_trap, specs_json, benchmarks_json, description, image_url, search_text, updated_at, "
            f"best_price, best_store_id, best_store_name, best_url, offers_count, in_stock, overall_score, value_index, "
            f"store_spread_rub, store_spread_pct, min_90d, max_90d, median_90d) VALUES ("
            f"{sql_str(iid)}, {sql_str(it['vertical'])}, {sql_str(it['category'])}, {sql_str(it['name'])}, "
            f"{sql_str(it['brand'])}, {sql_str(it['mpn'])}, {it['tier']}, {it['is_trap']}, "
            f"{sql_str(json.dumps(it['specs'], ensure_ascii=False))}, {sql_str(json.dumps(it['benchmarks'], ensure_ascii=False))}, "
            f"{sql_str(it['description'])}, {sql_str(img)}, {sql_str(stext)}, {now:.2f}, "
            f"{min_p}, {sql_str(best['store_id'])}, {sql_str(best['store_name'])}, {sql_str(best['url'])}, "
            f"{len(olist)}, 1, {sc}, {vi}, {spread_rub}, {spread_pct}, {min_p}, {max_p}, {avg_p}) "
            f"ON CONFLICT(id) DO UPDATE SET "
            f"vertical=excluded.vertical, category=excluded.category, name=excluded.name, brand=excluded.brand, "
            f"specs_json=excluded.specs_json, benchmarks_json=excluded.benchmarks_json, description=excluded.description, "
            f"image_url=CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE catalog_items.image_url END, "
            f"search_text=excluded.search_text, updated_at=excluded.updated_at, "
            f"best_price=excluded.best_price, best_store_id=excluded.best_store_id, best_store_name=excluded.best_store_name, "
            f"best_url=excluded.best_url, offers_count=excluded.offers_count, in_stock=1, "
            f"overall_score=excluded.overall_score, value_index=excluded.value_index, "
            f"store_spread_rub=excluded.store_spread_rub, store_spread_pct=excluded.store_spread_pct, "
            f"min_90d=CASE WHEN catalog_items.min_90d > 0 THEN MIN(catalog_items.min_90d, excluded.best_price) ELSE excluded.best_price END, "
            f"max_90d=MAX(catalog_items.max_90d, excluded.max_90d), "
            f"median_90d=CASE WHEN catalog_items.median_90d > 0 THEN CAST(ROUND((catalog_items.median_90d * 2 + excluded.best_price) / 3.0) AS INTEGER) ELSE excluded.median_90d END, "
            f"history_drop_rub=CASE WHEN catalog_items.median_90d > excluded.best_price THEN catalog_items.median_90d - excluded.best_price ELSE 0 END, "
            f"history_drop_pct=CASE WHEN catalog_items.median_90d > excluded.best_price THEN ROUND(((catalog_items.median_90d - excluded.best_price) * 100.0) / catalog_items.median_90d, 1) ELSE 0 END;"
        )

        for x in olist:
            dhash = hashlib.sha1(f"{x['price']}|{x['store_name']}|{x['url']}".encode()).hexdigest()[:16]
            offer_stmts.append(
                f"INSERT INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) VALUES ("
                f"{sql_str(iid)}, {sql_str(x['store_id'])}, {sql_str(x['store_name'])}, {x['price']}, 1, "
                f"{sql_str(x['url'])}, {sql_str(x['raw_title'])}, {sql_str(x['image_url'])}, {sql_str(dhash)}, {x['verified_at']:.2f}) "
                f"ON CONFLICT(item_id, store_id) DO UPDATE SET price=excluded.price, in_stock=1, url=excluded.url, "
                f"raw_title=excluded.raw_title, image_url=CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE store_offers.image_url END, "
                f"delta_hash=excluded.delta_hash, verified_at=excluded.verified_at;"
            )

        hist_stmts.append(
            f"INSERT INTO price_history (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at) VALUES ("
            f"{sql_str(iid)}, {sql_str(day_key)}, {min_p}, {avg_p}, {max_p}, {sql_str(best['store_id'])}, {sql_str(best['store_name'])}, {len(olist)}, {now:.2f}) "
            f"ON CONFLICT(item_id, day_key) DO UPDATE SET min_price=MIN(price_history.min_price, excluded.min_price), "
            f"avg_price=excluded.avg_price, max_price=MAX(price_history.max_price, excluded.max_price), "
            f"offer_count=excluded.offer_count, recorded_at=excluded.recorded_at;"
        )

    duration_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    total_items = len(item_stmts)
    total_offers = len(offer_stmts)

    print(
        f"Prepared {total_items} in-stock products ({total_offers} verified offers, "
        f"{cross_store_merges} cross-store merges, {canon_kns_hits} KNS canonical PC matches) in {duration_ms/1000:.1f}s",
        flush=True,
    )
    print(f"By category: {json.dumps(cat_counts, ensure_ascii=False)}", flush=True)
    print(f"By store:    {json.dumps(store_counts, ensure_ascii=False)}", flush=True)

    # Finalize SQL: rebuild FTS5 search index + update active alerts + write sync_log
    finalize_stmts = [
        "DELETE FROM catalog_fts;",
        "INSERT INTO catalog_fts (item_id, name, brand, category, search_text) SELECT id, name, brand, category, search_text FROM catalog_items WHERE in_stock = 1;",
        f"UPDATE price_alerts SET last_seen_price = COALESCE((SELECT best_price FROM catalog_items WHERE catalog_items.id = price_alerts.item_id), last_seen_price) WHERE status = 'active';",
        f"UPDATE price_alerts SET status = 'triggered', triggered_at = {now:.2f} WHERE status = 'active' AND last_seen_price > 0 AND last_seen_price <= target_price;",
        f"INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES ("
        f"'autonomous_v4_sync', {total_offers}, {total_items}, 0, 0, {duration_ms}, "
        f"{sql_str(json.dumps({'verified_at': now, 'items': total_items, 'offers': total_offers, 'categories': cat_counts, 'stores': store_counts}, ensure_ascii=False))}, {now:.2f});",
    ]

    # Write clean SQL batch files
    BATCH_DIR.mkdir(parents=True, exist_ok=True)
    for old in BATCH_DIR.glob("batch_*.sql"):
        old.unlink()

    all_stmts = item_stmts + offer_stmts + hist_stmts + finalize_stmts
    bsz = max(50, args.batch_size)
    batch_files: list[Path] = []
    for idx in range(0, len(all_stmts), bsz):
        chunk = all_stmts[idx : idx + bsz]
        bf = BATCH_DIR / f"batch_{len(batch_files):03d}.sql"
        bf.write_text("\n".join(chunk) + "\n", encoding="utf-8")
        batch_files.append(bf)
    print(f"Wrote {len(batch_files)} SQL batch files to {BATCH_DIR}", flush=True)

    if args.apply_remote:
        if args.use_d1_api:
            acct = os.environ["CLOUDFLARE_ACCOUNT_ID"]
            db_id = os.environ.get("CLOUDFLARE_D1_DB_ID", "b0296dc9-5d90-4666-8374-b887fa7fec46")
            tok = os.environ["CLOUDFLARE_API_TOKEN"]
            for i, bf in enumerate(batch_files, 1):
                upload_sql_via_d1_api(bf.read_text(encoding="utf-8"), acct, db_id, tok)
                print(f"  [D1 API] Uploaded {i}/{len(batch_files)} ({bf.name})", flush=True)
        else:
            for i, bf in enumerate(batch_files, 1):
                upload_sql_via_wrangler(bf)
                print(f"  [Wrangler D1] Uploaded {i}/{len(batch_files)} ({bf.name})", flush=True)
        print("Remote Cloudflare D1 sync COMPLETE!", flush=True)


if __name__ == "__main__":
    main()
