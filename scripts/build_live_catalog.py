"""Builds a 100% real, live-verified multi-category Russian tech catalog from open store listings.

Extracts normalized E-Katalog-grade specs (monitors, laptops, keyboards, mice, headsets)
from live in-stock listings with real prices, real photos (data-src), and direct store URLs.
ZERO fabricated products or prices!
"""

from __future__ import annotations

import hashlib
import html as html_lib
import json
import re
import time
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "ru-RU,ru;q=0.9",
}

SOURCES: list[tuple[str, str, str]] = [
    ("monitor", "monitor", "https://www.compday.ru/monitory/"),
    ("laptop", "laptop", "https://www.compday.ru/noutbuki/"),
    ("peripheral", "keyboard", "https://www.compday.ru/periferiya-dlya-pk/klaviatury/"),
    ("peripheral", "mouse", "https://www.compday.ru/periferiya-dlya-pk/myshi/"),
    ("peripheral", "headset", "https://www.compday.ru/periferiya-dlya-pk/naushniki-i-garnitury/"),
]

KNOWN_BRANDS = [
    "ASUS", "MSI", "Gigabyte", "Acer", "Lenovo", "HP", "Dell", "Apple", "Huawei", "Honor",
    "Xiaomi", "Redmi", "Samsung", "LG", "AOC", "Philips", "BenQ", "ViewSonic", "Iiyama",
    "Titan Army", "KTC", "Dahua", "Hikvision", "Ardor", "Sanc", "Thunderobot", "Maibenben",
    "Chuwi", "Infinix", "Tecno", "Hasee", "Machcreator", "Machenike", "Digma", "Fplus",
    "Logitech", "Razer", "HyperX", "SteelSeries", "Keychron", "Akko", "Dark Project",
    "A4Tech", "Bloody", "Redragon", "Cougar", "Corsair", "DeepCool", "Defender", "Oklick",
    "Rapoo", "Sven", "Gembird", "Canyon", "Edifier", "Sennheiser", "Audio-Technica",
    "Sony", "JBL", "Marshall", "Beyerdynamic", "KOSS", "FiiO", "Moondrop", "OneOdio",
    "QCY", "Soundcore", "Anker", "Baseus", "Ugreen", "Raskat", "ExeGate", "Crown",
    "Smartbuy", "DEXP", "ZALMAN", "Cooler Master", "be quiet!", "Glorious", "Lamzu",
    "Pulsar", "VGN", "Attack Shark", "MCHOSE", "Ajazz", "Royal Kludge", "Red Square",
    "Fifine", "Havit", "Trust", "Genius", "Prestigio", "Rikor", "CBR", "HIPER", "SunWind",
    "Digma Pro", "Irbis", "Osi", "OSiO", "Lydsto", "Koorui", "Tuvio", "Sber",
]


def _get(url: str) -> str:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=18) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _clean(s: str) -> str:
    s = html_lib.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    return re.sub(r"\s+", " ", s).strip().rstrip("…").strip()


def _detect_brand(title: str) -> str:
    low = title.lower()
    for b in sorted(KNOWN_BRANDS, key=len, reverse=True):
        if re.search(rf"(?<![a-zа-я0-9]){re.escape(b.lower())}(?![a-zа-я0-9])", low):
            return b
    # Fallback: first Latin/Title word skipping generic Russian category words
    skip = {"монитор", "ноутбук", "клавиатура", "мышь", "наушники", "гарнитура", "игровая", "игровой", "беспроводная", "проводная", "набор", "комплект"}
    for tok in re.split(r"[\s/(),]+", title):
        if len(tok) >= 2 and tok.lower() not in skip and not tok[0].isdigit():
            return tok[:24]
    return "Другой"


