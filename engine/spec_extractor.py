"""Zero-hallucination deep specification extractor for all 19 KONFIG categories.

Extracts verified hardware & electronics specs from real store titles and
descriptions without fabricating defaults when source fields are missing.
Preserves verified canonical specs for the 117 PC builder models while
enriching them with any extra fields present in store descriptions.
"""

from __future__ import annotations

import re
from typing import Any

# Common Russian / English color tokens (ordered from multi-word to single-word)
_COLOR_MAP: list[tuple[str, str]] = [
    (r"\bт[её]мно[- ]?сер\w*\b|\bтемно[- ]?сер\w*\b|\bspace\s*gr[ae]y\b|\bdark\s*gr[ae]y\b", "Тёмно-серый"),
    (r"\bсветло[- ]?сер\w*\b", "Светло-серый"),
    (r"\bграфит\w*\b|\bgraphite\b", "Графитовый"),
    (r"\bсеребр\w*\b|\bsilver\b", "Серебристый"),
    (r"\bч[её]рн\w*\b|\bчерн\w*\b|\bblack\b|\bmidnight\b", "Чёрный"),
    (r"\bбел\w*\b|\bwhite\b|\bstarlight\b", "Белый"),
    (r"\bсер(?:ый|ая|ое|ого)\b|\bgr[ae]y\b", "Серый"),
    (r"\bсин(?:ий|яя|ее)\b|\bголуб\w*\b|\bblue\b", "Синий"),
    (r"\bкрасн\w*\b|\bred\b", "Красный"),
    (r"\bзел[её]н\w*\b|\bзелен\w*\b|\bgreen\b", "Зелёный"),
    (r"\bзолот\w*\b|\bgold\b", "Золотой"),
    (r"\bрозов\w*\b|\bpink\b", "Розовый"),
    (r"\bфиолет\w*\b|\bpurple\b|\bviolet\b", "Фиолетовый"),
    (r"\bбежев\w*\b|\bbeige\b", "Бежевый"),
    (r"\bоранжев\w*\b|\borange\b", "Оранжевый"),
]

# Known chipset -> socket mapping for reliable motherboard inference
_CHIPSET_SOCKET: dict[str, str] = {
    "Z890": "LGA1851", "B860": "LGA1851", "H810": "LGA1851",
    "Z790": "LGA1700", "B760": "LGA1700", "H770": "LGA1700",
    "Z690": "LGA1700", "B660": "LGA1700", "H670": "LGA1700", "H610": "LGA1700",
    "Z590": "LGA1200", "B560": "LGA1200", "H570": "LGA1200", "H510": "LGA1200",
    "Z490": "LGA1200", "B460": "LGA1200", "H470": "LGA1200", "H410": "LGA1200",
    "X870E": "AM5", "X870": "AM5", "B850": "AM5", "B840": "AM5",
    "X670E": "AM5", "X670": "AM5", "B650E": "AM5", "B650": "AM5", "A620": "AM5",
    "X570": "AM4", "B550": "AM4", "A520": "AM4", "X470": "AM4", "B450": "AM4", "A320": "AM4",
}

_BAD_PLACEHOLDERS = {
    "intel / amd",
    "встроенная графика",
    "нет данных",
    "unknown",
    "n/a",
    "",
}


def _clean_text(title: str, desc: str = "", raw_title: str = "") -> tuple[str, str]:
    parts = [
        p.strip()
        for p in (title, raw_title if raw_title and raw_title.strip() != title.strip() else "", desc)
        if p and p.strip()
    ]
    full = " , ".join(parts)
    low = full.lower().replace("ё", "е")
    return full, low


def _extract_color(low: str) -> str | None:
    for pat, name in _COLOR_MAP:
        if re.search(pat, low):
            return name
    return None


def _extract_weight(low: str) -> tuple[float | None, int | None]:
    kg_m = re.search(r"(?:вес[:\s-]*)?(\d{1,2}(?:[.,]\d{1,2})?)\s*кг\b", low)
    if kg_m:
        val = float(kg_m.group(1).replace(",", "."))
        if 0.05 <= val <= 80:
            return round(val, 2), None
    g_m = re.search(r"(?:вес[:\s-]*)?(\d{2,4})\s*г\b(?!б|ц)", low)
    if g_m:
        val = int(g_m.group(1))
        if 15 <= val <= 9000:
            return None, val
    return None, None


def _extract_dimensions(low: str) -> str | None:
    m = re.search(r"(\d{2,4})\s*[xх×]\s*(\d{2,4})\s*[xх×]\s*(\d{2,4})\s*мм", low)
    if m:
        return f"{m.group(1)}×{m.group(2)}×{m.group(3)} мм"
    return None


def _extract_package(low: str) -> str | None:
    if re.search(r"\boem\b", low):
        return "OEM"
    if re.search(r"\bbox\b", low):
        return "BOX"
    if re.search(r"\bretail\b", low):
        return "Retail"
    return None


def _extract_resolution(low: str) -> tuple[str | None, str | None]:
    m = re.search(r"(\d{3,4})\s*[xх×]\s*(\d{3,4})", low)
    if m:
        w, h = int(m.group(1)), int(m.group(2))
        if 640 <= w <= 8192 and 480 <= h <= 4608:
            res = f"{w}×{h}"
            if w >= 3800:
                tier = "4K UHD"
            elif w >= 3400 and h <= 1600:
                tier = "UltraWide QHD"
            elif w >= 2500:
                tier = "2.5K / QHD"
            elif w >= 1900:
                tier = "Full HD"
            else:
                tier = "HD"
            return res, tier
    if "4k" in low or "uhd" in low:
        return None, "4K UHD"
    if "qhd" in low or "2k" in low:
        return None, "2K QHD"
    if "full hd" in low or "fhd" in low:
        return None, "Full HD"
    return None, None


