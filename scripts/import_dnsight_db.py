"""Idempotent ETL importer from dnsight/dnsight.db (DNS-shop SQLite) into KONFIG.

Reads DNS-shop products, structured attributes (312k rows), PassMark/formula scores,
and real multi-day price_history from dnsight/dnsight.db (read-only), performs
3-tier matching/merging against KONFIG's canonical PC builder models and existing
multi-store items, normalizes category scores & 0-100 benefits via engine/methodology.py,
writes compact multi-row SQL upsert batches into data/dns_import_batches/, and can
apply batches to local or remote Cloudflare D1 via Wrangler.
"""

from __future__ import annotations

import argparse
import datetime
import glob
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
BATCH_DIR = DATA_DIR / "dns_import_batches"
DNSIGHT_DB = ROOT / "dnsight" / "dnsight.db"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.live_stores import (  # noqa: E402
    RawStoreListing,
    canonical_specificity,
    matches_canonical_model,
    select_best_canonical_model,
    validate_canonical_specs,
)
from engine.methodology import normalize_sqlite_catalog  # noqa: E402
from engine.price_stats import compute_weighted_median_90d  # noqa: E402
from engine.spec_extractor import extract_rich_specs  # noqa: E402
from scripts.d1_budget import D1BudgetExceededError, D1DailyBudget, abort_on_budget  # noqa: E402

TYPE_TO_CAT = {
    "CPU": "cpu",
    "GPU": "gpu",
    "Motherboard": "mobo",
    "RAM": "ram",
    "Cooler": "cooler",
    "PSU": "psu",
    "Case": "case",
}

BRAND_ALIASES: dict[str, str] = {
    "ardor gaming": "Ardor",
    "ardor": "Ardor",
    "coolermaster": "Cooler Master",
    "cooler master": "Cooler Master",
    "siliconpower": "Silicon Power",
    "silicon power": "Silicon Power",
    "teamgroup": "TeamGroup",
    "team group": "TeamGroup",
    "team": "TeamGroup",
    "geometric future": "Geometric Future",
    "geometric": "Geometric Future",
    "zone 51": "Zone 51",
    "zone": "Zone 51",
    "lian li": "Lian Li",
    "fractal design": "Fractal Design",
    "be quiet!": "be quiet!",
    "be quiet": "be quiet!",
    "super flower": "Super Flower",
    "western digital": "WD",
    "wd": "WD",
    "sk hynix": "SK hynix",
    "hynix": "SK hynix",
    "ud858": "AGI",
    "zadak": "Zadak",
    "asgard": "Asgard",
    "klevv": "KLEVV",
    "neo forza": "Neo Forza",
    "power color": "PowerColor",
    "powercolor": "PowerColor",
    "in win": "InWin",
    "inwin": "InWin",
    "inwir": "InWin",
    "1stplayer": "1STPLAYER",
    "id-cooling": "ID-Cooling",
    "pccooler": "PCCooler",
    "deepcool": "DeepCool",
    "thermalright": "Thermalright",
    "thermaltake": "Thermaltake",
    "kfa2": "KFA2",
    "zotac": "ZOTAC",
    "inno3d": "INNO3D",
    "gainward": "Gainward",
    "colorful": "Colorful",
    "maxsun": "Maxsun",
    "biostar": "BIOSTAR",
    "asrock": "ASRock",
    "asus": "ASUS",
    "gigabyte": "Gigabyte",
    "msi": "MSI",
    "palit": "Palit",
    "sapphire": "Sapphire",
    "xfx": "XFX",
    "pny": "PNY",
    "leadtek": "Leadtek",
    "afox": "AFOX",
    "yeston": "Yeston",
    "sinotex": "Sinotex",
    "matrox": "Matrox",
    "machinist": "Machinist",
    "huananzhi": "Huananzhi",
    "supermicro": "SuperMicro",
    "foxconn": "Foxconn",
    "advantech": "Advantech",
    "amd": "AMD",
    "intel": "Intel",
    "nvidia": "NVIDIA",
    "kingston": "Kingston",
    "samsung": "Samsung",
    "crucial": "Crucial",
    "micron": "Micron",
    "adata": "Adata",
    "xpg": "XPG",
    "patriot": "Patriot",
    "g.skill": "G.Skill",
    "apacer": "Apacer",
    "transcend": "Transcend",
    "netac": "Netac",
    "kioxia": "Kioxia",
    "solidigm": "Solidigm",
    "lexar": "Lexar",
    "hiksemi": "Hiksemi",
    "hikvision": "Hikvision",
    "dahua": "Dahua",
    "goodram": "Goodram",
    "kingspec": "KingSpec",
    "sandisk": "SanDisk",
    "mushkin": "Mushkin",
    "smartbuy": "Smartbuy",
    "seagate": "Seagate",
    "toshiba": "Toshiba",
    "synology": "Synology",
    "agi": "AGI",
    "qumo": "QUMO",
    "verbatim": "Verbatim",
    "hspd": "HSPD",
    "kingprice": "KingPrice",
    "phison": "Phison",
    "pascari": "Pascari",
    "biwin": "Biwin",
    "acer": "Acer",
    "hp": "HP",
    "dell": "Dell",
    "lenovo": "Lenovo",
    "huawei": "Huawei",
    "aoc": "AOC",
    "corsair": "Corsair",
    "nzxt": "NZXT",
    "seasonic": "Seasonic",
    "chieftec": "Chieftec",
    "cougar": "Cougar",
    "zalman": "Zalman",
    "montech": "Montech",
    "arctic": "Arctic",
    "noctua": "Noctua",
    "aerocool": "AeroCool",
    "fsp": "FSP",
    "enermax": "Enermax",
    "exegate": "ExeGate",
    "ocypus": "Ocypus",
    "ginzzu": "GiNZZU",
    "jonsbo": "JONSBO",
    "xastra": "XASTRA",
    "formula": "Formula",
    "dexp": "DEXP",
    "phanteks": "Phanteks",
    "silverstone": "SilverStone",
    "gamemax": "GameMax",
    "darkflash": "DarkFlash",
    "powercase": "PowerCase",
    "crown": "Crown",
    "evercool": "Evercool",
    "scythe": "Scythe",
    "valkyrie": "Valkyrie",
    "sama": "SAMA",
    "hyte": "HYTE",
    "antec": "Antec",
    "segotep": "Segotep",
    "bitfenix": "BitFenix",
    "apnx": "APNX",
    "pentawave": "PentaWave",
    "tryx": "TRYX",
    "gamdias": "Gamdias",
    "xigmatek": "Xigmatek",
    "raijintek": "Raijintek",
    "foxline": "Foxline",
    "gembird": "Gembird",
    "3cott": "3Cott",
    "accord": "Accord",
    "caseguru": "CaseGuru",
    "vinga": "Vinga",
    "qube": "QUBE",
    "2e": "2E",
    "alseye": "ALSEYE",
    "cryorig": "Cryorig",
    "ekwb": "EKWB",
    "powerman": "Powerman",
    "hipro": "HIPRO",
    "delta": "Delta",
    "iron pride": "Iron Pride",
    "xilence": "Xilence",
    "azerty": "Azerty",
    "uphere": "upHere",
    "bloody": "Bloody",
    "a4tech": "A4Tech",
    "sudokoo": "Sudokoo",
    "4fan": "4FAN",
    "redragon": "Redragon",
    "zircon": "Zircon",
    "lamptron": "Lamptron",
    "gelid": "Gelid",
    "acd": "ACD",
    "azza": "AZZA",
    "iota": "IOTA",
    "horizont": "Horizont",
    "aceline": "Aceline",
    "airmax": "Airmax",
    "iceberg": "Iceberg",
    "raskat": "Raskat",
    "gmng": "GMNG",
    "cbr": "CBR",
    "digma": "Digma",
    "defender": "Defender",
    "oklick": "Oklick",
    "sven": "Sven",
    "canyon": "Canyon",
    "chuwi": "Chuwi",
    "thunderobot": "Thunderobot",
    "гравитон": "Гравитон",
}

SORTED_BRAND_KEYS = sorted(BRAND_ALIASES.keys(), key=len, reverse=True)
BAD_BRAND_TOKENS = {
    "для", "гб", "gb", "тб", "tb", "оперативная", "память", "sata", "atx",
    "m.2", "nvme", "pcie", "графический", "процессор", "видеокарта", "корпус",
    "блок", "питания", "кулер", "система", "охлаждения", "комплект", "ddr3",
    "ddr3l", "ddr4", "ddr5", "sodimm", "so-dimm", "dimm", "udimm", "rdimm", "cudimm", "lrdimm", "серверная", "oem", "box", "2.5",
}


def sql_str(val: Any) -> str:
    s = "" if val is None else str(val)
    return "'" + s.replace("'", "''") + "'"