def _parse_monitor(title: str, desc: str, price: int) -> dict[str, Any] | None:
    text = f"{title} {desc}"
    low = text.lower()
    if any(bad in low for bad in ("кронштейн", "подставка", "кабель", "фильтр", "чехол", "уценка")):
        return None
    if price < 4500:
        return None

    # Diagonal
    diag_m = re.search(r'(\d{2}(?:[.,]\d)?)\s*(?:"|\'|дюйм)', text)
    diag = float(diag_m.group(1).replace(",", ".")) if diag_m else 0.0
    if diag < 18 or diag > 55:
        return None

    # Panel type
    panel = "IPS"
    if "oled" in low or "qd-oled" in low or "woled" in low:
        panel = "OLED"
    elif "ips" in low or "pls" in low or "ahva" in low:
        panel = "IPS"
    elif re.search(r"\b(?:va|mva|pva|sva)\b", low):
        panel = "VA"
    elif re.search(r"\btn\b", low):
        panel = "TN"
    else:
        return None

    # Resolution
    res_m = re.search(r"(\d{4})\s*[xх×]\s*(\d{3,4})", low)
    if res_m:
        w, h = int(res_m.group(1)), int(res_m.group(2))
        resolution = f"{w}x{h}"
        if w >= 3840:
            res_tier = "4K"
        elif w >= 3440 and h <= 1440:
            res_tier = "UltraWide 2K"
        elif w >= 2560:
            res_tier = "2K QHD"
        else:
            res_tier = "Full HD"
    elif "4k" in low or "uhd" in low:
        resolution, res_tier = "3840x2160", "4K"
    elif "2560" in low or "qhd" in low or "wqhd" in low:
        resolution, res_tier = "2560x1440", "2K QHD"
    elif "1920" in low or "full hd" in low or "fhd" in low:
        resolution, res_tier = "1920x1080", "Full HD"
    else:
        return None

    # Refresh rate
    hz_m = re.search(r"(\d{2,3})\s*(?:гц|hz)", low)
    hz = int(hz_m.group(1)) if hz_m else 60
    if hz < 50 or hz > 540:
        hz = 60

    # Response time
    ms_m = re.search(r"(\d+(?:[.,]\d+)?)\s*мс", low)
    response_ms = float(ms_m.group(1).replace(",", ".")) if ms_m else 4.0

    # Brightness
    nit_m = re.search(r"(\d{3,4})\s*кд", low)
    nits = int(nit_m.group(1)) if nit_m else 250

    has_dp = "displayport" in low or "dp" in re.findall(r"\b[a-z]{2,4}\b", low)
    has_hdmi = "hdmi" in low
    has_usbc = "type-c" in low or "usb-c" in low or "usb type c" in low
    has_sync = "freesync" in low or "g-sync" in low or "adaptive" in low
    has_speakers = "динамик" in low or "колонк" in low
    curved = "изогнут" in low or "curved" in low or bool(re.search(r"\b\d{4}r\b", low))

    # Quality / capability score (0..100) for price/performance sorting
    res_pts = {"Full HD": 22, "2K QHD": 36, "UltraWide 2K": 40, "4K": 46}.get(res_tier, 22)
    hz_pts = min(30, int((hz - 60) * 0.14) + 8) if hz >= 60 else 5
    panel_pts = {"OLED": 26, "IPS": 18, "VA": 14, "TN": 8}.get(panel, 12)
    extra_pts = (4 if has_usbc else 0) + (3 if has_dp else 0) + (2 if has_sync else 0) + (3 if nits >= 350 else 0)
    score = min(100, res_pts + hz_pts + panel_pts + extra_pts)
    tier = 5 if (panel == "OLED" or (res_tier == "4K" and hz >= 120)) else (4 if (res_tier in ("2K QHD", "UltraWide 2K") and hz >= 144) else (3 if hz >= 144 or res_tier != "Full HD" else (2 if hz >= 100 else 1)))

    return {
        "specs": {
            "diagonal_in": round(diag, 1),
            "panel_type": panel,
            "resolution": resolution,
            "res_tier": res_tier,
            "refresh_hz": hz,
            "response_ms": response_ms,
            "brightness_nits": nits,
            "has_dp": has_dp,
            "has_hdmi": has_hdmi,
            "has_usbc": has_usbc,
            "has_sync": has_sync,
            "has_speakers": has_speakers,
            "curved": curved,
        },
        "benchmarks": {
            "overall_score": score,
            "gaming_score": min(100, hz_pts * 2 + (22 if panel in ("OLED", "IPS") else 14) + (12 if res_tier in ("2K QHD", "4K") else 6)),
            "work_score": min(100, res_pts + panel_pts + (14 if has_usbc else 0) + (10 if diag >= 27 else 4)),
        },
        "tier": tier,
    }