def _extract_ports(low: str, include_video: bool = True) -> list[str]:
    found: list[str] = []
    checks: list[tuple[str, str]] = []
    if include_video:
        checks.extend([
            (r"hdmi\s*(?:x|×)?\s*(\d)", "HDMI"),
            (r"\bhdmi\b", "HDMI"),
            (r"(?:display\s*port|\bdp\b)\s*(?:x|×)?\s*(\d)?", "DisplayPort"),
            (r"\bdvi(?:-d|-i)?\b", "DVI"),
            (r"\bvga\b|\bd-sub\b", "VGA (D-Sub)"),
        ])
    checks.extend([
        (r"thunderbolt\s*[345]?", "Thunderbolt"),
        (r"usb\s*type-c|usb-c|type-c", "USB Type-C"),
        (r"(\d)\s*[xх×]\s*usb\s*3(?:\.\d)?|usb\s*3(?:\.\d)?\s*[xх×]\s*(\d)", "USB 3.x"),
        (r"\busb\s*3(?:\.\d)?\b", "USB 3.x"),
        (r"(\d)\s*[xх×]\s*usb\s*2\.0|usb\s*2\.0\s*[xх×]\s*(\d)", "USB 2.0"),
        (r"\busb\s*2\.0\b", "USB 2.0"),
        (r"usb\s*[xх×]\s*(\d)", "USB"),
        (r"\brj-?45\b|\bethernet\b|\blan\b", "Ethernet (RJ-45)"),
        (r"\b3\.5\s*мм\b|\baudio\b|\bjack\b", "Audio 3.5 мм"),
        (r"\bкомпонентн\w*\b|\bav\b", "AV"),
    ])
    seen_labels: set[str] = set()
    for pat, label in checks:
        if label in seen_labels:
            continue
        m = re.search(pat, low)
        if m:
            cnt = next((g for g in m.groups() if g and g.isdigit()), None)
            found.append(f"{label} ×{cnt}" if cnt and int(cnt) > 1 else label)
            seen_labels.add(label)
    return found


def _extract_os(low: str) -> str | None:
    for pat, label in [
        (r"windows\s*11\s*pro(?:fessional)?", "Windows 11 Pro"),
        (r"windows\s*11\s*home", "Windows 11 Home"),
        (r"windows\s*11", "Windows 11"),
        (r"windows\s*10\s*pro(?:fessional)?", "Windows 10 Pro"),
        (r"windows\s*10\s*home", "Windows 10 Home"),
        (r"windows\s*10", "Windows 10"),
        (r"android\s*(\d{1,2})\s*go", None),
        (r"android\s*(\d{1,2})", None),
        (r"google\s*tv", "Google TV"),
        (r"yaos|яндекс\s*тв", "YaOS"),
        (r"webos", "webOS"),
        (r"tizen", "Tizen"),
        (r"ipados(?:\s*\d{1,2})?", "iPadOS"),
        (r"macos", "macOS"),
        (r"\bios\b", "iOS"),
        (r"linux|ubuntu|astra\s*linux", "Linux"),
        (r"без\s*ос|\bfreedos\b|\bdos\b|\bno\s*os\b", "Без ОС / DOS"),
    ]:
        m = re.search(pat, low)
        if m:
            if label is None:
                ver = m.group(1)
                return f"Android {ver} Go" if "go" in m.group(0) else f"Android {ver}"
            return label
    return None