def safe_json(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


def delta_hash(price: int, in_stock: bool, store_name: str = "", url: str = "") -> str:
    del store_name, url
    return f"{int(price)}|{1 if in_stock else 0}"


def parse_first_float(val: str | None) -> float | None:
    if not val:
        return None
    m = re.search(r"(\d+(?:[.,]\d+)?)", str(val))
    return float(m.group(1).replace(",", ".")) if m else None


def parse_first_int(val: str | None) -> int | None:
    f = parse_first_float(val)
    return int(round(f)) if f is not None else None


def norm_socket(raw: str | None) -> str | None:
    if not raw:
        return None
    s = raw.strip().upper().replace("SOCKET ", "")
    m_lga = re.search(r"LGA\s*(\d{3,4}(?:-V\d)?)", s)
    if m_lga:
        return f"LGA{m_lga.group(1)}"
    m_am = re.search(r"\b(AM[345]\+?|FM2\+?|TR4|STRX4|STR5)\b", s)
    if m_am:
        return m_am.group(1)
    return raw.strip()


def norm_mpn(mpn: str) -> str:
    return re.sub(r"[^A-Z0-9]+", "", (mpn or "").upper())


def is_synth_mpn(mpn: str | None) -> bool:
    u = (mpn or "").strip().upper()
    return (not u) or u.startswith(("CD-", "KNS-", "DNS-"))


CANONICAL_CPU_CHIP_ALIASES: dict[str, str] = {
    "cpu:intel:core ultra 5 245kf": "cpu_ultra5_245kf",
    "cpu:intel:core ultra 7 265kf": "cpu_ultra7_265k",
    "cpu:intel:core ultra 7 265k": "cpu_ultra7_265k",
}


def cpu_chip_key(brand: str, name: str) -> str:
    s = (name or "").lower().replace("ё", "е")
    s = re.sub(r"^процессор\s+", "", s)
    s = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", s)
    s = re.sub(
        r"\b(oem|box|mpk|tray|wof|woz|bulk|retail|кулер|с\s+кулером|без\s+кулера|w/o\s+cooler|processor)\b",
        " ",
        s,
    )
    s = re.sub(r"\b(intel|amd)\b", " ", s)
    s = re.sub(r"\b(i[3579])\s+(\d{4,5}[a-z]{0,3})\b", r"\1-\2", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    br = (brand or "").lower().strip()
    if any(w in s for w in ("ryzen", "athlon", "epyc", "threadripper", "fx ")):
        br = "amd"
    elif "core" in s or "xeon" in s or "celeron" in s or "pentium" in s or re.search(r"\bi[3579]\b", s):
        br = "intel"
    return f"cpu:{br}:{s}"


def clean_sku_title(cat: str, name: str) -> str:
    s = (name or "").lower().replace("ё", "е")
    s = re.sub(
        r"^(?:процессор|видеокарта|материнская плата|оперативная память|модуль памяти|блок питания|корпус|"
        r"кулер для процессора|кулер|система жидкостного охлаждения|сжо|накопитель|ssd накопитель|"
        r"твердотельный накопитель|жесткий диск|hdd)\s+",
        "",
        s,
    )
    s = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", s)
    if cat == "gpu":
        s = re.sub(r"\b(geforce|radeon|nvidia|amd|retail|oem|bulk)\b", " ", s)
    s = re.sub(r"[^a-z0-9а-я]+", " ", s).strip()
    return s


def non_canon_gpu_sig(brand: str, name: str, specs: dict[str, Any]) -> tuple[str, str, int]:
    vr = int(specs.get("vram_gb") or 0)
    return ((brand or "").lower().strip(), clean_sku_title("gpu", name), vr)


def exact_sku_spec_sig(cat: str, brand: str, name: str, specs: dict[str, Any]) -> tuple[str, str, tuple[Any, ...]]:
    sp = specs or {}
    if cat == "mobo":
        spec_k: tuple[Any, ...] = (sp.get("socket"), sp.get("chipset"), sp.get("ram_type"), bool(sp.get("has_wifi")), sp.get("form_factor"))
    elif cat == "ram":
        spec_k = (sp.get("ram_type"), sp.get("gb"), sp.get("sticks"), sp.get("mhz"), sp.get("form_factor"))
    elif cat in ("ssd", "hdd"):
        spec_k = (sp.get("gb"), sp.get("interface"), sp.get("form_factor"))
    elif cat == "psu":
        spec_k = (sp.get("wattage"), sp.get("efficiency") or sp.get("cert"), sp.get("modular"))
    elif cat == "cooler":
        spec_k = (sp.get("type"), sp.get("radiator_mm"), sp.get("tdp_rating"))
    else:
        spec_k = (sp.get("form_factor") or sp.get("case_type"), str(sp.get("color") or "").lower())
    return ((brand or "").lower().strip(), clean_sku_title(cat, name), spec_k)


def match_dns_canonical(
    cat: str,
    clean_name: str,
    raw_name: str,
    brand: str,
    price: int,
    is_active: int,
    url: str,
    specs: dict[str, Any],
    canon_by_cat: dict[str, list[dict[str, Any]]],
) -> tuple[str | None, bool]:
    """Matches a DNS product to a canonical PC builder model.

    Returns (canonical_id, eligible_for_live_snapshot).
    Fixes CPU DDR5-5600 false matches (matches against clean_name without spec brackets)
    and Russian VRAM spacing ('16 ГБ' -> '16gb') + RTX 5090 32GB price spikes.
    """
    if cat not in canon_by_cat:
        return None, False
    if cat == "ram":
        ff = str(specs.get("form_factor") or "").upper()
        if (
            ff in ("SO-DIMM", "RDIMM", "LRDIMM")
            or specs.get("is_rdimm")
            or specs.get("is_ecc")
            or "ecc" in raw_name.lower()
            or "серверн" in raw_name.lower()
        ):
            return None, False

        rt = str(specs.get("ram_type") or "").upper()
        gb = int(specs.get("gb") or 0)
        sticks = int(specs.get("sticks") or 0)
        mhz = int(specs.get("mhz") or 0)

        struct_cid: str | None = None
        if rt == "DDR4" and mhz >= 3000:
            if gb == 16 and sticks == 1:
                struct_cid = "ram_ddr4_16_1stick_trap"
            elif gb == 16 and sticks == 2:
                struct_cid = "ram_ddr4_16_2x8"
            elif gb == 32 and sticks == 2:
                struct_cid = "ram_ddr4_32_2x16"
            elif gb == 64 and sticks == 2:
                struct_cid = "ram_ddr4_64_2x32"
        elif rt == "DDR5" and sticks == 2:
            if gb == 32 and 5200 <= mhz <= 5600:
                struct_cid = "ram_ddr5_32_5600"
            elif gb == 32 and mhz == 6000:
                struct_cid = "ram_ddr5_32_6000"
            elif gb == 32 and mhz == 6400:
                struct_cid = "ram_ddr5_32_6400"
            elif gb == 48 and 5600 <= mhz <= 6400:
                struct_cid = "ram_ddr5_48_6000"
            elif gb == 64 and 5600 <= mhz <= 6400:
                struct_cid = "ram_ddr5_64_6000"

        if struct_cid:
            cm_match = next((cm for cm in canon_by_cat["ram"] if cm["id"] == struct_cid), None)
            if cm_match is not None and validate_canonical_specs("ram", raw_name, cm_match, specs):
                mr = cm_match.get("match_rules") or {}
                min_p = int(mr.get("min_price") or 0)
                max_p = int(mr.get("max_price") or 10_000_000)
                return struct_cid, bool(is_active == 1 and min_p <= price <= max_p)

    if cat == "cpu":
        ckey = cpu_chip_key(brand, clean_name)
        alias_cid = CANONICAL_CPU_CHIP_ALIASES.get(ckey)
        if alias_cid:
            return alias_cid, bool(is_active == 1 and 500 <= price <= 150000)
        title_for_match = clean_name
    elif cat == "gpu":
        norm_g = re.sub(r"(\d+)\s*гб", r"\1gb", raw_name, flags=re.IGNORECASE)
        low_g = norm_g.lower()
        # Match all 32GB non-China RTX 5090 cards cleanly to gpu_rtx_5090
        if "rtx" in low_g and re.search(r"(?<![a-z0-9])5090(?![a-z0-9])", low_g) and not re.search(r"5090\s*d|5090d", low_g):
            vr = int(specs.get("vram_gb") or 0)
            if vr == 32 or "32gb" in re.sub(r"\s+", "", low_g):
                return "gpu_rtx_5090", bool(is_active == 1 and 400000 <= price <= 900000)
        title_for_match = norm_g
    else:
        title_for_match = raw_name

    # Strict live check first (select single most-specific canonical archetype per SKU, K01/K07)
    strict_lst = RawStoreListing(
        store_id="dns",
        store_name="DNS",
        category=cat,
        raw_title=title_for_match,
        price=price,
        in_stock=True,
        url=url,
    )
    strict_winner = select_best_canonical_model(strict_lst, canon_by_cat[cat], parsed_specs=specs)
    if strict_winner:
        return strict_winner["id"], bool(is_active == 1)

    # Relaxed dedup check across all PC categories (prevents duplicate *_dns_* rows for matched canonical models, K07)
    relaxed_models = [
        {**cm, "match_rules": {**(cm.get("match_rules") or {}), "min_price": 500, "max_price": 2500000}}
        for cm in canon_by_cat[cat]
    ]
    relaxed_winner = select_best_canonical_model(strict_lst, relaxed_models, parsed_specs=specs)
    if relaxed_winner:
        return relaxed_winner["id"], False
    return None, False


def detect_dns_brand(raw_name: str, model_attr: str = "", mpn: str = "") -> str:
    if (mpn or "").strip().upper().startswith("AGI"):
        return "AGI"
    for candidate in (model_attr, raw_name):
        if not candidate:
            continue
        low = candidate.lower().replace("ё", "е")
        for key in SORTED_BRAND_KEYS:
            pat = rf"(?<![a-zа-я0-9]){re.escape(key)}(?![a-zа-я0-9])"
            if re.search(pat, low):
                return BRAND_ALIASES[key]

    cleaned = re.sub(
        r"^(?:процессор|видеокарта|материнская плата|(?:серверная\s+)?оперативная память|кулер для процессора|"
        r"система охлаждения|комплект для сборки сжо|блок питания|корпус|накопитель|"
        r"\d+\s*(?:гб|тб|gb|tb)\s*(?:2\.5\"?\s*sata|ssd\s*m\.2|msata|pcie)?\s*накопитель|"
        r"жесткий диск)\s+",
        "",
        raw_name.strip(),
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"^(?:ddr\d\w*|sodimm|so-dimm|udimm|rdimm|cudimm|lrdimm|dimm|sata|m\.2|nvme)\s+", "", cleaned, flags=re.IGNORECASE)
    for tok in re.split(r"[\s/(),\[\]]+", cleaned):
        t = tok.strip()
        if len(t) >= 2 and t.lower() not in BAD_BRAND_TOKENS and not t[0].isdigit():
            return t[:24]
    return "Другой"


def extract_dns_mpn(pid: int, raw_name: str, attrs: dict[str, str]) -> str:
    raw_code = (attrs.get("Код производителя") or "").strip().strip("[]").strip()
    if raw_code and raw_code.lower() not in ("нет", "n/a", "-", "отсутствует"):
        return raw_code.upper()[:48]
    for m in re.finditer(r"\[([A-Za-z0-9][A-Za-z0-9\-/._ ]{4,32})\]", raw_name):
        cand = m.group(1).strip()
        low = cand.lower()
        if any(tok in low for tok in ("lga", "am4", "am5", "ггц", "мгц", "вт", "гб", "тб", "oem", "box")):
            continue
        if any(c.isdigit() for c in cand) and any(c.isalpha() for c in cand):
            return cand.upper()[:48]
    return f"DNS-{pid}"


def clean_dns_name_and_desc(raw_name: str, mpn: str) -> tuple[str, str]:
    text = re.sub(r"\s+", " ", (raw_name or "").strip())
    desc_parts: list[str] = []

    # Trailing spec summary block like "[AM5, 8-ядерный, ...]"
    tail_m = re.search(r"\s*\[([^\]]{12,})\]\s*$", text)
    if tail_m:
        inner = tail_m.group(1).strip()
        if "," in inner or re.search(r"(?:МГц|ГГц|ГБ|ТБ|Вт|мм|дБ|бит|PIN|PCIe|DDR|SATA|NVMe|ATX|AM4|AM5|LGA)", inner, re.I):
            desc_parts.append(inner)
            text = text[: tail_m.start()].strip()

    # Remove redundant [MPN] bracket from display title when it equals extracted mpn
    if mpn and not mpn.startswith("DNS-"):
        esc_mpn = re.escape(mpn)
        text = re.sub(rf"\s*\[{esc_mpn}\]", "", text, flags=re.IGNORECASE).strip()

    # Collapse any duplicate spaces left behind
    clean_name = re.sub(r"\s+", " ", text).strip()
    if len(clean_name) < 8:
        clean_name = re.sub(r"\s+", " ", (raw_name or "").strip())

    description = ", ".join(desc_parts)[:320]
    return clean_name, description


def _norm_model_sig(cat: str, text: str) -> str:
    s = (text or "").lower().replace("ё", "е")
    s = re.sub(r"\[[^\]]*\]", " ", s)
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(
        r"^(?:материнская плата|видеокарта|процессор|оперативная память|кулер для процессора|"
        r"система охлаждения|комплект для сборки сжо|блок питания|корпус|ssd накопитель|"
        r"накопитель ssd|жесткий диск|hdd)\s+",
        "",
        s,
    )
    if cat == "case":
        s = re.sub(r"\b(?:mid-?tower|mini-?tower|full-?tower|atx|matx|micro-atx|mini-itx|без\s*бп)\b", " ", s)
    else:
        s = re.sub(
            r"\b(?:oem|box|tray|mpk|retail|черный|белый|серый|black|white|silver|grey|gray|"
            r"am4|am5|lga\s*\d+|s\d{4}|socket\s*\d+)\b",
            " ",
            s,
        )
    toks = re.findall(r"[a-z0-9]+", s)
    return " ".join(toks[:7])


def extract_dns_structured_specs(
    cat: str,
    raw_name: str,
    description: str,
    attrs: dict[str, str],
) -> dict[str, Any]:
    """Maps structured DNS-shop attributes to KONFIG's normalized specs schema."""
    s: dict[str, Any] = {}
    low_name = raw_name.lower().replace("ё", "е")

    if cat == "cpu":
        sk = norm_socket(attrs.get("Сокет"))
        if sk:
            s["socket"] = sk
        cores = parse_first_int(attrs.get("Общее количество ядер"))
        if cores:
            s["cores"] = cores
        threads = parse_first_int(attrs.get("Максимальное число потоков"))
        if threads:
            s["threads"] = threads
        base_clk = parse_first_float(attrs.get("Базовая частота процессора"))
        if base_clk:
            s["base_clock_ghz"] = base_clk
        boost_clk = parse_first_float(attrs.get("Максимальная частота в турбо режиме"))
        if boost_clk:
            s["boost_clock_ghz"] = boost_clk
        if attrs.get("Объем кэша L2"):
            s["l2_cache"] = attrs["Объем кэша L2"].strip()
        if attrs.get("Объем кэша L3"):
            s["l3_cache"] = attrs["Объем кэша L3"].strip()
        base_tdp = parse_first_int(attrs.get("Базовое тепловыделение"))
        max_tdp = parse_first_int(attrs.get("Тепловыделение (TDP)"))
        if base_tdp:
            s["tdp"] = base_tdp
            if max_tdp and max_tdp > base_tdp:
                s["pl2_tdp"] = max_tdp
            else:
                s["pl2_tdp"] = base_tdp
        elif max_tdp:
            s["tdp"] = max_tdp
            s["pl2_tdp"] = max_tdp
        pcie_v = parse_first_float(attrs.get("Встроенный контроллер PCI Express"))
        if pcie_v:
            s["pcie_gen"] = int(round(pcie_v))
        lanes = parse_first_int(attrs.get("Число линий PCI Express"))
        if lanes:
            s["pcie_lanes"] = lanes
        igpu_raw = (attrs.get("Интегрированное графическое ядро") or "").lower()
        if igpu_raw:
            s["has_igpu"] = "есть" in igpu_raw
        if attrs.get("Тип памяти"):
            s["ram_type"] = attrs["Тип памяти"].strip()
        max_ram = parse_first_int(attrs.get("Максимально поддерживаемый объем памяти"))
        if max_ram:
            s["max_ram_gb"] = max_ram
        if attrs.get("Ядро"):
            s["architecture"] = attrs["Ядро"].strip()
        nm = parse_first_int(attrs.get("Техпроцесс"))
        if nm and nm <= 45:
            s["process_nm"] = nm
        if s.get("tdp"):
            tdp_val = int(s["tdp"])
            pl2_val = int(s.get("pl2_tdp") or tdp_val)
            s["required_vrm_tier"] = 4 if pl2_val >= 200 else (3 if pl2_val >= 140 else (2 if tdp_val >= 95 or (cores or 0) >= 8 else 1))

    elif cat == "gpu":
        chip = attrs.get("Графический процессор") or raw_name
        clow = chip.lower()
        if any(k in clow for k in ("geforce", "rtx", "gtx", "gt ", "quadro", "nvidia", "l40", "tesla")):
            s["vendor"] = "NVIDIA"
            s["has_cuda"] = True
        elif any(k in clow for k in ("radeon", "rx ", "amd")):
            s["vendor"] = "AMD"
            s["has_cuda"] = False
        elif "arc" in clow or "intel" in clow:
            s["vendor"] = "Intel"
            s["has_cuda"] = False
        if attrs.get("Графический процессор"):
            s["gpu_model"] = attrs["Графический процессор"].strip()
        vram_raw = attrs.get("Объем видеопамяти") or ""
        if "мб" in vram_raw.lower() or "mb" in vram_raw.lower():
            mb = parse_first_int(vram_raw)
            if mb:
                s["vram_gb"] = max(1, round(mb / 1024))
        else:
            vram = parse_first_int(vram_raw)
            if vram:
                s["vram_gb"] = vram
        if attrs.get("Тип памяти"):
            s["vram_type"] = attrs["Тип памяти"].strip().upper()
        bus = parse_first_int(attrs.get("Разрядность шины памяти"))
        if bus:
            s["bus_width_bit"] = bus
        core_mhz = parse_first_int(attrs.get("Штатная частота работы видеочипа")) or parse_first_int(attrs.get("Турбочастота"))
        if core_mhz:
            s["core_clock_mhz"] = core_mhz
        mem_mhz = parse_first_int(attrs.get("Эффективная частота памяти"))
        if mem_mhz:
            s["mem_clock_mhz"] = mem_mhz
        bw = parse_first_float(attrs.get("Максимальная пропускная способность памяти"))
        if bw:
            s["mem_bw_gbs"] = round(bw, 1)
        pcie_v = parse_first_float(attrs.get("Интерфейс подключения"))
        if pcie_v:
            s["pcie_gen"] = int(round(pcie_v))
        length_mm = parse_first_int(attrs.get("Длина видеокарты"))
        if length_mm:
            s["length_mm"] = length_mm
        tdp = parse_first_int(attrs.get("Потребляемая мощность"))
        if tdp:
            s["tdp"] = tdp
        rec_psu = parse_first_int(attrs.get("Рекомендуемый блок питания"))
        if rec_psu:
            s["recommended_psu_w"] = rec_psu
        pwr_conn = (attrs.get("Разъемы дополнительного питания") or "").lower()
        if pwr_conn:
            s["needs_12vhpwr"] = "16 pin" in pwr_conn or "12vhpwr" in pwr_conn or "12v-2x6" in pwr_conn
            if "6+2 pin" in pwr_conn or "8 pin" in pwr_conn:
                m8 = re.search(r"(\d+)\s*[xх×]\s*(?:8|6\+2)\s*pin", pwr_conn)
                s["pcie_8pin"] = int(m8.group(1)) if m8 else 1
            else:
                s["pcie_8pin"] = 0
        if attrs.get("Тип и количество видеоразъемов"):
            s["outputs"] = attrs["Тип и количество видеоразъемов"].strip()
        if attrs.get("Микроархитектура"):
            s["architecture"] = attrs["Микроархитектура"].strip()
        if attrs.get("Цвет"):
            s["color"] = attrs["Цвет"].strip().capitalize()

    elif cat == "mobo":
        sk = norm_socket(attrs.get("Сокет"))
        if sk:
            s["socket"] = sk
        chip_m = re.search(r"\b(?:AMD|Intel)\s+([A-Z]\d{3}[A-Z]?)\b", raw_name, re.I)
        if not chip_m:
            chip_m = re.search(r"\b([ABXHZ]\d{3}[AE]?)(?:M|I)?(?=[-/\s\]]|$)", raw_name, re.I)
        if chip_m:
            s["chipset"] = chip_m.group(1).upper()
        ff_raw = (attrs.get("Форм-фактор") or "").lower()
        if "mini-itx" in ff_raw or "itx" in ff_raw:
            s["form_factor"] = "Mini-ITX"
        elif "micro-atx" in ff_raw or "matx" in ff_raw:
            s["form_factor"] = "mATX"
        elif "e-atx" in ff_raw or "eatx" in ff_raw:
            s["form_factor"] = "E-ATX"
        elif "atx" in ff_raw:
            s["form_factor"] = "ATX"
        mem_raw = (attrs.get("Тип поддерживаемой памяти") or "").upper()
        if "DDR5" in mem_raw:
            s["ram_type"] = "DDR5"
        elif "DDR4" in mem_raw:
            s["ram_type"] = "DDR4"
        elif "DDR3" in mem_raw:
            s["ram_type"] = "DDR3"
        slots = parse_first_int(attrs.get("Количество слотов памяти"))
        if slots:
            s["ram_slots"] = slots
        max_ram = parse_first_int(attrs.get("Максимальный объем памяти"))
        if max_ram:
            s["max_ram_gb"] = max_ram
        m2 = parse_first_int(attrs.get("Количество разъемов M.2"))
        if m2 is not None:
            s["m2_slots"] = m2
        sata = parse_first_int(attrs.get("Количество портов SATA"))
        if sata is not None:
            s["sata_ports"] = sata
        pcie_v = parse_first_float(attrs.get("Версия PCI Express"))
        if pcie_v:
            s["pcie_gen"] = int(round(pcie_v))
        wifi_raw = (attrs.get("Стандарт Wi-Fi") or "").strip().lower()
        s["has_wifi"] = bool(wifi_raw and wifi_raw != "нет")
        if attrs.get("Скорость сетевого адаптера"):
            s["lan_speed"] = attrs["Скорость сетевого адаптера"].strip()
        phases_raw = attrs.get("Количество фаз питания") or ""
        phase_nums = [int(x) for x in re.findall(r"\d+", phases_raw)]
        total_phases = sum(phase_nums) if phase_nums else 0
        has_vrm_hs = "vrm" in (attrs.get("Пассивное охлаждение") or "").lower()
        if total_phases >= 18:
            s["vrm_tier"] = 5
        elif total_phases >= 14:
            s["vrm_tier"] = 4
        elif total_phases >= 10:
            s["vrm_tier"] = 3
        elif total_phases >= 7 or has_vrm_hs:
            s["vrm_tier"] = 2
        else:
            s["vrm_tier"] = 1
        if attrs.get("Цвет"):
            s["color"] = attrs["Цвет"].strip().capitalize()

    elif cat == "ram":
        rt = (attrs.get("Тип памяти") or "").strip().upper()
        if rt:
            s["ram_type"] = "DDR3" if rt == "DDR3L" else rt
        mod_type = (attrs.get("Тип модуля памяти") or "").strip().upper()
        tip_low = (attrs.get("Тип") or "").lower()
        reg_mem = (attrs.get("Регистровая память") or "").strip().lower()
        ecc_mem = (attrs.get("ECC-память") or "").strip().lower()
        if (
            "sodimm" in low_name
            or "so-dimm" in low_name
            or "so-dimm" in (attrs.get("Форм-фактор") or "").lower()
            or mod_type in ("SO-DIMM", "SODIMM")
        ):
            s["form_factor"] = "SO-DIMM"
        elif (
            mod_type in ("RDIMM", "LRDIMM")
            or "rdimm" in low_name
            or "lrdimm" in low_name
            or reg_mem == "есть"
            or "серверн" in tip_low
        ):
            s["form_factor"] = mod_type if mod_type in ("RDIMM", "LRDIMM") else "RDIMM"
            s["is_rdimm"] = True
        elif mod_type == "CUDIMM" or "cudimm" in low_name:
            s["form_factor"] = "CUDIMM"
        else:
            s["form_factor"] = "DIMM"
        if ecc_mem == "есть":
            s["is_ecc"] = True
        gb = parse_first_int(attrs.get("Суммарный объем памяти всего комплекта"))
        if gb:
            s["gb"] = gb
        sticks = parse_first_int(attrs.get("Количество модулей в комплекте"))
        if sticks:
            s["sticks"] = sticks
        mhz = parse_first_int(attrs.get("Тактовая частота"))
        if mhz:
            s["mhz"] = mhz
        cl = parse_first_int(attrs.get("CAS Latency (CL)"))
        if cl:
            s["cl"] = cl
            trcd = parse_first_int(attrs.get("RAS to CAS Delay (tRCD)"))
            trp = parse_first_int(attrs.get("Row Precharge Delay (tRP)"))
            tras = parse_first_int(attrs.get("Activate to Precharge Delay (tRAS)"))
            if trcd and trp:
                s["timings"] = f"CL{cl}-{trcd}-{trp}-{tras}" if tras else f"CL{cl}-{trcd}-{trp}"
        volt = parse_first_float(attrs.get("Напряжение питания"))
        if volt:
            s["voltage_v"] = volt
        bl = (attrs.get("Подсветка элементов платы") or "").strip()
        if bl and bl.lower() != "нет":
            s["backlight"] = bl
        h_mm = parse_first_int(attrs.get("Высота"))
        if h_mm and 15 <= h_mm <= 80:
            s["height_mm"] = h_mm
        color_raw = (attrs.get("Цвет радиатора") or attrs.get("Цвет") or "").strip()
        if color_raw and color_raw.lower() != "нет":
            s["color"] = color_raw.capitalize()

    elif cat == "ssd":
        cap_raw = attrs.get("Объем накопителя") or ""
        if "тб" in cap_raw.lower() or "tb" in cap_raw.lower():
            val = parse_first_float(cap_raw)
            if val:
                s["gb"] = int(round(val * 1000))
        else:
            val = parse_first_int(cap_raw)
            if val:
                s["gb"] = val
        tip = (attrs.get("Тип") or "").lower()
        ff = (attrs.get("Форм-фактор") or "").strip()
        if "m.2" in tip or ff in ("2280", "2242", "2230", "2260", "22110"):
            s["form_factor"] = f"M.2 {ff}" if ff else "M.2"
        elif "2.5" in tip or "2.5" in low_name:
            s["form_factor"] = '2.5"'
        elif "msata" in tip:
            s["form_factor"] = "mSATA"
        elif "pcie" in tip:
            s["form_factor"] = "PCIe AIC"
        phys = (attrs.get("Физический интерфейс") or "").lower()
        is_nvme = (attrs.get("NVMe") or "").lower() == "есть" or "pcie" in phys
        if is_nvme:
            pv = parse_first_float(phys)
            gen = int(round(pv)) if pv and 3 <= round(pv) <= 5 else 4
            s["pcie_gen"] = gen
            s["interface"] = f"NVMe PCIe {gen}.0"
        elif "sata" in phys or "sata" in tip or "sata" in low_name:
            s["interface"] = "SATA-III"
        read_s = parse_first_int(attrs.get("Максимальная скорость последовательного чтения"))
        if read_s:
            s["read_mbs"] = read_s
        write_s = parse_first_int(attrs.get("Максимальная скорость последовательной записи"))
        if write_s:
            s["write_mbs"] = write_s
        tbw = parse_first_int(attrs.get("Максимальный ресурс записи (TBW)"))
        if tbw:
            s["tbw"] = tbw
        dram_raw = (attrs.get("DRAM буфер") or "").lower()
        if dram_raw:
            s["has_dram"] = dram_raw == "есть"
        if attrs.get("Количество бит на ячейку"):
            s["nand_type"] = attrs["Количество бит на ячейку"].strip()
        elif attrs.get("Структура памяти"):
            s["nand_type"] = attrs["Структура памяти"].strip()

    elif cat == "hdd":
        cap_raw = attrs.get("Объем HDD") or attrs.get("Объем накопителя") or ""
        if "тб" in cap_raw.lower() or "tb" in cap_raw.lower():
            val = parse_first_float(cap_raw)
            if val:
                s["gb"] = int(round(val * 1000))
        else:
            val = parse_first_int(cap_raw)
            if val:
                s["gb"] = val
        if "2.5" in low_name or "2.5" in (attrs.get("Форм-фактор") or ""):
            s["form_factor"] = '2.5"'
        else:
            s["form_factor"] = '3.5"'
        if attrs.get("Интерфейс"):
            s["interface"] = attrs["Интерфейс"].strip()
        rpm = parse_first_int(attrs.get("Скорость вращения шпинделя"))
        if rpm:
            s["rpm"] = rpm
        cache_mb = parse_first_int(attrs.get("Объем кэш-памяти"))
        if cache_mb:
            s["cache_mb"] = cache_mb
        feats = [attrs.get("Технология записи") or "", attrs.get("Назначение") or ""]
        feats_str = ", ".join(x.strip() for x in feats if x and x.strip())
        if feats_str:
            s["features"] = feats_str

    elif cat == "cooler":
        rad_raw = (attrs.get("Монтажный размер радиатора") or "").lower()
        rad_mm = 0
        if "120 мм - три" in rad_raw or "360" in rad_raw:
            rad_mm = 360
        elif "120 мм - две" in rad_raw or "240" in rad_raw:
            rad_mm = 240
        elif "140 мм - три" in rad_raw or "420" in rad_raw:
            rad_mm = 420
        elif "140 мм - две" in rad_raw or "280" in rad_raw:
            rad_mm = 280
        elif "120 мм - одна" in rad_raw or "120" in rad_raw:
            rad_mm = 120
        elif "120 мм - четыре" in rad_raw or "480" in rad_raw:
            rad_mm = 480
        s["radiator_mm"] = rad_mm

        tdp = parse_first_int(attrs.get("Рассеиваемая мощность"))
        if not tdp:
            tm = re.search(r"(\d{2,3})\s*вт\b", low_name)
            if tm and 45 <= int(tm.group(1)) <= 450:
                tdp = int(tm.group(1))
        if not tdp and rad_mm > 0:
            tdp = 320 if rad_mm >= 360 else (280 if rad_mm >= 280 else (240 if rad_mm >= 240 else 150))
        if tdp:
            s["tdp_rating"] = tdp

        if rad_mm == 0:
            h = parse_first_int(attrs.get("Высота"))
            if h and 25 <= h <= 190:
                s["height_mm"] = h
        noise = parse_first_float(attrs.get("Максимальный уровень шума")) or parse_first_float(attrs.get("Уровень шума"))
        if noise and 10 <= noise <= 65:
            s["noise_dba"] = round(noise, 1)

        sock_raw = (attrs.get("Сокет") or "").upper()
        socks: list[str] = []
        for pat, lbl in [
            (r"\bAM5\b", "AM5"),
            (r"\bAM4\b", "AM4"),
            (r"1851", "LGA1851"),
            (r"1700", "LGA1700"),
            (r"1200", "LGA1200"),
            (r"115[0156]", "LGA115x"),
        ]:
            if re.search(pat, sock_raw):
                socks.append(lbl)
        if socks:
            s["supported_sockets"] = socks
        if attrs.get("Размеры комплектных вентиляторов"):
            s["fan_size_mm"] = attrs["Размеры комплектных вентиляторов"].strip()
        max_rpm = parse_first_int(attrs.get("Максимальная скорость вращения"))
        min_rpm = parse_first_int(attrs.get("Минимальная скорость вращения"))
        if max_rpm:
            s["fan_rpm"] = f"{min_rpm}-{max_rpm} об/мин" if min_rpm else f"до {max_rpm} об/мин"
        if (attrs.get("LCD дисплей") or "").lower() == "есть":
            s["has_lcd"] = True
        bl = (attrs.get("Тип подсветки") or "").strip()
        if bl and bl.lower() != "нет":
            s["backlight"] = bl

    elif cat == "psu":
        watt = parse_first_int(attrs.get("Мощность (номинал)"))
        if watt:
            s["wattage"] = watt
        cert = (attrs.get("Сертификат 80 PLUS") or "").strip()
        if not cert or cert.lower() == "нет":
            eff = "No 80+"
        elif cert.lower() == "standard":
            eff = "80+ White"
        else:
            eff = f"80+ {cert}" if not cert.lower().startswith("80+") else cert
        s["efficiency"] = eff
        if attrs.get("Соответствие стандартам"):
            s["atx_standard"] = attrs["Соответствие стандартам"].strip()
        if attrs.get("Форм-фактор"):
            s["form_factor"] = attrs["Форм-фактор"].strip()
        cables = (attrs.get("Отстегивающиеся кабели") or "").lower()
        s["modular"] = cables in ("полностью модульный", "полумодульный", "есть")
        pcie_conn = (attrs.get("Разъемы для питания видеокарты (PCI-E)") or "").lower()
        std_low = (s.get("atx_standard") or "").lower()
        s["has_12vhpwr"] = ("16 pin" in pcie_conn or "12vhpwr" in pcie_conn or "12v-2x6" in pcie_conn or "3.0" in std_low or "3.1" in std_low)
        m_8pin = re.search(r"(\d+)\s*[xх×]\s*6\+2\s*pin", pcie_conn)
        if m_8pin:
            s["pcie_8pin"] = int(m_8pin.group(1))
        elif "6+2 pin" in pcie_conn:
            s["pcie_8pin"] = 1
        pfc = (attrs.get("Корректор коэффициента мощности (PFC)") or "").lower()
        if pfc == "активный":
            s["pfc"] = "Активный PFC"
        fan = parse_first_int(attrs.get("Размеры вентиляторов"))
        if fan:
            s["fan_mm"] = fan
        length = parse_first_int(attrs.get("Длина"))
        if length and 80 <= length <= 250:
            s["length_mm"] = length
        prot_cnt = len([x for x in (attrs.get("Технологии защиты") or "").split(",") if x.strip()])
        eff_low = eff.lower()
        if ("plat" in eff_low or "titan" in eff_low) and pfc == "активный":
            tier = 5
        elif "gold" in eff_low and (s["has_12vhpwr"] or prot_cnt >= 5):
            tier = 4
        elif "gold" in eff_low or ("bronze" in eff_low and pfc == "активный" and prot_cnt >= 4):
            tier = 3
        elif "white" in eff_low or "bronze" in eff_low or pfc == "активный":
            tier = 2
        else:
            tier = 1
        s["psu_tier"] = tier
        if attrs.get("Цвет"):
            s["color"] = attrs["Цвет"].strip().capitalize()

    elif cat == "case":
        if attrs.get("Типоразмер корпуса"):
            s["case_type"] = attrs["Типоразмер корпуса"].strip()
        ff_raw = (attrs.get("Форм-фактор совместимых плат") or "").lower()
        ffs: list[str] = []
        if "e-atx" in ff_raw or "eatx" in ff_raw:
            ffs.append("E-ATX")
        if "standard-atx" in ff_raw or re.search(r"\batx\b", ff_raw):
            ffs.append("ATX")
        if "micro-atx" in ff_raw or "matx" in ff_raw:
            ffs.append("mATX")
        if "mini-itx" in ff_raw or "itx" in ff_raw:
            ffs.append("Mini-ITX")
        if ffs:
            s["supported_form_factors"] = ffs
        max_gpu = parse_first_int(attrs.get("Максимальная длина устанавливаемой видеокарты"))
        if max_gpu:
            s["max_gpu_length_mm"] = max_gpu
        max_cool = parse_first_int(attrs.get("Максимальная высота процессорного кулера"))
        if max_cool:
            s["max_cooler_height_mm"] = max_cool
        max_psu = parse_first_int(attrs.get("Максимальная длина блока питания"))
        if max_psu:
            s["max_psu_length_mm"] = max_psu
        fans_raw = (attrs.get("Вентиляторы в комплекте") or "").strip().lower()
        if fans_raw == "нет" or not fans_raw:
            s["fans_included"] = 0
        else:
            counts = [int(x) for x in re.findall(r"(\d+)\s*[xх×]\s*(?:80|92|120|140|160|200)", fans_raw)]
            s["fans_included"] = sum(counts) if counts else 1
        rad_vals: set[int] = set()
        for k in (
            "Верхний монтажный размер радиатора СЖО",
            "Фронтальный монтажный размер радиатора СЖО",
            "Боковой монтажный размер радиатора СЖО",
            "Тыловой монтажный размер радиатора СЖО",
            "Нижний монтажный размер радиатора СЖО",
        ):
            rv = attrs.get(k) or ""
            for rm in re.findall(r"\b(120|140|240|280|360|420)\b", rv):
                rad_vals.add(int(rm))
        s["supported_radiators"] = sorted(rad_vals)
        front_mat = (attrs.get("Материал фронтальной панели") or "").lower()
        if "сетк" in front_mat or "mesh" in front_mat or "перфор" in front_mat:
            s["airflow_tier"] = 4 if s["fans_included"] >= 3 else 3
        elif s["fans_included"] >= 3:
            s["airflow_tier"] = 3
        elif s["fans_included"] == 0:
            s["airflow_tier"] = 1
        else:
            s["airflow_tier"] = 2
        psu_inc = parse_first_int(attrs.get("Встроенный БП"))
        s["psu_included"] = f"Встроенный {psu_inc} Вт" if psu_inc and psu_inc > 0 else "Без БП"
        if attrs.get("Материал окна"):
            s["side_panel"] = attrs["Материал окна"].strip().capitalize()
        ports = []
        if attrs.get("Порты USB Type-A") and attrs["Порты USB Type-A"].lower() != "нет":
            ports.append(attrs["Порты USB Type-A"].strip())
        if attrs.get("Порты USB Type-C") and attrs["Порты USB Type-C"].lower() != "нет":
            ports.append(f"Type-C ({attrs['Порты USB Type-C'].strip()})")
        if ports:
            s["front_ports"] = ", ".join(ports)
        w = parse_first_int(attrs.get("Ширина"))
        h = parse_first_int(attrs.get("Высота"))
        d = parse_first_int(attrs.get("Глубина"))
        if w and h and d:
            s["dimensions_mm"] = f"{d}×{w}×{h} мм"
        wt = parse_first_float(attrs.get("Вес"))
        if wt:
            s["weight_kg"] = round(wt, 2)
        if attrs.get("Основной цвет"):
            s["color"] = attrs["Основной цвет"].strip().capitalize()

    # Run extract_rich_specs preserving structured DNS attributes
    merged = extract_rich_specs(
        cat,
        raw_name,
        description,
        raw_name,
        existing_specs=s,
        preserve_existing=True,
    )
    return merged


def build_compact_search_text(
    name: str,
    brand: str,
    mpn: str,
    cat: str,
    specs: dict[str, Any],
) -> str:
    """Builds concise non-redundant search_text to minimize FTS5 write amplification."""
    cat_ru = {
        "cpu": "процессор",
        "gpu": "видеокарта",
        "mobo": "материнская плата",
        "ram": "оперативная память",
        "ssd": "накопитель ссд",
        "hdd": "жесткий диск",
        "psu": "блок питания",
        "cooler": "кулер охлаждение",
        "case": "корпус",
    }.get(cat, "")
    tokens: list[str] = []
    if mpn and not mpn.startswith(("CD-", "KNS-", "DNS-")):
        tokens.append(mpn)
    if cat_ru:
        tokens.append(cat_ru)
    for k in (
        "socket", "chipset", "ram_type", "form_factor", "vendor", "gpu_model",
        "vram_gb", "gb", "mhz", "wattage", "efficiency", "radiator_mm",
        "interface", "case_type",
    ):
        v = specs.get(k)
        if isinstance(v, (str, int, float)) and str(v):
            tokens.append(str(v))
    if specs.get("has_wifi"):
        tokens.append("wifi")
    if specs.get("has_12vhpwr"):
        tokens.append("12vhpwr")
    if specs.get("modular"):
        tokens.append("модульный")
    if specs.get("vram_gb"):
        tokens.append(f"{specs['vram_gb']}gb {specs['vram_gb']}гб")
    if specs.get("gb"):
        tokens.append(f"{specs['gb']}gb {specs['gb']}гб")
    if specs.get("wattage"):
        tokens.append(f"{specs['wattage']}w {specs['wattage']}вт")

    joined = " ".join(tokens).lower().replace("ё", "е")
    joined = re.sub(r"\s+", " ", joined).strip()
    return joined[:220]


def load_existing_mem_db() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    for mig in ("migrations/0001_init.sql", "migrations/0003_v4_schema.sql", "migrations/0007_dns_store.sql"):
        p = ROOT / mig
        if p.exists():
            conn.executescript(p.read_text(encoding="utf-8"))
    batches = sorted(glob.glob(str(DATA_DIR / "v4_sync_batches" / "batch_*.sql")))
    if batches:
        for bf in batches:
            conn.executescript("BEGIN;\n" + Path(bf).read_text(encoding="utf-8") + "\nCOMMIT;")
    else:
        seed = ROOT / "migrations" / "0002_seed_catalog.sql"
        if seed.exists():
            conn.executescript("BEGIN;\n" + seed.read_text(encoding="utf-8") + "\nCOMMIT;")
    return conn


def get_windows_proxy_env() -> dict[str, str]:
    env = dict(os.environ)
    env.setdefault("NODE_NO_WARNINGS", "1")
    if sys.platform == "win32" and not env.get("HTTPS_PROXY"):
        try:
            import winreg

            key = winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            )
            enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
            if enabled == 1:
                srv, _ = winreg.QueryValueEx(key, "ProxyServer")
                m = re.search(r"https=([^;]+)", srv) or re.search(r"http=([^;]+)", srv)
                p = m.group(1) if m else srv
                if p and not re.match(r"^[a-zA-Z]+://", p):
                    p = "http://" + p
                if p:
                    env["HTTP_PROXY"] = p
                    env["HTTPS_PROXY"] = p
        except Exception:
            pass
    return env


def run_wrangler_batch(sql_file: Path, remote: bool, env: dict[str, str]) -> int:
    wrangler_js = ROOT / "node_modules" / "wrangler" / "bin" / "wrangler.js"
    flag = "--remote" if remote else "--local"
    cmd = ["node", str(wrangler_js), "d1", "execute", "konfig-db", flag, "--file", str(sql_file), "-y"]
    res = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = (res.stdout or "") + "\n" + (res.stderr or "")
    if res.returncode != 0:
        raise RuntimeError(f"Wrangler failed on {sql_file.name}:\n{out.strip()}")
    rows_written = 0
    for m in re.finditer(r'"rows_written":\s*(\d+)', out):
        rows_written += int(m.group(1))
    return rows_written


def chunked_multirow_sql(
    prefix: str,
    tuples_sql: list[str],
    suffix: str,
    rows_per_stmt: int = 25,
) -> list[str]:
    stmts: list[str] = []
    for i in range(0, len(tuples_sql), rows_per_stmt):
        chunk = tuples_sql[i : i + rows_per_stmt]
        stmts.append(f"{prefix} {', '.join(chunk)} {suffix}")
    return stmts


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch-size", type=int, default=350, help="Approx SQL rows per batch file")
    ap.add_argument("--update-canonical-snapshot", action="store_true", help="Also merge canonical DNS offers into data/live_verified_snapshot.json")
    ap.add_argument("--skip-generate", action="store_true", help="Skip generating SQL files and use existing data/dns_import_batches/")
    ap.add_argument("--apply-local", action="store_true", help="Apply generated batches to local Wrangler D1 (--local)")
    ap.add_argument("--apply-remote", action="store_true", help="Apply generated batches to remote Cloudflare D1 (--remote)")
    ap.add_argument("--resume-from", type=str, default="", help="Resume applying from batch filename prefix (e.g. dns_batch_015)")
    ap.add_argument("--max-remote-rows-written", type=int, default=85000, help="Safety ceiling for remote D1 rows_written before optional history_single batches")
    ap.add_argument("--delta-categories", type=str, default="", help="Comma-separated categories (e.g. ram) to emit & apply minimal delta SQL in --delta-dir")
    ap.add_argument("--delta-dir", type=str, default=str(DATA_DIR / "dns_delta_batches"), help="Output directory for category-scoped delta SQL batches")
    ap.add_argument("--dns-db", type=str, default="", help="Optional path to dnsight SQLite DB (auto-detects root dnsight.db/dnsigth.db or dnsight/dnsight.db)")
    args = ap.parse_args()

    t0 = time.perf_counter()

    if not args.skip_generate:
        db_candidates: list[Path] = []
        if str(args.dns_db or "").strip():
            db_candidates.append(Path(args.dns_db.strip()))
        db_candidates.extend([ROOT / "dnsight.db", ROOT / "dnsigth.db", DNSIGHT_DB])
        source_dns_db = next((p for p in db_candidates if p.is_file()), DNSIGHT_DB)
        if not source_dns_db.is_file():
            raise FileNotFoundError(f"Missing source DB: checked {', '.join(str(p) for p in db_candidates)}")
        print(f"Using DNS source DB: {source_dns_db}", flush=True)

        hw = json.loads((DATA_DIR / "hardware_catalog.json").read_text(encoding="utf-8"))
        canonical_models = hw.get("components", [])
        canonical_ids = {c["id"] for c in canonical_models}
        canon_by_cat: dict[str, list[dict[str, Any]]] = {}
        for c in canonical_models:
            canon_by_cat.setdefault(c["category"], []).append(c)

        mem = load_existing_mem_db()
        cur = mem.cursor()

        # Snapshot pre-import state to compute minimal D1 delta
        pre_items_state: dict[str, tuple[int, int, int, float, int, str, int, str]] = {}
        existing_items: dict[str, dict[str, Any]] = {}
        non_canon_mpn: dict[tuple[str, str], str] = {}
        non_canon_norm_mpn: dict[tuple[str, str], str] = {}
        non_canon_mobo_case_sig: dict[tuple[str, str, str], list[str]] = {}
        non_canon_cpu_chip: dict[str, str] = {}
        non_canon_gpu_sig_map: dict[tuple[str, str, int], str] = {}
        non_canon_sku_sig_map: dict[tuple[str, str, str, tuple[Any, ...]], str] = {}

        for row in cur.execute("SELECT * FROM catalog_items ORDER BY CASE WHEN id LIKE '%\\_cd\\_%' ESCAPE '\\' THEN 0 WHEN id LIKE '%\\_kns\\_%' ESCAPE '\\' THEN 1 ELSE 2 END, in_stock DESC, best_price ASC").fetchall():
            d = dict(row)
            iid = d["id"]
            sp = safe_json(d["specs_json"], {})
            bm = safe_json(d["benchmarks_json"], {})
            existing_items[iid] = {
                **d,
                "specs": sp,
                "benchmarks": bm,
            }
            pre_items_state[iid] = (
                int(d["best_price"] or 0),
                int(d["offers_count"] or 0),
                int(d["overall_score"] or 0),
                round(float(d["value_index"] or 0), 2),
                int(d["in_stock"] or 0),
                str(d["best_store_id"] or ""),
                int(d["history_drop_rub"] or 0),
                d["specs_json"] or "{}",
            )
            if iid not in canonical_ids:
                cat = d["category"]
                mpn_up = (d["mpn"] or "").strip().upper()
                if not is_synth_mpn(mpn_up) and len(norm_mpn(mpn_up)) >= 6:
                    non_canon_mpn.setdefault((cat, mpn_up), iid)
                    non_canon_norm_mpn.setdefault((cat, norm_mpn(mpn_up)), iid)
                if cat == "cpu":
                    non_canon_cpu_chip.setdefault(cpu_chip_key(d["brand"] or "", d["name"] or ""), iid)
                elif cat == "gpu":
                    non_canon_gpu_sig_map.setdefault(non_canon_gpu_sig(d["brand"] or "", d["name"] or "", sp), iid)
                elif cat in ("mobo", "ram", "ssd", "hdd", "cooler", "psu", "case"):
                    non_canon_sku_sig_map.setdefault((cat, *exact_sku_spec_sig(cat, d["brand"] or "", d["name"] or "", sp)), iid)
                if cat in ("mobo", "case"):
                    sig = _norm_model_sig(cat, d["name"])
                    br = (d["brand"] or "").strip().lower()
                    if br and len(sig) >= 8:
                        non_canon_mobo_case_sig.setdefault((cat, br, sig), []).append(iid)

        # Read dnsight.db strictly read-only
        dns_conn = sqlite3.connect(f"file:{source_dns_db}?mode=ro", uri=True)
        dns_conn.row_factory = sqlite3.Row
        dcur = dns_conn.cursor()

        # Latest model_scores (prefer PassMark for CPU/GPU)
        best_model_score: dict[int, tuple[float, str]] = {}
        for r in dcur.execute(
            """
            SELECT ms.model_id, ms.score, COALESCE(ms.source, '') as source,
                   pt.name as type_name
            FROM model_scores ms
            JOIN models m ON m.id = ms.model_id
            JOIN product_types pt ON pt.id = m.type_id
            ORDER BY CASE WHEN pt.name IN ('CPU', 'GPU') AND ms.source = 'passmark' THEN 1 ELSE 0 END DESC,
                     ms.updated_at DESC, ms.id DESC
            """
        ):
            mid = int(r["model_id"])
            if mid not in best_model_score and float(r["score"] or 0) > 0:
                best_model_score[mid] = (float(r["score"]), str(r["source"] or "dnsight"))

        # Load attributes per product
        attrs_by_pid: dict[int, dict[str, str]] = {}
        for r in dcur.execute(
            """
            SELECT av.product_id, a.name, av.raw_value
            FROM attribute_values av
            JOIN attributes a ON a.id = av.attribute_id
            """
        ):
            attrs_by_pid.setdefault(int(r["product_id"]), {})[str(r["name"])] = str(r["raw_value"])

        # Load valid price_history (> 0) grouped by (product_id, day_key)
        ph_by_pid: dict[int, dict[str, dict[str, Any]]] = {}
        latest_price_by_pid: dict[int, tuple[int, float, str]] = {}
        for r in dcur.execute(
            "SELECT product_id, price, timestamp FROM price_history WHERE price > 0 ORDER BY timestamp ASC"
        ):
            pid = int(r["product_id"])
            p = int(round(float(r["price"])))
            if p <= 0:
                continue
            ts_str = str(r["timestamp"] or "")
            day_key = ts_str[:10] if len(ts_str) >= 10 else "2026-11-28"
            try:
                dt = datetime.datetime.fromisoformat(ts_str).replace(tzinfo=datetime.timezone.utc)
                ts_epoch = dt.timestamp()
            except Exception:
                ts_epoch = time.time()

            pdays = ph_by_pid.setdefault(pid, {})
            dentry = pdays.get(day_key)
            if dentry is None:
                pdays[day_key] = {"prices": [p], "ts": ts_epoch}
            else:
                dentry["prices"].append(p)
                if ts_epoch > dentry["ts"]:
                    dentry["ts"] = ts_epoch

            latest_price_by_pid[pid] = (p, ts_epoch, day_key)

        # Process all DNS products with valid price > 0
        dns_rows = dcur.execute(
            """
            SELECT p.id, pt.name as type_name, p.model_id, p.name as raw_name, p.url, p.is_active
            FROM products p
            JOIN product_types pt ON pt.id = p.type_id
            ORDER BY p.id ASC
            """
        ).fetchall()

        skipped_no_price = 0
        canon_matches: dict[str, tuple[int, dict[str, Any]]] = {}  # canon_id -> (price, dns_record) for live snapshot
        canon_best_offer_rec: dict[str, dict[str, Any]] = {}  # canon_id -> best DNS record for store_offers
        canon_matched_pids: set[int] = set()
        level2_merged_pids: set[int] = set()
        touched_item_ids: set[str] = set()
        dns_offer_by_item: dict[str, dict[str, Any]] = {}
        dns_hist_multi_map: dict[tuple[str, str], tuple[str, str, int, int, int, str, str, int, float]] = {}
        dns_hist_single_map: dict[tuple[str, str], tuple[str, str, int, int, int, str, str, int, float]] = {}
        new_dns_items_by_id: dict[str, dict[str, Any]] = {}
        new_dns_max_days: dict[str, int] = {}
        bad_brands_found: list[tuple[int, str, str]] = []
        cat_imported_counts: dict[str, int] = {}

        def _record_dns_offer(iid: str, rec: dict[str, Any]) -> None:
            prev = dns_offer_by_item.get(iid)
            if prev is None or (rec["is_active"] > prev["in_stock"]) or (rec["is_active"] == prev["in_stock"] and rec["price"] < prev["price"]):
                dns_offer_by_item[iid] = {
                    "item_id": iid,
                    "store_id": "dns",
                    "store_name": "DNS",
                    "price": rec["price"],
                    "in_stock": rec["is_active"],
                    "url": rec["url"],
                    "raw_title": rec["raw_name"],
                    "image_url": "",
                    "verified_at": rec["verified_at"],
                }

        def _record_dns_history(iid: str, days_dict: dict[str, dict[str, Any]], multi_priority: bool) -> None:
            for day_key, dinfo in days_dict.items():
                plist = dinfo["prices"]
                mn = min(plist)
                av = int(round(sum(plist) / len(plist)))
                mx = max(plist)
                ts = dinfo["ts"]
                k = (iid, day_key)
                target = dns_hist_multi_map if multi_priority else dns_hist_single_map
                prev = target.get(k)
                if prev is None and multi_priority and k in dns_hist_single_map:
                    prev = dns_hist_single_map.pop(k)
                if not multi_priority and k in dns_hist_multi_map:
                    target = dns_hist_multi_map
                    prev = target.get(k)
                if prev is None:
                    target[k] = (iid, day_key, mn, av, mx, "dns", "DNS", 1, ts)
                else:
                    target[k] = (
                        iid,
                        day_key,
                        min(prev[2], mn),
                        min(prev[3], av),
                        max(prev[4], mx),
                        "dns",
                        "DNS",
                        1,
                        max(prev[8], ts),
                    )

        dns_records: list[dict[str, Any]] = []
        for r in dns_rows:
            pid = int(r["id"])
            if pid not in latest_price_by_pid:
                skipped_no_price += 1
                continue
            tname = str(r["type_name"])
            attrs = attrs_by_pid.get(pid, {})
            if tname == "Storage":
                tip_low = (attrs.get("Тип") or "").lower()
                cat = "hdd" if "жесткий" in tip_low else "ssd"
            else:
                cat = TYPE_TO_CAT[tname]

            raw_name = str(r["raw_name"])
            url = str(r["url"] or f"https://www.dns-shop.ru/product/{pid}/")
            is_active = int(r["is_active"] if r["is_active"] is not None else 1)
            latest_price, latest_ts, _ = latest_price_by_pid[pid]
            mpn = extract_dns_mpn(pid, raw_name, attrs)
            clean_name, desc = clean_dns_name_and_desc(raw_name, mpn)
            brand = detect_dns_brand(raw_name, attrs.get("Модель", ""), mpn=mpn)
            if brand.lower() in BAD_BRAND_TOKENS or any(ord(ch) > 127 for ch in brand if brand not in ("Гравитон", "Яндекс", "Другой")):
                bad_brands_found.append((pid, brand, raw_name[:60]))

            specs = extract_dns_structured_specs(cat, raw_name, desc, attrs)
            mid = r["model_id"]
            score_tuple = best_model_score.get(int(mid)) if mid is not None else None
            bm: dict[str, Any] = {}
            if score_tuple:
                sc_val, sc_src = score_tuple
                low_name = raw_name.lower()
                is_bogus_gpu_passmark = (
                    cat == "gpu"
                    and sc_src == "passmark"
                    and sc_val < 15000
                    and (
                        specs.get("vram_type") == "GDDR7"
                        or int(specs.get("vram_gb") or 0) >= 32
                        or any(tok in low_name for tok in ("blackwell", "rtx pro 6000", "nvidia l40"))
                    )
                )
                if is_bogus_gpu_passmark:
                    pass
                elif cat in ("cpu", "gpu") and sc_src == "passmark":
                    bm["passmark_score"] = round(sc_val, 1)
                else:
                    bm["dnsight_score"] = round(sc_val, 1)

            # Tier estimate
            tier = 2
            if cat in ("cpu", "gpu") and bm.get("passmark_score"):
                norm_approx = 100.0 * float(bm["passmark_score"]) / (70100.0 if cat == "cpu" else 39047.0)
                tier = 5 if norm_approx >= 70 else (4 if norm_approx >= 40 else (3 if norm_approx >= 20 else 2))
            elif cat == "mobo":
                tier = min(5, max(1, int(specs.get("vrm_tier") or 2)))
            elif cat == "psu":
                tier = min(5, max(1, int(specs.get("psu_tier") or 2)))
            elif latest_price >= 45000:
                tier = 4
            elif latest_price >= 15000:
                tier = 3

            rec = {
                "pid": pid,
                "cat": cat,
                "raw_name": raw_name,
                "name": clean_name,
                "description": desc,
                "brand": brand,
                "mpn": mpn,
                "url": url,
                "is_active": is_active,
                "price": latest_price,
                "verified_at": latest_ts,
                "specs": specs,
                "benchmarks": bm,
                "tier": tier,
                "days": ph_by_pid.get(pid, {}),
            }
            dns_records.append(rec)

        # Tier 1: Match DNS products to canonical PC builder models with strict SKU exclusivity across all categories (K07)
        claimed_dns_urls: set[str] = set()
        for rec in dns_records:
            cat = rec["cat"]
            cid, live_ok = match_dns_canonical(
                cat,
                rec["name"],
                rec["raw_name"],
                rec["brand"],
                rec["price"],
                rec["is_active"],
                rec["url"],
                rec["specs"],
                canon_by_cat,
            )
            if not cid:
                continue

            canon_matched_pids.add(rec["pid"])
            if rec["url"]:
                claimed_dns_urls.add(rec["url"])
            touched_item_ids.add(cid)
            _record_dns_history(cid, rec["days"], True)
            if rec["is_active"] == 1:
                prev_rec = canon_best_offer_rec.get(cid)
                if prev_rec is None or rec["price"] < prev_rec["price"]:
                    canon_best_offer_rec[cid] = rec
                if live_ok:
                    prev_live = canon_matches.get(cid)
                    if prev_live is None or rec["price"] < prev_live[0]:
                        canon_matches[cid] = (rec["price"], rec)

        for cid, rec in canon_best_offer_rec.items():
            touched_item_ids.add(cid)
            if cid in existing_items:
                ex_c = existing_items[cid]
                rec_sp = {k: v for k, v in rec["specs"].items() if v is not None and v != ""}
                ex_c["specs"] = {**rec_sp, **ex_c["specs"]}
                ex_c["benchmarks"] = {**rec["benchmarks"], **ex_c["benchmarks"]}
            _record_dns_offer(cid, rec)

        # Tier 2: Cross-store merge against existing non-canonical items (MPN + CPU chip + GPU model + exact SKU + mobo/case sig)
        merged_targets_used: set[str] = set()
        l2_by_cat: dict[str, int] = {}
        for rec in dns_records:
            if rec["pid"] in canon_matched_pids or (rec["url"] and rec["url"] in claimed_dns_urls):
                continue
            cat = rec["cat"]
            mpn = rec["mpn"]
            nmpn = norm_mpn(mpn) if not is_synth_mpn(mpn) else ""
            target_id: str | None = None

            if len(nmpn) >= 6:
                cand = non_canon_mpn.get((cat, mpn)) or non_canon_norm_mpn.get((cat, nmpn))
                if cand and (cat in ("cpu", "gpu") or cand not in merged_targets_used):
                    target_id = cand

            if not target_id and cat == "cpu":
                cand = non_canon_cpu_chip.get(cpu_chip_key(rec["brand"], rec["name"]))
                if cand:
                    target_id = cand

            if not target_id and cat == "gpu":
                cand = non_canon_gpu_sig_map.get(non_canon_gpu_sig(rec["brand"], rec["name"], rec["specs"]))
                if cand:
                    cand_mpn = norm_mpn(existing_items[cand]["mpn"]) if not is_synth_mpn(existing_items[cand]["mpn"]) else ""
                    if not (nmpn and cand_mpn and nmpn != cand_mpn):
                        target_id = cand

            if not target_id and cat in ("mobo", "ram", "ssd", "hdd", "cooler", "psu", "case"):
                cand = non_canon_sku_sig_map.get((cat, *exact_sku_spec_sig(cat, rec["brand"], rec["name"], rec["specs"])))
                if cand and cand not in merged_targets_used:
                    cand_mpn = norm_mpn(existing_items[cand]["mpn"]) if not is_synth_mpn(existing_items[cand]["mpn"]) else ""
                    if not (nmpn and cand_mpn and nmpn != cand_mpn):
                        target_id = cand

            if not target_id and cat in ("mobo", "case"):
                sig = _norm_model_sig(cat, rec["raw_name"])
                br = rec["brand"].lower()
                for cand in non_canon_mobo_case_sig.get((cat, br, sig), []):
                    if cand in merged_targets_used:
                        continue
                    ex_sp = existing_items[cand]["specs"]
                    if cat == "mobo":
                        if ex_sp.get("ram_type") and rec["specs"].get("ram_type") and ex_sp["ram_type"] != rec["specs"]["ram_type"]:
                            continue
                        if bool(ex_sp.get("has_wifi")) != bool(rec["specs"].get("has_wifi")):
                            continue
                        if ex_sp.get("form_factor") and rec["specs"].get("form_factor") and ex_sp["form_factor"] != rec["specs"]["form_factor"]:
                            continue
                    else:
                        if ex_sp.get("color") and rec["specs"].get("color") and str(ex_sp["color"]).lower() != str(rec["specs"]["color"]).lower():
                            continue
                    target_id = cand
                    break

            if not target_id:
                continue

            level2_merged_pids.add(rec["pid"])
            merged_targets_used.add(target_id)
            touched_item_ids.add(target_id)
            l2_by_cat[cat] = l2_by_cat.get(cat, 0) + 1
            cat_imported_counts[cat] = cat_imported_counts.get(cat, 0) + 1

            ex_it = existing_items[target_id]
            merged_specs = {**ex_it["specs"], **{k: v for k, v in rec["specs"].items() if v is not None and v != ""}}
            merged_bm = {**ex_it["benchmarks"], **rec["benchmarks"]}
            ex_it["specs"] = merged_specs
            ex_it["benchmarks"] = merged_bm
            if not ex_it["description"] and rec["description"]:
                ex_it["description"] = rec["description"]
            if is_synth_mpn(ex_it["mpn"]) and not is_synth_mpn(rec["mpn"]):
                ex_it["mpn"] = rec["mpn"]

            _record_dns_offer(target_id, rec)
            _record_dns_history(target_id, rec["days"], True)

        # Tier 3: Register deduplicated non-matched DNS products (process active & cheapest first so winners are clean)
        tier3_pool = [
            r for r in dns_records
            if r["pid"] not in canon_matched_pids
            and r["pid"] not in level2_merged_pids
            and not (r["url"] and r["url"] in claimed_dns_urls)
        ]
        tier3_pool.sort(key=lambda r: (0 if r["is_active"] == 1 else 1, r["price"], r["pid"]))
        dns_intra_mpn: dict[tuple[str, str], str] = {}
        dns_intra_cpu: dict[str, str] = {}
        dns_intra_gpu: dict[tuple[str, str, int], str] = {}
        dns_intra_sku: dict[tuple[str, str, str, tuple[Any, ...]], str] = {}

        for rec in tier3_pool:
            cat = rec["cat"]
            nmpn = norm_mpn(rec["mpn"]) if not is_synth_mpn(rec["mpn"]) else ""
            dup_target: str | None = None

            if len(nmpn) >= 6 and (cat, nmpn) in dns_intra_mpn:
                dup_target = dns_intra_mpn[(cat, nmpn)]
            elif cat == "cpu":
                ckey = cpu_chip_key(rec["brand"], rec["name"])
                if ckey in dns_intra_cpu:
                    dup_target = dns_intra_cpu[ckey]
            elif cat == "gpu":
                gsig = non_canon_gpu_sig(rec["brand"], rec["name"], rec["specs"])
                cand = dns_intra_gpu.get(gsig)
                if cand:
                    cand_mpn = norm_mpn(new_dns_items_by_id[cand]["mpn"]) if not is_synth_mpn(new_dns_items_by_id[cand]["mpn"]) else ""
                    if not (nmpn and cand_mpn and nmpn != cand_mpn):
                        dup_target = cand
            elif cat in ("mobo", "ram", "ssd", "hdd", "cooler", "psu", "case"):
                ssig = (cat, *exact_sku_spec_sig(cat, rec["brand"], rec["name"], rec["specs"]))
                cand = dns_intra_sku.get(ssig)
                if cand:
                    cand_mpn = norm_mpn(new_dns_items_by_id[cand]["mpn"]) if not is_synth_mpn(new_dns_items_by_id[cand]["mpn"]) else ""
                    if not (nmpn and cand_mpn and nmpn != cand_mpn):
                        dup_target = cand

            if dup_target:
                prev_it = new_dns_items_by_id[dup_target]
                prev_it["specs"] = {**prev_it["specs"], **{k: v for k, v in rec["specs"].items() if v is not None and v != ""}}
                prev_it["benchmarks"] = {**prev_it["benchmarks"], **rec["benchmarks"]}
                if not prev_it["description"] and rec["description"]:
                    prev_it["description"] = rec["description"]
                if is_synth_mpn(prev_it["mpn"]) and not is_synth_mpn(rec["mpn"]):
                    prev_it["mpn"] = rec["mpn"]
                new_dns_max_days[dup_target] = max(new_dns_max_days.get(dup_target, 1), len(rec["days"]))
                _record_dns_offer(dup_target, rec)
                _record_dns_history(dup_target, rec["days"], new_dns_max_days[dup_target] >= 2)
                continue

            iid = f"{cat}_dns_{rec['pid']}"
            cat_imported_counts[cat] = cat_imported_counts.get(cat, 0) + 1
            touched_item_ids.add(iid)
            if len(nmpn) >= 6:
                dns_intra_mpn[(cat, nmpn)] = iid
            if cat == "cpu":
                dns_intra_cpu[cpu_chip_key(rec["brand"], rec["name"])] = iid
            elif cat == "gpu":
                dns_intra_gpu[non_canon_gpu_sig(rec["brand"], rec["name"], rec["specs"])] = iid
            elif cat in ("mobo", "ram", "ssd", "hdd", "cooler", "psu", "case"):
                dns_intra_sku[(cat, *exact_sku_spec_sig(cat, rec["brand"], rec["name"], rec["specs"]))] = iid

            day_pts = [{"day_key": dk, "min_price": min(d["prices"])} for dk, d in sorted(rec["days"].items())]
            w_stats = compute_weighted_median_90d(day_pts, rec["price"])
            min_90d = w_stats["min_90d"]
            max_90d = w_stats["max_90d"]
            median_90d = w_stats["median_90d"]
            drop_rub = w_stats["history_drop_rub"]
            drop_pct = w_stats["history_drop_pct"]

            stext = build_compact_search_text(rec["name"], rec["brand"], rec["mpn"], cat, rec["specs"])
            new_item = {
                "id": iid,
                "vertical": "pc_parts",
                "category": cat,
                "name": rec["name"],
                "brand": rec["brand"],
                "mpn": rec["mpn"],
                "tier": rec["tier"],
                "is_trap": 0,
                "specs": rec["specs"],
                "benchmarks": rec["benchmarks"],
                "description": rec["description"],
                "image_url": "",
                "search_text": stext,
                "updated_at": rec["verified_at"],
                "best_price": rec["price"],
                "best_store_id": "dns" if rec["is_active"] == 1 else "",
                "best_store_name": "DNS" if rec["is_active"] == 1 else "Нет в наличии",
                "best_url": rec["url"] if rec["is_active"] == 1 else "",
                "offers_count": 1 if rec["is_active"] == 1 else 0,
                "in_stock": rec["is_active"],
                "store_spread_rub": 0,
                "store_spread_pct": 0.0,
                "history_drop_rub": drop_rub,
                "history_drop_pct": drop_pct,
                "min_90d": min_90d,
                "max_90d": max_90d,
                "median_90d": median_90d,
            }
            new_dns_items_by_id[iid] = new_item
            existing_items[iid] = new_item
            new_dns_max_days[iid] = len(rec["days"])

            _record_dns_offer(iid, rec)
            _record_dns_history(iid, rec["days"], len(rec["days"]) >= 2)

        new_dns_items = list(new_dns_items_by_id.values())
        dns_offers_to_write = list(dns_offer_by_item.values())
        dns_history_multi = list(dns_hist_multi_map.values())
        dns_history_single = list(dns_hist_single_map.values())

        # Apply new items, offers, and history into in-memory DB for unified normalization
        for it in new_dns_items:
            it["search_text"] = build_compact_search_text(it["name"], it["brand"], it["mpn"], it["category"], it["specs"])
            cur.execute(
                """
                INSERT INTO catalog_items (
                    id, vertical, category, name, brand, mpn, tier, is_trap,
                    specs_json, benchmarks_json, description, image_url, search_text, updated_at,
                    best_price, best_store_id, best_store_name, best_url, offers_count, in_stock,
                    overall_score, value_index, store_spread_rub, store_spread_pct,
                    history_drop_rub, history_drop_pct, min_90d, max_90d, median_90d
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 50, 0, 0, 0, ?, ?, ?, ?, ?)
                """,
                (
                    it["id"], it["vertical"], it["category"], it["name"], it["brand"], it["mpn"],
                    it["tier"], it["is_trap"], json.dumps(it["specs"], ensure_ascii=False),
                    json.dumps(it["benchmarks"], ensure_ascii=False), it["description"],
                    it["image_url"], it["search_text"], it["updated_at"], it["best_price"],
                    it["best_store_id"], it["best_store_name"], it["best_url"], it["offers_count"],
                    it["in_stock"], it["history_drop_rub"], it["history_drop_pct"],
                    it["min_90d"], it["max_90d"], it["median_90d"],
                ),
            )

        for iid in touched_item_ids:
            if iid in pre_items_state:
                ex = existing_items[iid]
                cur.execute(
                    "UPDATE catalog_items SET mpn=?, specs_json=?, benchmarks_json=?, description=? WHERE id=?",
                    (
                        ex["mpn"],
                        json.dumps(ex["specs"], ensure_ascii=False),
                        json.dumps(ex["benchmarks"], ensure_ascii=False),
                        ex["description"],
                        iid,
                    ),
                )

        for o in dns_offers_to_write:
            dh = delta_hash(o["price"], bool(o["in_stock"]), o["store_name"], o["url"])
            cur.execute(
                """
                INSERT INTO store_offers
                    (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id, store_id) DO UPDATE SET
                    price=excluded.price, in_stock=excluded.in_stock, url=excluded.url,
                    raw_title=excluded.raw_title, delta_hash=excluded.delta_hash, verified_at=excluded.verified_at
                """,
                (
                    o["item_id"], o["store_id"], o["store_name"], o["price"], o["in_stock"],
                    o["url"], o["raw_title"], o["image_url"], dh, o["verified_at"],
                ),
            )

        for h in (*dns_history_multi, *dns_history_single):
            cur.execute(
                """
                INSERT INTO price_history
                    (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id, day_key) DO UPDATE SET
                    min_price=MIN(price_history.min_price, excluded.min_price),
                    avg_price=excluded.avg_price,
                    max_price=MAX(price_history.max_price, excluded.max_price),
                    best_store_id=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_id ELSE price_history.best_store_id END,
                    best_store_name=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_name ELSE price_history.best_store_name END,
                    offer_count=MAX(price_history.offer_count, excluded.offer_count),
                    recorded_at=MAX(price_history.recorded_at, excluded.recorded_at)
                """,
                h,
            )

        # Recompute aggregates on all touched items (canonical, Level 2, and merged new DNS items)
        for iid in touched_item_ids:
            active_offers = cur.execute(
                "SELECT store_id, store_name, price, url, verified_at FROM store_offers WHERE item_id=? AND in_stock=1 AND price>0 ORDER BY price ASC",
                (iid,),
            ).fetchall()
            hist_pts = [
                {"day_key": r["day_key"], "min_price": int(r["min_price"])}
                for r in cur.execute(
                    "SELECT day_key, min_price, max_price FROM price_history WHERE item_id=? ORDER BY day_key ASC",
                    (iid,),
                ).fetchall()
            ]
            if active_offers:
                best = active_offers[0]
                bp = int(best["price"])
                max_op = int(active_offers[-1]["price"])
                spread_rub = max(0, max_op - bp) if len(active_offers) >= 2 else 0
                spread_pct = round((spread_rub * 100.0) / max_op, 1) if spread_rub > 0 else 0.0
                w_stats = compute_weighted_median_90d(hist_pts, bp)
                mn = min(w_stats["min_90d"], bp) if hist_pts else bp
                mx = max(w_stats["max_90d"], max_op) if hist_pts else max_op
                md = w_stats["median_90d"] if hist_pts else bp
                drop_rub = w_stats["history_drop_rub"]
                drop_pct = w_stats["history_drop_pct"]
                cur.execute(
                    """
                    UPDATE catalog_items SET
                        best_price=?, best_store_id=?, best_store_name=?, best_url=?,
                        offers_count=?, in_stock=1, store_spread_rub=?, store_spread_pct=?,
                        min_90d=?, max_90d=?, median_90d=?, history_drop_rub=?, history_drop_pct=?
                    WHERE id=?
                    """,
                    (
                        bp, best["store_id"], best["store_name"], best["url"],
                        len(active_offers), spread_rub, spread_pct,
                        mn, mx, md, drop_rub, drop_pct, iid,
                    ),
                )
            else:
                all_offers = cur.execute(
                    "SELECT price FROM store_offers WHERE item_id=? AND price>0 ORDER BY price ASC",
                    (iid,),
                ).fetchall()
                bp = int(all_offers[0]["price"]) if all_offers else int(existing_items.get(iid, {}).get("best_price") or 0)
                w_stats = compute_weighted_median_90d(hist_pts, bp)
                mn = min(w_stats["min_90d"], bp) if hist_pts and bp > 0 else (w_stats["min_90d"] if hist_pts else bp)
                mx = max(w_stats["max_90d"], bp) if hist_pts and bp > 0 else (w_stats["max_90d"] if hist_pts else bp)
                md = w_stats["median_90d"] if hist_pts else bp
                drop_rub = w_stats["history_drop_rub"] if bp > 0 else 0
                drop_pct = w_stats["history_drop_pct"] if bp > 0 else 0.0
                cur.execute(
                    """
                    UPDATE catalog_items SET
                        best_price=?, best_store_id='', best_store_name='Нет в наличии', best_url='',
                        offers_count=0, in_stock=0, store_spread_rub=0, store_spread_pct=0.0,
                        min_90d=?, max_90d=?, median_90d=?, history_drop_rub=?, history_drop_pct=?
                    WHERE id=?
                    """,
                    (bp, mn, mx, md, drop_rub, drop_pct, iid),
                )

        norm_stats = normalize_sqlite_catalog(mem)
        mem.commit()

        delta_cats = {c.strip().lower() for c in str(args.delta_categories or "").split(",") if c.strip()}
        item_cat_map = {iid: str(it["category"]) for iid, it in existing_items.items()}

        def _item_tuple(row: sqlite3.Row) -> str:
            return (
                "("
                + ", ".join(
                    [
                        sql_str(row["id"]),
                        sql_str(row["vertical"]),
                        sql_str(row["category"]),
                        sql_str(row["name"]),
                        sql_str(row["brand"]),
                        sql_str(row["mpn"]),
                        str(int(row["tier"] or 2)),
                        str(int(row["is_trap"] or 0)),
                        sql_str(row["specs_json"]),
                        sql_str(row["benchmarks_json"]),
                        sql_str(row["description"]),
                        sql_str(row["image_url"]),
                        sql_str(row["search_text"]),
                        f"{float(row['updated_at'] or 0):.2f}",
                        str(int(row["best_price"] or 0)),
                        sql_str(row["best_store_id"]),
                        sql_str(row["best_store_name"]),
                        sql_str(row["best_url"]),
                        str(int(row["offers_count"] or 0)),
                        str(int(row["in_stock"] or 0)),
                        str(int(row["overall_score"] or 50)),
                        f"{float(row['value_index'] or 0):.1f}",
                        str(int(row["store_spread_rub"] or 0)),
                        f"{float(row['store_spread_pct'] or 0):.1f}",
                        str(int(row["history_drop_rub"] or 0)),
                        f"{float(row['history_drop_pct'] or 0):.1f}",
                        str(int(row["min_90d"] or 0)),
                        str(int(row["max_90d"] or 0)),
                        str(int(row["median_90d"] or 0)),
                    ]
                )
                + ")"
            )

        def _offer_tuple(o: dict[str, Any]) -> str:
            dh = delta_hash(o["price"], bool(o["in_stock"]), o["store_name"], o["url"])
            return (
                "("
                + ", ".join(
                    [
                        sql_str(o["item_id"]),
                        sql_str(o["store_id"]),
                        sql_str(o["store_name"]),
                        str(int(o["price"])),
                        str(int(o["in_stock"])),
                        sql_str(o["url"]),
                        sql_str(o["raw_title"]),
                        sql_str(o["image_url"]),
                        sql_str(dh),
                        f"{float(o['verified_at']):.2f}",
                    ]
                )
                + ")"
            )

        # Select ONLY new DNS items or touched existing items (canon + Level 2) to minimize D1 rows_written
        items_tuples: list[str] = []
        delta_items_tuples: list[str] = []
        changed_existing_count = 0
        new_items_count = 0
        delta_renorm_count = 0
        for row in cur.execute("SELECT * FROM catalog_items").fetchall():
            iid = row["id"]
            cat_r = str(row["category"] or "")
            item_cat_map[iid] = cat_r
            prev = pre_items_state.get(iid)
            tup = _item_tuple(row)
            if prev is not None:
                if iid in touched_item_ids:
                    changed_existing_count += 1
                    items_tuples.append(tup)
                    if cat_r in delta_cats:
                        delta_items_tuples.append(tup)
                elif cat_r in delta_cats and (
                    int(row["overall_score"] or 0) != prev[2]
                    or abs(float(row["value_index"] or 0) - float(prev[3])) >= 1.0
                ):
                    delta_renorm_count += 1
                    delta_items_tuples.append(tup)
            else:
                new_items_count += 1
                items_tuples.append(tup)
                if cat_r in delta_cats:
                    delta_items_tuples.append(tup)

        offer_tuples = [_offer_tuple(o) for o in dns_offers_to_write]

        def _hist_tuple(h: tuple[str, str, int, int, int, str, str, int, float]) -> str:
            iid, day_key, mn, av, mx, bsid, bsname, ocnt, rts = h
            return (
                "("
                + ", ".join(
                    [
                        sql_str(iid),
                        sql_str(day_key),
                        str(int(mn)),
                        str(int(av)),
                        str(int(mx)),
                        sql_str(bsid),
                        sql_str(bsname),
                        str(int(ocnt)),
                        f"{float(rts):.2f}",
                    ]
                )
                + ")"
            )

        hist_multi_tuples = [_hist_tuple(h) for h in dns_history_multi]
        hist_single_tuples = [_hist_tuple(h) for h in dns_history_single]

        # Write SQL batches cleanly
        BATCH_DIR.mkdir(parents=True, exist_ok=True)
        for old in BATCH_DIR.glob("dns_batch_*.sql"):
            old.unlink()

        schema_sql = (ROOT / "migrations" / "0007_dns_store.sql").read_text(encoding="utf-8")
        (BATCH_DIR / "dns_batch_000_schema.sql").write_text(schema_sql, encoding="utf-8")

        item_prefix = (
            "INSERT INTO catalog_items "
            "(id, vertical, category, name, brand, mpn, tier, is_trap, specs_json, benchmarks_json, description, image_url, search_text, updated_at, "
            "best_price, best_store_id, best_store_name, best_url, offers_count, in_stock, overall_score, value_index, "
            "store_spread_rub, store_spread_pct, history_drop_rub, history_drop_pct, min_90d, max_90d, median_90d) VALUES"
        )
        item_conflict_suffix = (
            "ON CONFLICT(id) DO UPDATE SET "
            "mpn=excluded.mpn, specs_json=excluded.specs_json, benchmarks_json=excluded.benchmarks_json, "
            "description=CASE WHEN excluded.description != '' THEN excluded.description ELSE catalog_items.description END, "
            "best_price=excluded.best_price, best_store_id=excluded.best_store_id, best_store_name=excluded.best_store_name, "
            "best_url=excluded.best_url, offers_count=excluded.offers_count, in_stock=excluded.in_stock, "
            "overall_score=excluded.overall_score, value_index=excluded.value_index, "
            "store_spread_rub=excluded.store_spread_rub, store_spread_pct=excluded.store_spread_pct, "
            "history_drop_rub=excluded.history_drop_rub, history_drop_pct=excluded.history_drop_pct, "
            "min_90d=excluded.min_90d, max_90d=excluded.max_90d, median_90d=excluded.median_90d, updated_at=excluded.updated_at "
            "WHERE catalog_items.mpn != excluded.mpn OR catalog_items.specs_json != excluded.specs_json "
            "OR catalog_items.benchmarks_json != excluded.benchmarks_json "
            "OR catalog_items.best_price != excluded.best_price OR catalog_items.best_store_id != excluded.best_store_id "
            "OR catalog_items.offers_count != excluded.offers_count OR catalog_items.in_stock != excluded.in_stock "
            "OR catalog_items.overall_score != excluded.overall_score "
            "OR catalog_items.store_spread_rub != excluded.store_spread_rub OR catalog_items.history_drop_rub != excluded.history_drop_rub "
            "OR catalog_items.min_90d != excluded.min_90d OR catalog_items.max_90d != excluded.max_90d "
            "OR catalog_items.median_90d != excluded.median_90d OR ABS(catalog_items.value_index - excluded.value_index) >= 0.5;"
        )
        offer_prefix = "INSERT INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at) VALUES"
        offer_conflict_suffix = (
            "ON CONFLICT(item_id, store_id) DO UPDATE SET "
            "price=excluded.price, in_stock=excluded.in_stock, url=excluded.url, raw_title=excluded.raw_title, "
            "delta_hash=excluded.delta_hash, verified_at=excluded.verified_at "
            "WHERE store_offers.price != excluded.price OR store_offers.in_stock != excluded.in_stock OR store_offers.url != excluded.url;"
        )
        hist_conflict_suffix = (
            "ON CONFLICT(item_id, day_key) DO UPDATE SET "
            "min_price=MIN(price_history.min_price, excluded.min_price), "
            "avg_price=excluded.avg_price, "
            "max_price=MAX(price_history.max_price, excluded.max_price), "
            "best_store_id=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_id ELSE price_history.best_store_id END, "
            "best_store_name=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_name ELSE price_history.best_store_name END, "
            "offer_count=MAX(price_history.offer_count, excluded.offer_count), "
            "recorded_at=MAX(price_history.recorded_at, excluded.recorded_at) "
            "WHERE excluded.min_price < price_history.min_price OR excluded.max_price > price_history.max_price "
            "OR excluded.offer_count != price_history.offer_count OR excluded.best_store_id != price_history.best_store_id;"
        )
        hist_prefix = "INSERT INTO price_history (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at) VALUES"

        item_stmts = chunked_multirow_sql(item_prefix, items_tuples, item_conflict_suffix, rows_per_stmt=20)
        offer_stmts = chunked_multirow_sql(offer_prefix, offer_tuples, offer_conflict_suffix, rows_per_stmt=25)
        hist_multi_stmts = chunked_multirow_sql(hist_prefix, hist_multi_tuples, hist_conflict_suffix, rows_per_stmt=35)
        hist_single_stmts = chunked_multirow_sql(hist_prefix, hist_single_tuples, hist_conflict_suffix, rows_per_stmt=35)

        item_stmts_per_file = max(5, args.batch_size // 20)
        offer_stmts_per_file = max(5, args.batch_size // 25)
        hist_stmts_per_file = max(5, args.batch_size // 35)
        batch_idx = 1
        for stmts, suffix, per_file in (
            (item_stmts, "items", item_stmts_per_file),
            (offer_stmts, "offers", offer_stmts_per_file),
            (hist_multi_stmts, "history_multi", hist_stmts_per_file),
        ):
            for i in range(0, len(stmts), per_file):
                chunk = stmts[i : i + per_file]
                bf = BATCH_DIR / f"dns_batch_{batch_idx:03d}_{suffix}.sql"
                bf.write_text("\n".join(chunk) + "\n", encoding="utf-8")
                batch_idx += 1

        now = time.time()
        dur_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        total_hist_rows = len(dns_history_multi) + len(dns_history_single)
        sync_meta = {
            "verified_at": now,
            "source": "dnsight/dnsight.db",
            "new_items": new_items_count,
            "updated_items": changed_existing_count,
            "canon_matches": len(canon_matches),
            "level2_merges": len(level2_merged_pids),
            "dns_offers": len(dns_offers_to_write),
            "dns_history_rows": total_hist_rows,
            "dns_history_multi_rows": len(dns_history_multi),
            "dns_history_single_rows": len(dns_history_single),
            "categories": cat_imported_counts,
        }
        finalize_sql = "\n".join(
            [
                "INSERT INTO catalog_fts (item_id, name, brand, category, search_text) "
                "SELECT id, name, brand, category, search_text FROM catalog_items "
                "WHERE in_stock = 1 AND id NOT IN (SELECT item_id FROM catalog_fts);",
                "UPDATE price_alerts SET last_seen_price = COALESCE((SELECT best_price FROM catalog_items WHERE catalog_items.id = price_alerts.item_id), last_seen_price) "
                "WHERE status = 'active' AND last_seen_price != COALESCE((SELECT best_price FROM catalog_items WHERE catalog_items.id = price_alerts.item_id), last_seen_price);",
                f"UPDATE price_alerts SET status = 'triggered', triggered_at = {now:.2f} WHERE status = 'active' AND last_seen_price > 0 AND last_seen_price <= target_price;",
                f"DELETE FROM catalog_cache WHERE EXISTS (SELECT 1 FROM catalog_items WHERE updated_at >= {now - 5:.2f});",
                "INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES ("
                f"'dnsight_sqlite_import', {len(dns_offers_to_write)}, {new_items_count + changed_existing_count}, 0, {skipped_no_price}, {dur_ms}, "
                f"{sql_str(json.dumps(sync_meta, ensure_ascii=False))}, {now:.2f});",
            ]
        )
        (BATCH_DIR / "dns_batch_990_finalize.sql").write_text(finalize_sql + "\n", encoding="utf-8")

        single_idx = 1
        for i in range(0, len(hist_single_stmts), hist_stmts_per_file):
            chunk = hist_single_stmts[i : i + hist_stmts_per_file]
            bf = BATCH_DIR / f"dns_batch_995_history_single_{single_idx:02d}.sql"
            bf.write_text("\n".join(chunk) + "\n", encoding="utf-8")
            single_idx += 1

        if delta_cats:
            delta_dir = Path(args.delta_dir)
            delta_dir.mkdir(parents=True, exist_ok=True)
            for old in delta_dir.glob("dns_delta_*.sql"):
                old.unlink()

            delta_offers = [o for o in dns_offers_to_write if item_cat_map.get(o["item_id"]) in delta_cats]
            delta_offer_tuples = [_offer_tuple(o) for o in delta_offers]
            delta_hist_multi = [h for h in dns_history_multi if item_cat_map.get(h[0]) in delta_cats]
            delta_hist_single = [h for h in dns_history_single if item_cat_map.get(h[0]) in delta_cats]
            delta_hm_tuples = [_hist_tuple(h) for h in delta_hist_multi]
            delta_hs_tuples = [_hist_tuple(h) for h in delta_hist_single]

            d_item_stmts = chunked_multirow_sql(item_prefix, delta_items_tuples, item_conflict_suffix, rows_per_stmt=20)
            d_offer_stmts = chunked_multirow_sql(offer_prefix, delta_offer_tuples, offer_conflict_suffix, rows_per_stmt=25)
            d_hm_stmts = chunked_multirow_sql(hist_prefix, delta_hm_tuples, hist_conflict_suffix, rows_per_stmt=35)
            d_hs_stmts = chunked_multirow_sql(hist_prefix, delta_hs_tuples, hist_conflict_suffix, rows_per_stmt=35)

            d_idx = 1
            for stmts, suffix, per_file in (
                (d_item_stmts, "items", item_stmts_per_file),
                (d_offer_stmts, "offers", offer_stmts_per_file),
                (d_hm_stmts, "history_multi", hist_stmts_per_file),
            ):
                for i in range(0, len(stmts), per_file):
                    chunk = stmts[i : i + per_file]
                    bf = delta_dir / f"dns_delta_{d_idx:03d}_{suffix}.sql"
                    bf.write_text("\n".join(chunk) + "\n", encoding="utf-8")
                    d_idx += 1

            delta_sync_meta = {
                "verified_at": now,
                "source": "dnsight/dnsight.db",
                "delta_categories": sorted(delta_cats),
                "delta_items": len(delta_items_tuples),
                "delta_renorm_items": delta_renorm_count,
                "delta_offers": len(delta_offers),
                "delta_history_rows": len(delta_hist_multi) + len(delta_hist_single),
                "canon_matches": len(canon_matches),
                "categories": {k: v for k, v in cat_imported_counts.items() if k in delta_cats},
            }
            delta_finalize_sql = "\n".join(
                [
                    f"DELETE FROM catalog_fts WHERE item_id IN (SELECT id FROM catalog_items WHERE updated_at >= {now - 5:.2f});",
                    f"INSERT INTO catalog_fts (item_id, name, brand, category, search_text) "
                    f"SELECT id, name, brand, category, search_text FROM catalog_items "
                    f"WHERE in_stock = 1 AND (updated_at >= {now - 5:.2f} OR id NOT IN (SELECT item_id FROM catalog_fts));",
                    "UPDATE price_alerts SET last_seen_price = COALESCE((SELECT best_price FROM catalog_items WHERE catalog_items.id = price_alerts.item_id), last_seen_price) "
                    "WHERE status = 'active' AND last_seen_price != COALESCE((SELECT best_price FROM catalog_items WHERE catalog_items.id = price_alerts.item_id), last_seen_price);",
                    f"UPDATE price_alerts SET status = 'triggered', triggered_at = {now:.2f} WHERE status = 'active' AND last_seen_price > 0 AND last_seen_price <= target_price;",
                    f"DELETE FROM catalog_cache WHERE EXISTS (SELECT 1 FROM catalog_items WHERE updated_at >= {now - 5:.2f});",
                    "INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES ("
                    f"'dnsight_sqlite_delta', {len(delta_offers)}, {len(delta_items_tuples)}, 0, {skipped_no_price}, {dur_ms}, "
                    f"{sql_str(json.dumps(delta_sync_meta, ensure_ascii=False))}, {now:.2f});",
                ]
            )
            (delta_dir / "dns_delta_990_finalize.sql").write_text(delta_finalize_sql + "\n", encoding="utf-8")

            d_single_idx = 1
            for i in range(0, len(d_hs_stmts), hist_stmts_per_file):
                chunk = d_hs_stmts[i : i + hist_stmts_per_file]
                bf = delta_dir / f"dns_delta_995_history_single_{d_single_idx:02d}.sql"
                bf.write_text("\n".join(chunk) + "\n", encoding="utf-8")
                d_single_idx += 1

            delta_files = sorted(delta_dir.glob("dns_delta_*.sql"))
            print(
                f"  Delta SQL ({sorted(delta_cats)}): items={len(delta_items_tuples)} (renorm={delta_renorm_count}), "
                f"offers={len(delta_offers)}, history={len(delta_hist_multi) + len(delta_hist_single)} "
                f"({len(delta_files)} files in {delta_dir})",
                flush=True,
            )

        if args.update_canonical_snapshot:
            snap_path = DATA_DIR / "live_verified_snapshot.json"
            snap = json.loads(snap_path.read_text(encoding="utf-8"))
            kept_offers = [o for o in snap.get("offers", []) if o.get("store_id") != "dns"]
            for cid, (_, rec) in sorted(canon_matches.items()):
                kept_offers.append(
                    {
                        "hardware_id": cid,
                        "store_id": "dns",
                        "store_name": "DNS",
                        "price": rec["price"],
                        "in_stock": True,
                        "url": rec["url"],
                        "raw_title": rec["raw_name"],
                        "image_url": "",
                        "verified_at": rec["verified_at"],
                        "is_live_verified": True,
                    }
                )
            snap["offers"] = kept_offers
            snap.setdefault("stores", {})["dns"] = {
                "raw_listings": sum(1 for r in dns_records if r["is_active"] == 1),
                "matched_models": len(canon_matches),
                "errors": [],
            }
            snap_path.write_text(json.dumps(snap, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        dns_conn.close()
        mem.close()

        print(f"=== DNSIGHT IMPORT PREPARED in {time.perf_counter() - t0:.2f}s ===", flush=True)
        print(f"  Priced DNS products processed: {len(dns_records)} (skipped without price: {skipped_no_price})", flush=True)
        print(f"  Tier 1 (canonical PC builder offers): {len(canon_matches)}", flush=True)
        print(f"  Tier 2 (cross-store merges): {len(level2_merged_pids)} -> {l2_by_cat}", flush=True)
        print(f"  Tier 3 (new DNS catalog_items): {new_items_count} (updated existing items: {changed_existing_count})", flush=True)
        print(f"  Total DNS store_offers: {len(dns_offers_to_write)} | price_history rows: {total_hist_rows} (multi/merged={len(dns_history_multi)}, single={len(dns_history_single)})", flush=True)
        print(f"  Normalized items in memory: {norm_stats['items_normalized']}", flush=True)
        print(f"  Imported by category: {json.dumps(cat_imported_counts, ensure_ascii=False)}", flush=True)
        print(f"  Bad/suspicious brands: {len(bad_brands_found)} {bad_brands_found[:5]}", flush=True)
        batch_files = sorted(BATCH_DIR.glob("dns_batch_*.sql"))
        print(f"  Wrote {len(batch_files)} SQL files to {BATCH_DIR}", flush=True)

    if args.apply_local or args.apply_remote:
        env = get_windows_proxy_env()
        use_delta = bool(str(args.delta_categories or "").strip())
        target_dir = Path(args.delta_dir) if use_delta else BATCH_DIR
        pattern = "dns_delta_*.sql" if use_delta else "dns_batch_*.sql"
        batch_files = sorted(target_dir.glob(pattern))
        if not batch_files:
            raise RuntimeError(f"No batch files found in {target_dir} matching {pattern}")
        if args.resume_from:
            batch_files = [b for b in batch_files if b.name >= args.resume_from]

        def _batch_phase(fname: str) -> str:
            for p in ("schema", "items", "offers", "history_multi", "finalize", "history_single"):
                if p in fname:
                    return p
            return "other"

        for remote in ([False] if args.apply_local else []) + ([True] if args.apply_remote else []):
            mode_lbl = "REMOTE" if remote else "LOCAL"
            total_rw = 0
            phase_rw: dict[str, int] = {}
            stopped_early = False
            budget = D1DailyBudget(ceiling=max(1000, int(args.max_remote_rows_written))) if remote else None
            print(f"\nApplying {len(batch_files)} batches to {mode_lbl} D1...", flush=True)
            for idx, bf in enumerate(batch_files, 1):
                if remote and "history_single" in bf.name and total_rw + 3500 > args.max_remote_rows_written:
                    print(
                        f"  [{mode_lbl}] Quota safety ceiling reached (total_rw={total_rw}, max={args.max_remote_rows_written}); "
                        f"stopping cleanly before {bf.name}. Core catalog, offers, multi-day history, FTS5, and partial indexes are committed.",
                        flush=True,
                    )
                    stopped_early = True
                    break
                if budget is not None:
                    try:
                        budget.check_can_write(1)
                    except D1BudgetExceededError as exc:
                        abort_on_budget(exc)
                rw = run_wrangler_batch(bf, remote=remote, env=env)
                total_rw += rw
                if budget is not None:
                    budget.record("import_dnsight_db", rw, bf.name)
                ph = _batch_phase(bf.name)
                phase_rw[ph] = phase_rw.get(ph, 0) + rw
                print(f"  [{mode_lbl}] {idx}/{len(batch_files)} {bf.name}: rows_written={rw} (cum={total_rw})", flush=True)
            print(
                f"{mode_lbl} D1 import {'PAUSED AT CEILING' if stopped_early else 'COMPLETE'}! "
                f"Total rows_written={total_rw} | by_phase={phase_rw}",
                flush=True,
            )


if __name__ == "__main__":
    main()