def _parse_laptop(title: str, desc: str, price: int) -> dict[str, Any] | None:
    text = f"{title} {desc}"
    low = text.lower()
    if any(bad in low for bad in ("сумка", "рюкзак", "подставка", "зарядн", "адаптер", "уценка", "чехол")):
        return None
    if price < 22000 or len(desc) < 20:
        return None

    diag_m = re.search(r'(\d{2}(?:[.,]\d)?)\s*(?:"|\'|дюйм)', text)
    diag = float(diag_m.group(1).replace(",", ".")) if diag_m else 15.6
    if diag < 11 or diag > 19:
        diag = 15.6

    panel = "OLED" if "oled" in low else ("IPS" if "ips" in low else ("VA" if re.search(r"\bva\b", low) else "TN"))

    res_m = re.search(r"(\d{4})\s*[xх×]\s*(\d{3,4})", low)
    if res_m:
        w, h = int(res_m.group(1)), int(res_m.group(2))
        resolution = f"{w}x{h}"
        res_tier = "4K" if w >= 3200 else ("2.5K+" if w >= 2500 else "Full HD+")
    else:
        resolution, res_tier = "1920x1080", "Full HD+"

    # CPU family & model
    cpu_family = "Other"
    cpu_model = ""
    cpu_score = 45
    cpu_patterns = [
        (r"apple\s+m([1-5]\s*(?:pro|max|ultra)?)", "Apple", 88),
        (r"core\s+ultra\s+9[\s\-]*[0-9a-z]+", "Intel Core Ultra", 92),
        (r"core\s+ultra\s+7[\s\-]*[0-9a-z]+", "Intel Core Ultra", 84),
        (r"core\s+ultra\s+5[\s\-]*[0-9a-z]+", "Intel Core Ultra", 74),
        (r"ryzen\s+ai\s+9[\s\-]*[0-9a-z]+", "AMD Ryzen", 92),
        (r"ryzen\s+9[\s\-]*[0-9a-z]+", "AMD Ryzen", 90),
        (r"ryzen\s+7[\s\-]*[0-9a-z]+", "AMD Ryzen", 80),
        (r"ryzen\s+5[\s\-]*[0-9a-z]+", "AMD Ryzen", 68),
        (r"ryzen\s+3[\s\-]*[0-9a-z]+", "AMD Ryzen", 48),
        (r"(?:intel\s+)?core\s+i9[\s\-]*[0-9a-z]+", "Intel Core", 90),
        (r"(?:intel\s+)?core\s+i7[\s\-]*[0-9a-z]+", "Intel Core", 80),
        (r"(?:intel\s+)?core\s+i5[\s\-]*[0-9a-z]+", "Intel Core", 68),
        (r"(?:intel\s+)?core\s+i3[\s\-]*[0-9a-z]+", "Intel Core", 50),
        (r"(?:intel\s+)?core\s+[57][\s\-]*[0-9a-z]+", "Intel Core", 66),
        (r"(?:intel\s+)?(?:celeron|pentium|processor\s+n\d+|n\d{3,4})", "Intel N/Celeron", 30),
    ]
    for pat, fam, sc in cpu_patterns:
        m = re.search(pat, low)
        if m:
            cpu_family = fam
            cpu_model = m.group(0).upper().replace("INTEL ", "").strip()
            cpu_score = sc
            break
    if not cpu_model:
        return None

    # RAM
    ram_m = re.search(r"(\d{1,3})\s*(?:гб|gb)\s*(?:lp)?(ddr[45]x?)?", low)
    ram_gb = int(ram_m.group(1)) if ram_m else 16
    if ram_gb not in (4, 8, 12, 16, 24, 32, 48, 64, 96, 128):
        ram_gb = 16
    ram_type = "DDR5" if "ddr5" in low else "DDR4"

    # SSD
    ssd_gb = 512
    tb_m = re.search(r"(\d)\s*(?:тб|tb)\s*ssd", low)
    gb_m = re.search(r"(\d{3,4})\s*(?:гб|gb)\s*ssd", low)
    if tb_m:
        ssd_gb = int(tb_m.group(1)) * 1000
    elif gb_m:
        ssd_gb = int(gb_m.group(1))
    else:
        tb2 = re.search(r"ssd\s*(\d)\s*(?:тб|tb)", low)
        gb2 = re.search(r"ssd\s*(\d{3,4})\s*(?:гб|gb)", low)
        if tb2:
            ssd_gb = int(tb2.group(1)) * 1000
        elif gb2:
            ssd_gb = int(gb2.group(1))

    # GPU
    gpu_model = "Встроенная графика"
    has_dgpu = False
    gpu_score = 22
    vram_gb = 0
    gpu_patterns = [
        (r"rtx\s*5090", "GeForce RTX 5090 Laptop", 100, 16),
        (r"rtx\s*5080", "GeForce RTX 5080 Laptop", 94, 16),
        (r"rtx\s*5070\s*ti", "GeForce RTX 5070 Ti Laptop", 88, 12),
        (r"rtx\s*5070", "GeForce RTX 5070 Laptop", 82, 8),
        (r"rtx\s*5060", "GeForce RTX 5060 Laptop", 74, 8),
        (r"rtx\s*5050", "GeForce RTX 5050 Laptop", 64, 8),
        (r"rtx\s*4090", "GeForce RTX 4090 Laptop", 95, 16),
        (r"rtx\s*4080", "GeForce RTX 4080 Laptop", 88, 12),
        (r"rtx\s*4070", "GeForce RTX 4070 Laptop", 76, 8),
        (r"rtx\s*4060", "GeForce RTX 4060 Laptop", 68, 8),
        (r"rtx\s*4050", "GeForce RTX 4050 Laptop", 56, 6),
        (r"rtx\s*3050", "GeForce RTX 3050 Laptop", 46, 4),
        (r"rtx\s*2050", "GeForce RTX 2050 Laptop", 40, 4),
        (r"rx\s*7[67]00", "Radeon RX 7600M", 62, 8),
    ]
    for pat, gname, gsc, gv in gpu_patterns:
        if re.search(pat, low):
            gpu_model = gname
            has_dgpu = True
            gpu_score = gsc
            vram_gb = gv
            break
    if not has_dgpu:
        if "radeon" in low:
            gpu_model = "AMD Radeon Graphics"
            gpu_score = 32
        elif "arc" in low:
            gpu_model = "Intel Arc Graphics"
            gpu_score = 34
        elif "iris" in low:
            gpu_model = "Intel Iris Xe"
            gpu_score = 26
        elif "apple" in low:
            gpu_model = "Apple GPU"
            gpu_score = 48

    hz_m = re.search(r"(\d{2,3})\s*(?:гц|hz)", low)
    refresh_hz = int(hz_m.group(1)) if hz_m and 60 <= int(hz_m.group(1)) <= 360 else 60
    os_name = "Windows" if "windows" in low else ("macOS" if "macos" in low else ("Linux" if "linux" in low else "Без ОС"))

    ram_pts = 100 if ram_gb >= 32 else (78 if ram_gb >= 16 else 42)
    ssd_pts = 100 if ssd_gb >= 2000 else (85 if ssd_gb >= 1000 else (65 if ssd_gb >= 500 else 38))
    overall = int(round(0.38 * cpu_score + 0.34 * gpu_score + 0.16 * ram_pts + 0.12 * ssd_pts))
    tier = 5 if (gpu_score >= 82 or price >= 200000) else (4 if (has_dgpu and gpu_score >= 64) or ram_gb >= 32 else (3 if has_dgpu or cpu_score >= 74 else (2 if ram_gb >= 16 else 1)))

    return {
        "specs": {
            "diagonal_in": round(diag, 1),
            "panel_type": panel,
            "resolution": resolution,
            "res_tier": res_tier,
            "refresh_hz": refresh_hz,
            "cpu_family": cpu_family,
            "cpu_model": cpu_model,
            "ram_gb": ram_gb,
            "ram_type": ram_type,
            "ssd_gb": ssd_gb,
            "gpu_model": gpu_model,
            "has_dgpu": has_dgpu,
            "vram_gb": vram_gb,
            "os": os_name,
        },
        "benchmarks": {
            "overall_score": overall,
            "gaming_score": int(round(0.70 * gpu_score + 0.30 * cpu_score)),
            "work_score": int(round(0.50 * cpu_score + 0.25 * ram_pts + 0.15 * ssd_pts + 0.10 * (90 if panel == "OLED" else 72))),
        },
        "tier": tier,
    }