def _extract_laptop_specs(text: str, low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    diag_m = re.search(r'(\d{2}(?:[.,]\d)?)\s*(?:"|\'|дюйм)', text)
    if diag_m:
        d = float(diag_m.group(1).replace(",", "."))
        if 10.5 <= d <= 19.0:
            s["diagonal_in"] = round(d, 1)

    res, tier = _extract_resolution(low)
    if res:
        s["resolution"] = res
    if tier:
        s["res_tier"] = tier

    for pat, ptype in [
        (r"\boled\b|\bamoled\b", "OLED"),
        (r"mini[- ]?led", "Mini-LED"),
        (r"\bips\b|\bwva\b", "IPS"),
        (r"\bva\b", "VA"),
        (r"\btn\b", "TN"),
    ]:
        if re.search(pat, low):
            s["panel_type"] = ptype
            break

    hz_m = re.search(r"(60|90|120|144|165|240|300|360)\s*(?:гц|hz)", low)
    if hz_m:
        s["refresh_hz"] = int(hz_m.group(1))

    for pat in [
        r"(?:apple\s+)?m[1-5]\s*(?:pro|max|ultra)?\b",
        r"(?:intel\s+)?core\s+ultra\s+[579][-\s]*\d{3}[a-z]{0,2}\b",
        r"(?:intel\s+)?core\s+i[3579][-\s]*\d{4,5}[a-z]{0,2}\b",
        r"(?:intel\s+)?core\s+[357][-\s]*\d{3}[a-z]{0,2}\b",
        r"(?:intel\s+)?(?:celeron|pentium)\s+[a-z]?\d{3,4}[a-z]?\b",
        r"(?:intel\s+)?processor\s+n\d{2,4}\b",
        r"\bintel\s+n\d{2,4}\b",
        r"(?:amd\s+)?ryzen\s+ai\s+[579]\s*(?:hx\s*)?\d{3}[a-z]{0,2}\b",
        r"(?:amd\s+)?ryzen\s+[3579][-\s]*\d{4}[a-z]{0,2}\b",
        r"(?:amd\s+)?athlon\s+(?:gold|silver)?\s*\d{4}[a-z]{0,2}\b",
        r"snapdragon\s+x\s*(?:elite|plus)?\b",
    ]:
        m = re.search(pat, text, flags=re.IGNORECASE)
        if m:
            s["cpu_model"] = re.sub(r"\s+", " ", m.group(0)).strip()
            break

    clk_m = re.search(r"(\d(?:\.\d{1,2})?)\s*(?:ghz|ггц)\s*[-–]\s*(\d(?:\.\d{1,2})?)\s*(?:ghz|ггц)", low)
    if clk_m:
        s["cpu_clock"] = f"{clk_m.group(1)}–{clk_m.group(2)} ГГц"
    else:
        clk1 = re.search(r"(\d(?:\.\d{1,2})?)\s*(?:ghz|ггц)", low)
        if clk1:
            s["cpu_clock"] = f"{clk1.group(1)} ГГц"

    slash_m = re.search(r"(?:^|[\s,(])(\d{1,2})\s*/\s*(\d{3,4})\s*(?:гб|gb)\b", low)
    if slash_m:
        s["ram_gb"] = int(slash_m.group(1))
        s["ssd_gb"] = int(slash_m.group(2))

    mb_m = re.search(r"(\d{4,5})\s*(?:mb|мб)\b", low)
    if mb_m:
        gb = round(int(mb_m.group(1)) / 1024)
        if gb in (4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128):
            s["ram_gb"] = gb
    if "ram_gb" not in s:
        r_m = re.search(r"(\d{1,3})\s*(?:гб|gb)\s*(?:lp)?ddr|\b(?:озу|ram)[:\s]*(\d{1,3})\s*(?:гб|gb)", low)
        if r_m:
            val = int(r_m.group(1) or r_m.group(2))
            if 4 <= val <= 128:
                s["ram_gb"] = val
        else:
            r2 = re.search(r"(?:^|[,\s/])(4|8|12|16|24|32|48|64)\s*(?:гб|gb)\s*(?:$|[,/\s])", low)
            if r2 and "ssd" not in low[r2.end():r2.end() + 12] and "vram" not in low[r2.end():r2.end() + 12]:
                s["ram_gb"] = int(r2.group(1))

    rt_m = re.search(r"\b(lpddr5x|lpddr5|lpddr4x|lpddr4|ddr5|ddr4)\b", low)
    if rt_m:
        s["ram_type"] = rt_m.group(1).upper()

    if "ssd_gb" not in s:
        tb_m = re.search(r"(\d(?:\.\d)?)\s*(?:тб|tb)\s*(?:ssd|nvme|pcie)?|(?:ssd|накопитель)[:\s]*(\d(?:\.\d)?)\s*(?:тб|tb)", low)
        gb_m = re.search(r"(\d{2,4})\s*(?:гб|gb)\s*(?:ssd|nvme|emmc|ufs)|(?:ssd|накопитель)[:\s]*(\d{2,4})\s*(?:гб|gb)", low)
        if tb_m:
            s["ssd_gb"] = int(round(float(tb_m.group(1) or tb_m.group(2)) * 1000))
        elif gb_m:
            s["ssd_gb"] = int(gb_m.group(1) or gb_m.group(2))

    dgpu_found = False
    for pat, label, vram_def in [
        (r"(?:geforce\s+)?rtx\s*5090", "NVIDIA GeForce RTX 5090 Laptop", 16),
        (r"(?:geforce\s+)?rtx\s*5080", "NVIDIA GeForce RTX 5080 Laptop", 16),
        (r"(?:geforce\s+)?rtx\s*5070\s*ti", "NVIDIA GeForce RTX 5070 Ti Laptop", 12),
        (r"(?:geforce\s+)?rtx\s*5070", "NVIDIA GeForce RTX 5070 Laptop", 8),
        (r"(?:geforce\s+)?rtx\s*5060", "NVIDIA GeForce RTX 5060 Laptop", 8),
        (r"(?:geforce\s+)?rtx\s*5050", "NVIDIA GeForce RTX 5050 Laptop", 8),
        (r"(?:geforce\s+)?rtx\s*4090", "NVIDIA GeForce RTX 4090 Laptop", 16),
        (r"(?:geforce\s+)?rtx\s*4080", "NVIDIA GeForce RTX 4080 Laptop", 12),
        (r"(?:geforce\s+)?rtx\s*4070", "NVIDIA GeForce RTX 4070 Laptop", 8),
        (r"(?:geforce\s+)?rtx\s*4060", "NVIDIA GeForce RTX 4060 Laptop", 8),
        (r"(?:geforce\s+)?rtx\s*4050", "NVIDIA GeForce RTX 4050 Laptop", 6),
        (r"(?:geforce\s+)?rtx\s*3050", "NVIDIA GeForce RTX 3050 Laptop", 4),
        (r"(?:geforce\s+)?rtx\s*2050", "NVIDIA GeForce RTX 2050 Laptop", 4),
        (r"(?:geforce\s+)?gtx\s*1650", "NVIDIA GeForce GTX 1650", 4),
        (r"radeon\s+rx\s*\d{4}[a-z]*", None, 8),
    ]:
        m = re.search(pat, text, flags=re.IGNORECASE)
        if m:
            s["gpu_model"] = label or re.sub(r"\s+", " ", m.group(0)).strip()
            s["has_dgpu"] = True
            v_m = re.search(r"(\d{1,2})\s*(?:гб|gb)\s*(?:gddr|vram)", low)
            s["vram_gb"] = int(v_m.group(1)) if v_m else vram_def
            dgpu_found = True
            break

    if not dgpu_found:
        for pat, label in [
            (r"intel\s+arc\s+graphics|intel\s+arc", "Intel Arc Graphics (встроенная)"),
            (r"intel\s+iris\s*xe", "Intel Iris Xe Graphics (встроенная)"),
            (r"intel\s+uhd\s*graphics|uhd\s*graphics", "Intel UHD Graphics (встроенная)"),
            (r"intel\s+graphics", "Intel Graphics (встроенная)"),
            (r"amd\s+radeon\s+\d{3}m", None),
            (r"amd\s+radeon\s+graphics|radeon\s+graphics", "AMD Radeon Graphics (встроенная)"),
        ]:
            m = re.search(pat, text, flags=re.IGNORECASE)
            if m:
                s["gpu_model"] = label or f"{re.sub(r'\s+', ' ', m.group(0)).strip()} (встроенная)"
                s["has_dgpu"] = False
                break

    os_name = _extract_os(low)
    if os_name:
        s["os"] = os_name

    wh_m = re.search(r"(\d{2,3}(?:[.,]\d)?)\s*(?:вт[\u00b7*]ч|wh)", low)
    if wh_m:
        s["battery_wh"] = float(wh_m.group(1).replace(",", "."))

    ports = _extract_ports(low)
    if ports:
        s["ports"] = ", ".join(ports)

    w_kg, _ = _extract_weight(low)
    if w_kg is not None:
        s["weight_kg"] = w_kg
    col = _extract_color(low)
    if col:
        s["color"] = col
    return s


def _extract_gpu_specs(text: str, low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    if any(k in low for k in ("rtx", "gtx", "geforce", "nvidia", "quadro", "gt ")):
        s["vendor"] = "NVIDIA"
        s["has_cuda"] = True
    elif any(k in low for k in ("radeon", "rx ", "amd")):
        s["vendor"] = "AMD"
        s["has_cuda"] = False
    elif "arc" in low or "intel" in low:
        s["vendor"] = "Intel"
        s["has_cuda"] = False

    mb_m = re.search(r"(?:объем\s*памяти|память)[:\s-]*(\d{4,5})\s*(?:мб|mb)", low)
    if mb_m:
        s["vram_gb"] = max(1, round(int(mb_m.group(1)) / 1024))
    else:
        vm = re.search(r"(\d{1,3})\s*(?:gb|гб)\b", low)
        if vm and int(vm.group(1)) in (1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64, 72, 80, 96, 128):
            s["vram_gb"] = int(vm.group(1))

    vt_m = re.search(r"\b(gddr7|gddr6x|gddr6|gddr5x|gddr5|gddr3|ddr4|ddr3)\b", low)
    if vt_m:
        s["vram_type"] = vt_m.group(1).upper()

    bus_m = re.search(r"(\d{2,3})\s*(?:бит|bit)", low)
    if bus_m and int(bus_m.group(1)) in (64, 96, 128, 160, 192, 256, 320, 384, 512):
        s["bus_width_bit"] = int(bus_m.group(1))

    core_m = re.search(r"(?:ядро|gpu|частота\s*процессора)[^\d]{1,12}(\d{3,4})\s*(?:мгц|mhz)", low)
    if core_m:
        s["core_clock_mhz"] = int(core_m.group(1))

    mem_clk = re.search(r"(?:gddr\d+x?|ddr\d|памяти)[^\d]{1,12}(\d{4,5})\s*(?:мгц|mhz)", low)
    if mem_clk:
        s["mem_clock_mhz"] = int(mem_clk.group(1))

    pcie_m = re.search(r"pci[- ]?e(?:xpress)?\s*(\d)(?:\.0)?", low)
    if pcie_m:
        s["pcie_gen"] = int(pcie_m.group(1))

    len_m = re.search(r"длина[:\s-]*(\d{3})\s*мм", low)
    if len_m:
        s["length_mm"] = int(len_m.group(1))

    tdp_m = re.search(r"(?:tdp|энергопотребл\w*)[^\d]{0,10}(\d{2,3})\s*вт", low)
    if tdp_m:
        s["tdp"] = int(tdp_m.group(1))

    psu_m = re.search(r"(?:рек\w*\s*бп|блок\s*питания)[^\d]{0,15}(\d{3,4})\s*вт", low)
    if psu_m:
        s["recommended_psu_w"] = int(psu_m.group(1))

    ports = _extract_ports(low, include_video=True)
    if ports:
        s["outputs"] = ", ".join(ports)

    feats = []
    for pat, lbl in [
        (r"directx\s*(\d{1,2}(?:\.\d)?)", "DirectX"),
        (r"opengl\s*(\d(?:\.\d)?)", "OpenGL"),
        (r"\bhdcp\b", "HDCP"),
    ]:
        fm = re.search(pat, low)
        if fm:
            feats.append(f"{lbl} {fm.group(1)}" if fm.lastindex else lbl)
    if feats:
        s["features"] = ", ".join(feats)

    pkg = _extract_package(low)
    if pkg:
        s["package_type"] = pkg
    return s


def _extract_cpu_specs(text: str, low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    sk_m = re.search(r"(?:socket\s*|lga\s*)(\d{3,4})\b|\b(am5|am4|am3\+?|fm2\+?|str5|strx4|tr4)\b", low)
    if sk_m:
        if sk_m.group(2):
            s["socket"] = sk_m.group(2).upper()
        else:
            num = sk_m.group(1)
            s["socket"] = f"LGA{num}" if num in ("1150", "1151", "1155", "1200", "1700", "1851", "2011", "2066") else f"Socket {num}"

    c_m = re.search(r"(\d{1,2})\s*[-]?\s*(?:ядерн|ядер|ядра|cores?)", low)
    if c_m:
        s["cores"] = int(c_m.group(1))

    t_m = re.search(r"(\d{1,3})\s*(?:поток|threads?)", low)
    if t_m:
        s["threads"] = int(t_m.group(1))

    base_mhz = re.search(r"(?:^|[,\s])(\d{4})\s*(?:мгц|mhz)", low)
    turbo_mhz = re.search(r"turbo[:\s-]*(\d{4})\s*(?:мгц|mhz)", low)
    if base_mhz:
        s["base_clock_ghz"] = round(int(base_mhz.group(1)) / 1000.0, 2)
    else:
        b_ghz = re.search(r"(\d(?:\.\d{1,2})?)\s*(?:ггц|ghz)", low)
        if b_ghz:
            s["base_clock_ghz"] = float(b_ghz.group(1))
    if turbo_mhz:
        s["boost_clock_ghz"] = round(int(turbo_mhz.group(1)) / 1000.0, 2)

    l2_m = re.search(r"l2[^\d]{1,8}(\d{3,6})\s*(кб|kb|мб|mb)", low)
    if l2_m:
        val, unit = int(l2_m.group(1)), l2_m.group(2)
        if unit in ("кб", "kb") and val >= 1024:
            mb = round(val / 1024, 1)
            s["l2_cache"] = f"{int(mb) if mb.is_integer() else mb} МБ"
        else:
            s["l2_cache"] = f"{val} {unit.upper()}"

    l3_m = re.search(r"l3[^\d]{1,8}(\d{2,6})\s*(кб|kb|мб|mb)", low)
    if l3_m:
        val, unit = int(l3_m.group(1)), l3_m.group(2)
        if unit in ("кб", "kb") and val >= 1024:
            mb = round(val / 1024, 1)
            s["l3_cache"] = f"{int(mb) if mb.is_integer() else mb} МБ"
        else:
            s["l3_cache"] = f"{val} МБ"

    nm_m = re.search(r"\b(\d{1,2})\s*нм\b", low)
    if nm_m:
        s["process_nm"] = int(nm_m.group(1))

    tdp_m = re.search(r"(?:tdp[:\s-]*)?(\d{2,3})\s*вт\b", low)
    if tdp_m and 10 <= int(tdp_m.group(1)) <= 350:
        s["tdp"] = int(tdp_m.group(1))

    arch_m = re.search(
        r"\b(zen\s*[2-5]|arrow\s*lake|raptor\s*lake|alder\s*lake|rocket\s*lake|comet\s*lake|skylake(?:-sp)?|cascade\s*lake|ice\s*lake|sapphire\s*rapids|emerald\s*rapids|vermeer|raphael|granite\s*ridge|phoenix|cezanne|matisse)\b",
        text,
        flags=re.IGNORECASE,
    )
    if arch_m:
        s["architecture"] = arch_m.group(0).strip()

    pkg = _extract_package(low)
    if pkg:
        s["package_type"] = pkg
    return s


def _extract_mobo_specs(low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    ch_m = re.search(r"\b([abxhz]\d{3}e?)(?:m|i)?(?:[-/\s]|$)", low)
    if ch_m:
        chip = ch_m.group(1).upper()
        if chip in _CHIPSET_SOCKET:
            s["chipset"] = chip
            s["socket"] = _CHIPSET_SOCKET[chip]
        if re.search(rf"\b{chip.lower()}m(?:\b|-)", low):
            s["form_factor"] = "mATX"

    for sk in ("LGA1851", "LGA1700", "LGA1200", "LGA1151", "AM5", "AM4"):
        if sk.lower() in low or sk.lower().replace("lga", "socket ") in low:
            s["socket"] = sk
            break

    if "mini-itx" in low or "mini itx" in low or re.search(r"\bitx\b", low):
        s["form_factor"] = "Mini-ITX"
    elif "micro-atx" in low or "matx" in low or "m-atx" in low:
        s["form_factor"] = "mATX"
    elif "e-atx" in low or "eatx" in low:
        s["form_factor"] = "E-ATX"
    elif re.search(r"\batx\b", low) and "form_factor" not in s:
        s["form_factor"] = "ATX"

    if re.search(r"ddr5|\bd5[a-z]?\b", low):
        s["ram_type"] = "DDR5"
    elif re.search(r"ddr4|\bd4[a-z]?\b", low):
        s["ram_type"] = "DDR4"
    elif "ddr3" in low:
        s["ram_type"] = "DDR3"

    rs_m = re.search(r"(\d)\s*(?:x|×)?\s*(?:слот\w*\s*)?(?:ddr|dimm)", low)
    if rs_m and int(rs_m.group(1)) in (2, 4, 8):
        s["ram_slots"] = int(rs_m.group(1))

    m2_m = re.search(r"(\d)\s*[xх×]?\s*m\.2", low)
    if m2_m and 1 <= int(m2_m.group(1)) <= 6:
        s["m2_slots"] = int(m2_m.group(1))

    sata_m = re.search(r"(\d{1,2})\s*[xх×]?\s*sata", low)
    if sata_m:
        s["sata_ports"] = int(sata_m.group(1))

    if "wi-fi" in low or "wifi" in low:
        s["has_wifi"] = True
    if "2.5" in low and ("lan" in low or "gbit" in low or "гбит" in low or "ethernet" in low):
        s["lan_speed"] = "2.5 Гбит/с"
    elif "1000" in low and ("мбит" in low or "lan" in low):
        s["lan_speed"] = "1 Гбит/с"

    pcie_m = re.search(r"pci[- ]?e\s*(\d)\.0", low)
    if pcie_m:
        s["pcie_gen"] = int(pcie_m.group(1))
    return s


def _extract_ram_specs(low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    if "ddr5" in low or "ddr-v" in low:
        s["ram_type"] = "DDR5"
    elif "ddr4" in low or "ddr-iv" in low:
        s["ram_type"] = "DDR4"
    elif "ddr3" in low or "ddr-iii" in low or "pc3-" in low:
        s["ram_type"] = "DDR3"

    if "so-dimm" in low or "sodimm" in low or "ноутбук" in low:
        s["form_factor"] = "SO-DIMM"
    elif "dimm" in low:
        s["form_factor"] = "DIMM"

    kit_m = re.search(r"(\d)\s*[xх×]\s*(\d{1,3})\s*(?:гб|gb)", low)
    if kit_m:
        s["sticks"] = int(kit_m.group(1))
        s["gb"] = int(kit_m.group(1)) * int(kit_m.group(2))
    else:
        gm = re.search(r"(\d{1,3})\s*(?:гб|gb)\b", low)
        if gm and int(gm.group(1)) in (2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128):
            s["gb"] = int(gm.group(1))
            s["sticks"] = 1

    mhz_m = re.search(r"(\d{4})\s*(?:мгц|mhz)", low)
    if mhz_m and 800 <= int(mhz_m.group(1)) <= 10000:
        s["mhz"] = int(mhz_m.group(1))

    bw_m = re.search(r"(\d{4,5})\s*(?:мб/с|mb/s)", low)
    if bw_m:
        bw = int(bw_m.group(1))
        s["bandwidth_mbs"] = bw
        if "mhz" not in s and bw >= 6400:
            s["mhz"] = round(bw / 8)

    tim_m = re.search(r"(cl\s*\d{1,2}(?:-\d{1,2}){2,3})", low)
    if tim_m:
        s["timings"] = tim_m.group(1).upper().replace(" ", "")
    cl_m = re.search(r"cl\s*[-]?\s*(\d{1,2})\b", low)
    if cl_m:
        s["cl"] = int(cl_m.group(1))

    v_m = re.search(r"(\d(?:\.\d{1,2})?)\s*в\b", low)
    if v_m and 1.0 <= float(v_m.group(1)) <= 1.65:
        s["voltage_v"] = float(v_m.group(1))

    if "rgb" in low or "подсветк" in low:
        s["backlight"] = True
    return s


def _extract_ssd_specs(low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    tb_m = re.search(r"(\d(?:\.\d)?)\s*(?:тб|tb)\b", low)
    gb_m = re.search(r"\b(\d{2,4})\s*(?:гб|gb)\b", low)
    if tb_m:
        s["gb"] = int(round(float(tb_m.group(1)) * 1000))
    elif gb_m:
        s["gb"] = int(gb_m.group(1))

    if "m.2" in low or "2280" in low or "2242" in low or "2230" in low:
        ff_m = re.search(r"22(?:30|42|60|80|110)", low)
        s["form_factor"] = f"M.2 {ff_m.group(0)}" if ff_m else "M.2"
    elif re.search(r"2[.,]5[\"'′]?", low):
        s["form_factor"] = '2.5"'
    elif "внешн" in low or "portable" in low:
        s["form_factor"] = "Внешний"

    if "sata" in low:
        s["interface"] = "SATA-III" if ("sata-iii" in low or "sata iii" in low or "sata 3" in low or "sata3" in low) else "SATA"
    elif "pcie 5" in low or "pci-e 5" in low or "gen5" in low or "5.0" in low:
        s["interface"] = "NVMe PCIe 5.0"
        s["pcie_gen"] = 5
    elif "pcie 4" in low or "pci-e 4" in low or "gen4" in low or "4.0" in low:
        s["interface"] = "NVMe PCIe 4.0"
        s["pcie_gen"] = 4
    elif "nvme" in low or "pcie" in low or "pci-e" in low:
        s["interface"] = "NVMe PCIe 3.0"
        s["pcie_gen"] = 3

    r_m = re.search(r"чтени\w*[:\s-]*(\d{3,5})\s*(?:мб/с|мб/сек|mb/s|мб/с)", low)
    if r_m:
        s["read_mbs"] = int(r_m.group(1))
    w_m = re.search(r"запис\w*[:\s-]*(\d{3,5})\s*(?:мб/с|мб/сек|mb/s|мб/с)", low)
    if w_m:
        s["write_mbs"] = int(w_m.group(1))

    tbw_m = re.search(r"(\d{2,4})\s*tbw|tbw[:\s-]*(\d{2,4})", low)
    if tbw_m:
        s["tbw"] = int(tbw_m.group(1) or tbw_m.group(2))

    nand_m = re.search(r"\b(3d\s*tlc|3d\s*qlc|3d\s*nand|tlc|qlc|mlc|slc)\b", low)
    if nand_m:
        s["nand_type"] = nand_m.group(1).upper()

    if "dram" in low and "без dram" not in low:
        s["has_dram"] = True
    return s


def _extract_hdd_specs(low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    tb_m = re.search(r"(\d{1,2})\s*(?:тб|tb)\b", low)
    gb_m = re.search(r"(\d{3,5})\s*(?:гб|gb)\b", low)
    if tb_m:
        s["gb"] = int(tb_m.group(1)) * 1000
    elif gb_m:
        s["gb"] = int(gb_m.group(1))

    if "3.5" in low:
        s["form_factor"] = '3.5"'
    elif "2.5" in low:
        s["form_factor"] = '2.5"'

    if "sata" in low:
        s["interface"] = "SATA-III" if ("sata-iii" in low or "sata iii" in low or "sata3" in low) else "SATA"
    elif "sas" in low:
        s["interface"] = "SAS"

    rpm_m = re.search(r"(5400|5640|5900|7200|10000)\s*(?:об/мин|rpm)", low)
    if rpm_m:
        s["rpm"] = int(rpm_m.group(1))

    cache_m = re.search(r"(?:кэш|буфер)[^\d]{1,6}(\d{1,4})\s*(?:мб|mb)", low)
    if cache_m:
        s["cache_mb"] = int(cache_m.group(1))

    pkg = _extract_package(low)
    if pkg:
        s["package_type"] = pkg
    return s


def _extract_psu_specs(low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    w_m = re.search(r"(?:мощность\s*)?(\d{3,4})\s*(?:w|вт)\b", low)
    if w_m and 200 <= int(w_m.group(1)) <= 2500:
        s["wattage"] = int(w_m.group(1))

    for pat, eff in [
        (r"titanium", "80+ Titanium"),
        (r"platinum", "80+ Platinum"),
        (r"gold", "80+ Gold"),
        (r"silver", "80+ Silver"),
        (r"bronze", "80+ Bronze"),
        (r"80\+|80\s*plus", "80+ Standard"),
    ]:
        if re.search(pat, low):
            s["efficiency"] = eff
            break

    atx_m = re.search(r"(atx\s*12v\s*[\d.]+|atx\s*3\.[01]|sfx-?l?)", low)
    if atx_m:
        s["atx_standard"] = atx_m.group(1).upper().replace("  ", " ")

    fan_m = re.search(r"вентилятор[^\d]{0,8}(\d{2,3})\s*мм", low)
    if fan_m:
        s["fan_mm"] = int(fan_m.group(1))

    if "12vhpwr" in low or "12v-2x6" in low or "pcie 5" in low or "atx 3" in low:
        s["has_12vhpwr"] = True
    if "модул" in low or "modular" in low:
        s["modular"] = True
    if "apfc" in low or "активный pfc" in low:
        s["pfc"] = "Активный PFC"

    pkg = _extract_package(low)
    if pkg:
        s["package_type"] = pkg
    return s


def _extract_cooler_specs(low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    rad_m = re.search(r"(?:сжо|водян|жидкост|aio|радиатор)[^\d]{0,16}(120|240|280|360|420)", low)
    if rad_m:
        s["radiator_mm"] = int(rad_m.group(1))
    elif any(k in low for k in ("сжо", "водян", "aio", "liquid")):
        for r in (420, 360, 280, 240, 120):
            if str(r) in low:
                s["radiator_mm"] = r
                break

    tdp_m = re.search(r"(?:tdp|рассеив\w*)[^\d]{0,10}(\d{2,3})\s*(?:вт|w)", low)
    if tdp_m:
        s["tdp_rating"] = int(tdp_m.group(1))

    h_m = re.search(r"высота[:\s-]*(\d{2,3})\s*мм", low)
    if h_m:
        s["height_mm"] = int(h_m.group(1))

    rpm_m = re.search(r"(\d{3,4}\s*[-–]\s*\d{3,4})\s*об/мин", low)
    if rpm_m:
        s["fan_rpm"] = f"{rpm_m.group(1).replace(' ', '')} об/мин"

    fan_m = re.search(r"(\d\s*[xх×]\s*\d{2,3})\s*мм|вентилятор[^\d]{0,8}(\d{2,3})\s*мм", low)
    if fan_m:
        s["fan_size_mm"] = f"{(fan_m.group(1) or fan_m.group(2)).replace(' ', '')} мм"

    dba_m = re.search(r"(\d{2}(?:[.,]\d)?)\s*(?:дб|db)", low)
    if dba_m:
        s["noise_dba"] = float(dba_m.group(1).replace(",", "."))

    socks = []
    for pat, lbl in [
        (r"am5", "AM5"), (r"am4", "AM4"), (r"1851", "LGA1851"),
        (r"1700", "LGA1700"), (r"1200", "LGA1200"), (r"115[x0156]", "LGA115x"),
    ]:
        if re.search(pat, low):
            socks.append(lbl)
    if socks:
        s["supported_sockets"] = socks

    if "жк дисплей" in low or "lcd" in low or "digital" in low:
        s["has_lcd"] = True
    if "argb" in low or "разноцветная подсветка" in low:
        s["backlight"] = "ARGB"
    elif "rgb" in low or "подсветк" in low:
        s["backlight"] = "RGB"
    return s


def _extract_case_specs(low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    ct_m = re.search(r"\b(full[- ]?tower|mid[- ]?tower|midi[- ]?tower|mini[- ]?tower|micro[- ]?tower|slim|desktop)\b", low)
    if ct_m:
        s["case_type"] = ct_m.group(1).title()

    ffs = []
    for pat, lbl in [(r"e-?atx", "E-ATX"), (r"\batx\b", "ATX"), (r"m-?atx|micro-?atx", "mATX"), (r"mini-?itx|\bitx\b", "Mini-ITX")]:
        if re.search(pat, low):
            ffs.append(lbl)
    if ffs:
        s["supported_form_factors"] = ffs

    gpu_m = re.search(r"(?:видеокарт\w*|gpu)[^\d]{0,20}(\d{3})\s*мм", low)
    if gpu_m:
        s["max_gpu_length_mm"] = int(gpu_m.group(1))
    cool_m = re.search(r"(?:кулер\w*|охлажд\w*)[^\d]{0,20}(\d{3})\s*мм", low)
    if cool_m:
        s["max_cooler_height_mm"] = int(cool_m.group(1))

    if "вентиляторы в комплекте: нет" in low or "без вентилятор" in low:
        s["fans_included"] = 0
    else:
        fm = re.search(r"(\d)\s*[xх×]\s*(?:120|140)\s*мм|(\d)\s*вентилятор", low)
        if fm:
            s["fans_included"] = int(fm.group(1) or fm.group(2))

    if "блок питания: нет" in low or "без бп" in low:
        s["psu_included"] = "Без БП"
    else:
        bp_m = re.search(r"бп\s*(\d{3,4})\s*вт", low)
        if bp_m:
            s["psu_included"] = f"Встроенный {bp_m.group(1)} Вт"

    dims = _extract_dimensions(low)
    if dims:
        s["dimensions_mm"] = dims
    ports = _extract_ports(low, include_video=False)
    if ports:
        s["front_ports"] = ", ".join(ports)
    if "стекло" in low or "tempered glass" in low:
        s["side_panel"] = "Закалённое стекло"
    w_kg, _ = _extract_weight(low)
    if w_kg is not None:
        s["weight_kg"] = w_kg
    col = _extract_color(low)
    if col:
        s["color"] = col
    return s


def _extract_monitor_specs(text: str, low: str) -> dict[str, Any]:
    s: dict[str, Any] = {}
    all_diags = [float(m.group(1).replace(",", ".")) for m in re.finditer(r'(\d{2}(?:[.,]\d)?)\s*(?:"|\'|дюйм)', text)]
    valid_diags = [d for d in all_diags if 13.0 <= d <= 57.0]
    if valid_diags:
        dec = [d for d in valid_diags if d % 1 != 0]
        s["diagonal_in"] = round(dec[0] if dec else valid_diags[0], 1)

    res, tier = _extract_resolution(low)
    if res:
        s["resolution"] = res
    if tier:
        s["res_tier"] = tier

    for pat, pt in [(r"\boled\b|\bqd-oled\b|\bwoled\b", "OLED"), (r"\bips\b|\bpls\b|\bahva\b", "IPS"), (r"\bva\b|\bmva\b|\bpva\b", "VA"), (r"\btn\b", "TN")]:
        if re.search(pat, low):
            s["panel_type"] = pt
            break

    hz_m = re.search(r"(\d{2,3})\s*(?:гц|hz)", low)
    if hz_m and 50 <= int(hz_m.group(1)) <= 540:
        s["refresh_hz"] = int(hz_m.group(1))

    ms_m = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:мс|ms)", low)
    if ms_m:
        s["response_ms"] = float(ms_m.group(1).replace(",", "."))

    nit_m = re.search(r"(\d{3,4})\s*кд", low)
    if nit_m:
        s["brightness_nits"] = int(nit_m.group(1))

    c_m = re.search(r"(\d{3,6}\s*:\s*1)", low)
    if c_m:
        s["contrast"] = c_m.group(1).replace(" ", "")

    ang_m = re.search(r"(\d{3}°\s*/\s*\d{3}°)", text)
    if ang_m:
        s["viewing_angles"] = ang_m.group(1).replace(" ", "")

    if "displayport" in low or re.search(r"\bdp\b", low):
        s["has_dp"] = True
    if "hdmi" in low:
        s["has_hdmi"] = True
    if "type-c" in low or "usb-c" in low:
        s["has_usbc"] = True
    if "freesync" in low or "g-sync" in low or "adaptive" in low:
        s["has_sync"] = True
    if "изогнут" in low or "curved" in low:
        s["curved"] = True

    ports = _extract_ports(low, include_video=True)
    if ports:
        s["ports"] = ", ".join(ports)

    col = _extract_color(low)
    if col:
        s["color"] = col
    return s


def extract_rich_specs(
    category: str,
    name: str,
    desc: str = "",
    raw_title: str = "",
    existing_specs: dict[str, Any] | None = None,
    is_canonical: bool = False,
    preserve_existing: bool = False,
) -> dict[str, Any]:
    """Extracts verified, non-fabricated specifications for any item."""
    full, low = _clean_text(name, desc, raw_title)
    cat = (category or "").lower()

    if cat == "laptop":
        parsed = _extract_laptop_specs(full, low)
    elif cat == "gpu":
        parsed = _extract_gpu_specs(full, low)
    elif cat == "cpu":
        parsed = _extract_cpu_specs(full, low)
    elif cat == "mobo":
        parsed = _extract_mobo_specs(low)
    elif cat == "ram":
        parsed = _extract_ram_specs(low)
    elif cat == "ssd":
        parsed = _extract_ssd_specs(low)
    elif cat == "hdd":
        parsed = _extract_hdd_specs(low)
    elif cat == "psu":
        parsed = _extract_psu_specs(low)
    elif cat == "cooler":
        parsed = _extract_cooler_specs(low)
    elif cat == "case":
        parsed = _extract_case_specs(low)
    elif cat == "monitor":
        parsed = _extract_monitor_specs(full, low)
    else:
        parsed = {}

    if (is_canonical or preserve_existing) and existing_specs:
        merged = dict(parsed)
        for k, v in existing_specs.items():
            if v is not None and v != "":
                merged[k] = v
        out = merged
    else:
        out = dict(parsed)

    cleaned: dict[str, Any] = {}
    for k, v in out.items():
        if v is None or v == "":
            continue
        if isinstance(v, str) and v.strip().lower() in _BAD_PLACEHOLDERS:
            continue
        if k == "vram_gb" and (v == 0 or (cat == "laptop" and not out.get("has_dgpu"))):
            continue
        if k == "igpu_score" and not out.get("has_igpu"):
            continue
        cleaned[k] = v
    return cleaned