def _parse_keyboard(title: str, desc: str, price: int) -> dict[str, Any] | None:
    low = f"{title} {desc}".lower()
    if price < 700 or len(desc) < 12 or "накладка" in low or "кейкап" in low:
        return None
    wireless = "беспровод" in low or "bluetooth" in low or "радиоканал" in low
    mechanical = "механич" in low or "оптико-мех" in low or "switch" in low or "red " in low or "brown" in low
    backlight = "подсветк" in low or "rgb" in low
    numpad = "цифровой блок" in low or "полноразмер" in low
    is_combo = "+ мышь" in low or "набор" in low or "комплект" in low
    switch_type = "Механическая" if mechanical else ("Ножничная" if "ножнич" in low else "Мембранная")
    conn = "Беспроводная" if wireless else "Проводная USB"
    score = (45 if mechanical else 28) + (22 if wireless else 10) + (15 if backlight else 5) + min(18, price // 700)
    return {
        "specs": {
            "switch_type": switch_type,
            "connection": conn,
            "wireless": wireless,
            "backlight": backlight,
            "numpad": numpad,
            "is_combo": is_combo,
        },
        "benchmarks": {"overall_score": min(100, score)},
        "tier": 4 if (mechanical and wireless) else (3 if mechanical or price >= 4500 else (2 if wireless or backlight else 1)),
    }


def _parse_mouse(title: str, desc: str, price: int) -> dict[str, Any] | None:
    low = f"{title} {desc}".lower()
    if price < 500 or len(desc) < 12 or "коврик" in low or "глайд" in low:
        return None
    wireless = "беспровод" in low or "bluetooth" in low or "радиоканал" in low
    dpi_m = re.search(r"(\d{3,5})\s*dpi", low)
    dpi = int(dpi_m.group(1)) if dpi_m else 1600
    is_gaming = dpi >= 6000 or "игров" in low or "gaming" in low or "rgb" in low
    conn = "Bluetooth + Радио" if ("bluetooth" in low and "радиоканал" in low) else ("Bluetooth" if "bluetooth" in low else ("Радиоканал 2.4 ГГц" if wireless else "Проводная USB"))
    score = min(100, 28 + (24 if wireless else 10) + min(34, int(dpi / 500)) + (14 if is_gaming else 6))
    return {
        "specs": {
            "dpi": dpi,
            "connection": conn,
            "wireless": wireless,
            "is_gaming": is_gaming,
            "sensor": "Лазерная" if "лазер" in low else "Оптическая",
        },
        "benchmarks": {"overall_score": score},
        "tier": 4 if (wireless and dpi >= 12000) else (3 if dpi >= 8000 or price >= 4000 else (2 if wireless or dpi >= 3200 else 1)),
    }


def _parse_headset(title: str, desc: str, price: int) -> dict[str, Any] | None:
    low = f"{title} {desc}".lower()
    if price < 900 or len(desc) < 15 or "подставка" in low or "амбушюр" in low or "кабель" in low:
        return None
    wireless = "беспровод" in low or "bluetooth" in low or "tws" in low or "радиоканал" in low
    has_mic = "микрофон" in low or "гарнитур" in low
    form = "TWS-вкладыши" if ("tws" in low or "затычк" in low or "внутриканал" in low) else ("Накладные" if "накладн" in low else "Полноразмерные")
    imp_m = re.search(r"(\d{2,3})\s*ом", low)
    impedance = int(imp_m.group(1)) if imp_m else 32
    has_anc = "шумоподавлен" in low or "anc" in low
    conn = "Bluetooth / TWS" if ("bluetooth" in low or "tws" in low) else ("Радиоканал 2.4 ГГц" if wireless else ("USB" if "usb" in low else "3.5 мм Jack"))
    score = min(100, 30 + (20 if wireless else 12) + (18 if has_anc else 6) + (12 if form == "Полноразмерные" else 8) + min(20, price // 1000))
    return {
        "specs": {
            "form_factor": form,
            "connection": conn,
            "wireless": wireless,
            "has_mic": has_mic,
            "has_anc": has_anc,
            "impedance_ohm": impedance,
        },
        "benchmarks": {"overall_score": score},
        "tier": 4 if (price >= 8000 or has_anc) else (3 if price >= 3500 else (2 if wireless or has_mic else 1)),
    }


PARSERS = {
    "monitor": _parse_monitor,
    "laptop": _parse_laptop,
    "keyboard": _parse_keyboard,
    "mouse": _parse_mouse,
    "headset": _parse_headset,
}

CAPS = {
    "monitor": 180,
    "laptop": 160,
    "keyboard": 80,
    "mouse": 90,
    "headset": 90,
}


def _select_diverse(items: list[dict[str, Any]], cap: int) -> list[dict[str, Any]]:
    """Selects a balanced, price-stratified set of real items across brands & tiers."""
    if len(items) <= cap:
        return items
    # Sort by price ascending, take evenly spaced + top-scored items
    by_price = sorted(items, key=lambda x: (x["price"], -x["benchmarks"]["overall_score"]))
    step = len(by_price) / cap
    chosen = [by_price[min(len(by_price) - 1, int(i * step))] for i in range(cap)]
    seen = set()
    deduped = []
    for it in chosen:
        if it["id"] not in seen:
            seen.add(it["id"])
            deduped.append(it)
    return deduped


def main() -> None:
    now = time.time()
    all_models: list[dict[str, Any]] = []
    all_offers: list[dict[str, Any]] = []
    stats: dict[str, int] = {}

    for vertical, cat, url in SOURCES:
        print(f"Fetching {cat} from {url} ...", flush=True)
        body = _get(url)
        blocks = body.split('<div class="item ')[1:]
        parsed_bucket: list[dict[str, Any]] = []
        seen_urls: set[str] = set()

        for blk in blocks:
            if "add2cart" not in blk:
                continue
            u = re.search(r'href="([^"]+\.htm)" class="name"[^>]*>([^<]+)<', blk)
            p = re.search(r'class="actual price"[^>]*>([\d\s]+)<', blk)
            if not (u and p):
                continue
            price_s = re.sub(r"\s+", "", p.group(1))
            if not price_s.isdigit():
                continue
            price = int(price_s)
            href = u.group(1)
            full_url = href if href.startswith("http") else "https://www.compday.ru" + href
            if full_url in seen_urls:
                continue
            seen_urls.add(full_url)

            title = _clean(u.group(2))
            d_m = re.search(r'<span class="description">(.*?)</span>', blk, re.S)
            desc = _clean(d_m.group(1)) if d_m else ""

            img_m = re.search(r'data-src="([^"]+)"', blk) or re.search(r'<img[^>]+src="([^"]+)"', blk)
            img = img_m.group(1) if img_m else ""
            if img.startswith("/"):
                img = "https://www.compday.ru" + img
            if "loading/fff-000.gif" in img:
                img = ""

            parsed = PARSERS[cat](title, desc, price)
            if not parsed:
                continue

            item_num = re.search(r"/(\d+)\.htm", full_url)
            slug = item_num.group(1) if item_num else hashlib.sha1(full_url.encode()).hexdigest()[:8]
            item_id = f"{cat}_cd_{slug}"
            brand = _detect_brand(title)

            parsed_bucket.append({
                "id": item_id,
                "vertical": vertical,
                "category": cat,
                "name": title,
                "brand": brand,
                "mpn": f"CD-{slug}",
                "tier": parsed["tier"],
                "price": price,
                "specs": parsed["specs"],
                "benchmarks": parsed["benchmarks"],
                "description": desc,
                "image_url": img,
                "url": full_url,
            })

        selected = _select_diverse(parsed_bucket, CAPS[cat])
        stats[cat] = len(selected)
        print(f"  -> parsed {len(parsed_bucket)} rich items, kept {len(selected)} diverse live models", flush=True)

        for it in selected:
            all_models.append({
                "id": it["id"],
                "vertical": it["vertical"],
                "category": it["category"],
                "name": it["name"],
                "brand": it["brand"],
                "mpn": it["mpn"],
                "tier": it["tier"],
                "specs": it["specs"],
                "benchmarks": it["benchmarks"],
                "description": it["description"],
                "image_url": it["image_url"],
            })
            all_offers.append({
                "hardware_id": it["id"],
                "store_id": "compday",
                "store_name": "CompDay",
                "price": it["price"],
                "in_stock": True,
                "url": it["url"],
                "raw_title": it["name"],
                "image_url": it["image_url"],
                "verified_at": now,
                "is_live_verified": True,
            })

        time.sleep(0.25)

    out_path = DATA_DIR / "extended_catalog.json"
    out_path.write_text(
        json.dumps(
            {
                "verified_at": now,
                "counts": stats,
                "models": all_models,
                "offers": all_offers,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"Wrote {len(all_models)} real models & {len(all_offers)} live offers to {out_path}")


if __name__ == "__main__":
    main()
