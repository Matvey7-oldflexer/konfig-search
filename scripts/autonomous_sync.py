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

from engine.live_stores import RawStoreListing, select_best_canonical_model  # noqa: E402
from engine.methodology import compute_raw_component_score  # noqa: E402
from engine.spec_extractor import extract_rich_specs  # noqa: E402
from scripts.d1_budget import D1BudgetExceededError, D1DailyBudget, abort_on_budget  # noqa: E402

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

ALLOWED_CATEGORIES = {"gpu", "cpu", "mobo", "ram", "ssd", "hdd", "psu", "cooler", "case", "monitor", "laptop"}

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
]

# KNS paginated open catalogs (federal store with FREE pickup in 11 major Russian cities!)
KNS_SOURCES: list[tuple[str, str, str, int]] = [
    ("laptop", "laptop", "https://www.kns.ru/catalog/noutbuki/", 6),
    ("monitor", "monitor", "https://www.kns.ru/catalog/monitory/", 6),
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
    if category not in ALLOWED_CATEGORIES:
        return None
    text = f"{title} {desc}"
    low = text.lower().replace("ё", "е")
    if any(b in low for b in ("уценка", "б/у", "refurb", "чехол для", "пленка для", "стекло для", "кабель для", "накладка на")):
        return None

    specs = extract_rich_specs(category, title, desc)

    if category == "monitor":
        if price < 4500 or "кронштейн" in low:
            return None
        diag = float(specs.get("diagonal_in") or 0.0)
        if diag < 18 or diag > 55:
            return None
        res_tier = str(specs.get("res_tier") or "Full HD")
        hz = int(specs.get("refresh_hz") or 75)
        panel = str(specs.get("panel_type") or "IPS")
        res_pts = {"Full HD": 22, "2K QHD": 36, "2.5K / QHD": 36, "UltraWide QHD": 40, "4K UHD": 46}.get(res_tier, 22)
        hz_pts = min(30, int(max(0, hz - 60) * 0.14) + 8)
        panel_pts = {"OLED": 26, "IPS": 18, "VA": 14, "TN": 8}.get(panel, 12)
        score = min(100, res_pts + hz_pts + panel_pts + (4 if specs.get("has_usbc") else 0) + (3 if specs.get("has_dp") else 0) + (2 if specs.get("has_sync") else 0))
        tier = 5 if panel == "OLED" or ("4K" in res_tier and hz >= 120) else (4 if ("QHD" in res_tier and hz >= 144) else (3 if hz >= 144 or res_tier != "Full HD" else 2))
        return specs, {"overall_score": score}, tier

    if category == "laptop":
        if price < 20000 or any(b in low for b in ("сумка", "рюкзак", "подставка", "зарядн", "адаптер")):
            return None
        ram_gb = int(specs.get("ram_gb") or 16)
        ssd_gb = int(specs.get("ssd_gb") or 512)
        has_dgpu = bool(specs.get("has_dgpu"))
        cpu_str = str(specs.get("cpu_model") or "").lower()
        cpu_score = 86 if any(k in cpu_str for k in ("m3", "m4", "ultra 9", "i9", "ryzen 9")) else (76 if any(k in cpu_str for k in ("ultra 7", "i7", "ryzen 7", "m1", "m2")) else (64 if any(k in cpu_str for k in ("i5", "ryzen 5", "ultra 5")) else 42))
        gpu_str = str(specs.get("gpu_model") or "").lower()
        gpu_score = 92 if "5080" in gpu_str or "5090" in gpu_str or "4090" in gpu_str else (78 if "5070" in gpu_str or "4080" in gpu_str or "4070" in gpu_str else (64 if has_dgpu else 26))
        ram_pts = 100 if ram_gb >= 32 else (78 if ram_gb >= 16 else 44)
        ssd_pts = 100 if ssd_gb >= 2000 else (85 if ssd_gb >= 1000 else 65)
        score = int(round(0.38 * cpu_score + 0.34 * gpu_score + 0.16 * ram_pts + 0.12 * ssd_pts))
        tier = 5 if gpu_score >= 82 or price >= 200000 else (4 if has_dgpu and gpu_score >= 64 else (3 if has_dgpu or ram_gb >= 32 else 2))
        return specs, {"overall_score": score}, tier

    if category == "hdd":
        if price < 2500:
            return None
        gb = int(specs.get("gb") or 1000)
        rpm = int(specs.get("rpm") or 5400)
        return specs, {"overall_score": min(100, 35 + min(45, gb // 250) + (15 if rpm >= 7200 else 5))}, 4 if gb >= 8000 else (3 if gb >= 4000 else 2)

    # Extra PC components (discovered beyond canonical PC builder models)
    if price < 1200:
        return None
    raw_sc, src = compute_raw_component_score(category, "", title, specs, {})
    bm: dict[str, Any] = {"raw_score": round(raw_sc, 1), "score_source": src}
    if category in ("cpu", "gpu"):
        bm["passmark_score"] = round(raw_sc, 1)
        norm_approx = min(100.0, 100.0 * raw_sc / (70100.0 if category == "cpu" else 39047.0))
        tier = 5 if norm_approx >= 70 else (4 if norm_approx >= 40 else (3 if norm_approx >= 20 else 2))
    else:
        bm["overall_score"] = round(raw_sc, 1)
        tier = 4 if raw_sc >= 80 else (3 if raw_sc >= 55 else 2)
    return specs, bm, tier


# ---------------------------------------------------------------------------
# Store Crawlers: CompDay + KNS + Optional YML URLs
# ---------------------------------------------------------------------------

def crawl_compday_category(vertical: str, category: str, url: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    out: list[dict[str, Any]] = []
    try:
        body = _get(url)
    except Exception as e:
        print(f"  [compday/{category}] ERR: {e}", flush=True)
        return out, {
            "store_id": "compday",
            "category": category,
            "ok": False,
            "complete": 0,
            "offers_seen": 0,
            "error": str(e)[:240],
        }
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
    return out, {
        "store_id": "compday",
        "category": category,
        "ok": True,
        "complete": 1 if len(out) > 0 else 0,
        "offers_seen": len(out),
        "error": "",
    }


def crawl_kns_category(vertical: str, category: str, base_url: str, max_pages: int) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    err_msg = ""
    exhausted = False
    for page in range(1, max_pages + 1):
        url = base_url if page == 1 else f"{base_url}page{page}/"
        try:
            body = _get(url)
        except Exception as e:
            err_msg = str(e)[:240]
            if page == 1:
                print(f"  [kns/{category}] ERR: {e}", flush=True)
            break
        blocks = body.split('itemtype="http://schema.org/Product"')[1:]
        if not blocks:
            exhausted = True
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
            exhausted = True
            break
        time.sleep(0.18)
    return out, {
        "store_id": "kns",
        "category": category,
        "ok": not bool(err_msg),
        "complete": 1 if (not err_msg and exhausted and len(out) > 0) else 0,
        "offers_seen": len(out),
        "error": err_msg,
    }


def fetch_partner_yml_feeds() -> tuple[list[dict[str, Any]], dict[str, Any]]:
    raw = os.environ.get("YML_FEED_URLS", "").strip()
    if not raw:
        return [], {"store_id": "yml", "category": "all", "ok": True, "complete": 0, "offers_seen": 0, "error": ""}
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
    return out, {
        "store_id": "yml",
        "category": "all",
        "ok": True,
        "complete": 1 if len(out) > 0 else 0,
        "offers_seen": len(out),
        "error": "",
    }


# ---------------------------------------------------------------------------
# Materialization, SQL Batch Generation & Cloudflare D1 Upload
# ---------------------------------------------------------------------------

def sql_str(val: Any) -> str:
    s = "" if val is None else str(val)
    return "'" + s.replace("'", "''") + "'"


def compute_overall_and_value(
    cat: str,
    price: int,
    specs: dict[str, Any],
    benchmarks: dict[str, Any],
    item_id: str = "",
    name: str = "",
) -> tuple[int, float]:
    raw_sc, _ = compute_raw_component_score(cat, item_id, name, specs, benchmarks)
    if cat == "cpu":
        sc_f = max(0.0, min(100.0, round(100.0 * raw_sc / 70100.0, 1)))
    elif cat == "gpu":
        sc_f = max(0.0, min(100.0, round(100.0 * raw_sc / 39047.0, 1)))
    else:
        sc_f = max(0.0, min(100.0, round(raw_sc, 1)))
    sc = int(round(sc_f))
    vi = round(min(100.0, (sc_f / max(1, price)) * 10000.0), 1)
    return sc, vi


def build_search_text(name: str, brand: str, mpn: str, cat: str, vertical: str, desc: str, specs: dict[str, Any]) -> str:
    parts = [name, brand, mpn, cat, vertical, desc]
    for v in specs.values():
        if isinstance(v, (str, int, float)):
            parts.append(str(v))
        elif isinstance(v, list):
            parts.extend(str(x) for x in v)
    return " ".join(p for p in parts if p).lower().replace("ё", "е")[:600]


def upload_sql_via_d1_api(sql_text: str, account_id: str, db_id: str, api_token: str) -> int:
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
        result = data.get("result")
        rows_written = 0
        if isinstance(result, list):
            for entry in result:
                if isinstance(entry, dict):
                    rows_written += int((entry.get("meta") or {}).get("rows_written") or 0)
        elif isinstance(result, dict):
            rows_written += int((result.get("meta") or {}).get("rows_written") or 0)
        return rows_written


def upload_sql_via_wrangler(sql_file: Path) -> int:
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
    res = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = (res.stdout or "") + "\n" + (res.stderr or "")
    if res.returncode != 0:
        raise RuntimeError(f"Wrangler D1 upload failed ({sql_file.name}): {res.stderr or res.stdout}")
    rows_written = 0
    for m in re.finditer(r'"rows_written":\s*(\d+)', out):
        rows_written += int(m.group(1))
    return rows_written


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply-remote", action="store_true", help="Upload SQL batches to remote Cloudflare D1 konfig-db")
    ap.add_argument("--use-d1-api", action="store_true", help="Use Cloudflare D1 REST API (for GitHub Actions CI)")
    ap.add_argument("--batch-size", type=int, default=450, help="SQL statements per batch file")
    ap.add_argument("--max-remote-rows-written", type=int, default=85000, help="Safety ceiling for remote D1 rows_written (Free tier: 100k/day)")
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
    source_states: list[dict[str, Any]] = []
    seen_urls_by_store_cat: dict[tuple[str, str], set[str]] = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(crawl_compday_category, v, c, u) for v, c, u in COMPDAY_SOURCES]
        futs += [pool.submit(crawl_kns_category, v, c, u, mp) for v, c, u, mp in KNS_SOURCES]
        futs.append(pool.submit(fetch_partner_yml_feeds))
        for f in futs:
            try:
                rows, st = f.result()
                raw_listings.extend(rows)
                source_states.append(st)
                for lst in rows:
                    u = str(lst.get("url") or "").strip()
                    if u:
                        seen_urls_by_store_cat.setdefault((lst["store_id"], lst["category"]), set()).add(u)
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
        clean_t = re.sub(r"^(?:монитор|ноутбук|видеокарта|процессор|материнская плата|модуль памяти|накопитель|блок питания|кулер|корпус)\s+", "", title.lower())
        clean_t = re.sub(r"[^a-zа-я0-9]+", "", clean_t)[:48]
        return f"sig:{cat}:{brand.lower()}:{clean_t}"

    # 3. Match to canonical PC models OR algorithmically register/merge multi-store catalog items!
    canon_kns_hits = 0
    new_items_added = 0
    cross_store_merges = 0
    claimed_canon_skus: set[tuple[str, str]] = {
        (o["store_id"], o.get("url") or o.get("raw_title", ""))
        for o in offers_by_key.values()
        if o.get("url") or o.get("raw_title")
    }

    for lst in raw_listings:
        cat = lst["category"]
        if cat not in ALLOWED_CATEGORIES:
            continue
        vert = lst["vertical"]
        title = lst["title"]
        desc = lst["desc"]
        price = lst["price"]
        sid = lst["store_id"]
        sname = lst["store_name"]

        # Step A: Match at most one canonical PC builder model per SKU (K01, K07)
        sku_key = (sid, lst["url"] or title)
        if sku_key in claimed_canon_skus:
            continue
        matched_canon_id: str | None = None
        if cat in canon_by_cat:
            tmp = RawStoreListing(
                store_id=sid, store_name=sname, category=cat, raw_title=title,
                price=price, in_stock=True, url=lst["url"], image_url=lst["image_url"]
            )
            winner = select_best_canonical_model(tmp, canon_by_cat[cat])
            if winner:
                matched_canon_id = winner["id"]
                claimed_canon_skus.add(sku_key)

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

    # 4. Compute materialized aggregates per item with two-pass per-category 0..100 normalization
    offers_grouped: dict[str, list[dict[str, Any]]] = {}
    for o in offers_by_key.values():
        offers_grouped.setdefault(o["item_id"], []).append(o)

    cat_counts: dict[str, int] = {}
    store_counts: dict[str, int] = {}
    item_stmts: list[str] = []
    offer_stmts: list[str] = []
    hist_stmts: list[str] = []

    prepared_by_cat: dict[str, list[dict[str, Any]]] = {}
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
        raw_sc, src = compute_raw_component_score(it["category"], iid, it["name"], it["specs"], it["benchmarks"])
        prepared_by_cat.setdefault(it["category"], []).append({
            "iid": iid,
            "it": it,
            "olist": olist,
            "best": best,
            "min_p": min_p,
            "max_p": max_p,
            "avg_p": avg_p,
            "spread_rub": spread_rub,
            "spread_pct": spread_pct,
            "img": img,
            "raw_sc": raw_sc,
            "src": src,
        })

    for entries in prepared_by_cat.values():
        ref_pool = [e for e in entries if int(e["it"].get("is_trap") or 0) == 0 and e["min_p"] > 0]
        score_pool = ref_pool or entries
        max_raw = max([1e-6] + [e["raw_sc"] for e in score_pool])

        for e in entries:
            score_f = max(0.0, min(100.0, round(100.0 * e["raw_sc"] / max_raw, 1)))
            e["score_f"] = score_f
            e["raw_ben"] = (score_f / e["min_p"]) if e["min_p"] > 0 else 0.0

        ben_pool = [e for e in entries if int(e["it"].get("is_trap") or 0) == 0 and e["min_p"] > 0]
        active_ben = ben_pool or [e for e in entries if e["min_p"] > 0]
        max_ben = max([1e-9] + [e["raw_ben"] for e in active_ben])

        for e in entries:
            iid = e["iid"]
            it = e["it"]
            olist = e["olist"]
            best = e["best"]
            min_p = e["min_p"]
            max_p = e["max_p"]
            avg_p = e["avg_p"]
            spread_rub = e["spread_rub"]
            spread_pct = e["spread_pct"]
            img = e["img"]

            benefit = max(0.0, min(100.0, round(100.0 * e["raw_ben"] / max_ben, 1))) if min_p > 0 else 0.0
            bm = dict(it["benchmarks"])
            bm["methodology_score"] = e["score_f"]
            bm["methodology_benefit"] = benefit
            bm["raw_score"] = round(e["raw_sc"], 1)
            bm["score_source"] = e["src"]
            it["benchmarks"] = bm

            sc = int(round(e["score_f"]))
            vi = benefit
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
                f"median_90d=CASE WHEN catalog_items.median_90d > 0 THEN catalog_items.median_90d ELSE excluded.median_90d END, "
                f"history_drop_rub=CASE WHEN catalog_items.median_90d > excluded.best_price THEN catalog_items.median_90d - excluded.best_price ELSE 0 END, "
                f"history_drop_pct=CASE WHEN catalog_items.median_90d > excluded.best_price THEN ROUND(((catalog_items.median_90d - excluded.best_price) * 100.0) / catalog_items.median_90d, 1) ELSE 0 END "
                f"WHERE catalog_items.best_price != excluded.best_price OR catalog_items.offers_count != excluded.offers_count OR catalog_items.in_stock != 1 "
                f"OR catalog_items.overall_score != excluded.overall_score OR ABS(catalog_items.value_index - excluded.value_index) >= 0.5;"
            )

            for x in olist:
                dhash = f"{int(x['price'])}|1"
                offer_stmts.append(
                    f"INSERT INTO store_offers (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at, last_seen_at, consecutive_misses) VALUES ("
                    f"{sql_str(iid)}, {sql_str(x['store_id'])}, {sql_str(x['store_name'])}, {x['price']}, 1, "
                    f"{sql_str(x['url'])}, {sql_str(x['raw_title'])}, {sql_str(x['image_url'])}, {sql_str(dhash)}, {x['verified_at']:.2f}, {now:.2f}, 0) "
                    f"ON CONFLICT(item_id, store_id) DO UPDATE SET price=excluded.price, in_stock=1, url=excluded.url, "
                    f"raw_title=excluded.raw_title, image_url=CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE store_offers.image_url END, "
                    f"delta_hash=excluded.delta_hash, verified_at=excluded.verified_at, "
                    f"last_seen_at=excluded.last_seen_at, consecutive_misses=0 "
                    f"WHERE store_offers.price != excluded.price OR store_offers.in_stock != 1 OR store_offers.url != excluded.url OR COALESCE(store_offers.consecutive_misses, 0) != 0;"
                )

            hist_stmts.append(
                f"INSERT INTO price_history (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at) "
                f"SELECT {sql_str(iid)}, {sql_str(day_key)}, {min_p}, {avg_p}, {max_p}, {sql_str(best['store_id'])}, {sql_str(best['store_name'])}, {len(olist)}, {now:.2f} "
                f"WHERE NOT EXISTS ("
                f"SELECT 1 FROM price_history ph WHERE ph.item_id = {sql_str(iid)} "
                f"AND ph.day_key = (SELECT MAX(day_key) FROM price_history WHERE item_id = {sql_str(iid)}) "
                f"AND ph.min_price = {min_p} AND ph.max_price = {max_p} AND ph.offer_count = {len(olist)} AND ph.best_store_id = {sql_str(best['store_id'])}"
                f") "
                f"ON CONFLICT(item_id, day_key) DO UPDATE SET min_price=MIN(price_history.min_price, excluded.min_price), "
                f"avg_price=excluded.avg_price, max_price=MAX(price_history.max_price, excluded.max_price), "
                f"best_store_id=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_id ELSE price_history.best_store_id END, "
                f"best_store_name=CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_name ELSE price_history.best_store_name END, "
                f"offer_count=excluded.offer_count, recorded_at=excluded.recorded_at "
                f"WHERE price_history.min_price != excluded.min_price OR price_history.max_price != excluded.max_price "
                f"OR price_history.offer_count != excluded.offer_count OR price_history.best_store_id != excluded.best_store_id;"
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

    state_stmts: list[str] = []
    stale_miss_stmts: list[str] = []
    for st in source_states:
        sid_st = st["store_id"]
        cat_st = st["category"]
        ok_flag = 1 if st["ok"] else 0
        comp_flag = int(st["complete"])
        seen_cnt = int(st["offers_seen"])
        err_txt = str(st["error"] or "")
        state_status = "error" if not ok_flag else ("complete" if comp_flag == 1 else ("partial" if seen_cnt > 0 else "empty"))
        state_stmts.append(
            f"INSERT INTO sync_source_state (source_id, category, last_checked_at, last_complete_at, items_seen, status, last_error) VALUES ("
            f"{sql_str(sid_st)}, {sql_str(cat_st)}, {now:.2f}, {now if comp_flag == 1 else 0:.2f}, {seen_cnt}, {sql_str(state_status)}, {sql_str(err_txt)}) "
            f"ON CONFLICT(source_id, category) DO UPDATE SET "
            f"last_checked_at=excluded.last_checked_at, "
            f"last_complete_at=CASE WHEN excluded.status = 'complete' THEN excluded.last_complete_at ELSE sync_source_state.last_complete_at END, "
            f"items_seen=excluded.items_seen, status=excluded.status, last_error=excluded.last_error;"
        )
        # Safe 2-miss stale cleanup strictly on completed store+category pairs (K14)
        if comp_flag == 1 and seen_cnt > 0 and sid_st in ("compday", "kns"):
            seen_set = set(seen_urls_by_store_cat.get((sid_st, cat_st), set()))
            # Protect URLs seeded from live_verified_snapshot in the same run
            for o in offers_by_key.values():
                if o["store_id"] == sid_st and items_by_id.get(o["item_id"], {}).get("category") == cat_st and o.get("url"):
                    seen_set.add(o["url"])
            if 0 < len(seen_set) <= 500:
                urls_sql = ", ".join(sql_str(u) for u in sorted(seen_set))
                stale_miss_stmts.append(
                    f"UPDATE store_offers SET "
                    f"consecutive_misses = COALESCE(consecutive_misses, 0) + 1, "
                    f"in_stock = CASE WHEN COALESCE(consecutive_misses, 0) + 1 >= 2 THEN 0 ELSE in_stock END, "
                    f"delta_hash = CASE WHEN COALESCE(consecutive_misses, 0) + 1 >= 2 THEN price || '|0' ELSE delta_hash END "
                    f"WHERE store_id = {sql_str(sid_st)} AND in_stock = 1 "
                    f"AND item_id IN (SELECT id FROM catalog_items WHERE category = {sql_str(cat_st)}) "
                    f"AND url NOT IN ({urls_sql});"
                )

    sync_meta_payload = {
        "verified_at": now,
        "items": total_items,
        "offers": total_offers,
        "total_verified_offers": total_offers,
        "models_covered": len(offers_grouped),
        "total_models": len(canonical_models),
        "sources_attempted": len(source_states),
        "sources_succeeded": sum(1 for s in source_states if s["ok"]),
        "categories_completed": sum(1 for s in source_states if s["complete"] == 1),
        "categories": cat_counts,
        "stores": store_counts,
    }

    # Finalize SQL: refresh changed items (updated_at >= now - 5) and insert newly-added items into FTS5
    finalize_stmts = (
        state_stmts
        + stale_miss_stmts
        + [
            f"DELETE FROM catalog_fts WHERE item_id IN (SELECT id FROM catalog_items WHERE updated_at >= {now - 5:.2f});",
            f"INSERT INTO catalog_fts (item_id, name, brand, category, search_text) "
            f"SELECT id, name, brand, category, search_text FROM catalog_items "
            f"WHERE in_stock = 1 AND (updated_at >= {now - 5:.2f} OR id NOT IN (SELECT item_id FROM catalog_fts));",
            "UPDATE price_alerts SET last_seen_price = COALESCE((SELECT best_price FROM catalog_items WHERE catalog_items.id = price_alerts.item_id), last_seen_price) "
            "WHERE status = 'active' AND last_seen_price != COALESCE((SELECT best_price FROM catalog_items WHERE catalog_items.id = price_alerts.item_id), last_seen_price);",
            f"UPDATE price_alerts SET status = 'triggered', triggered_at = {now:.2f}, delivery_status = CASE WHEN channel = 'telegram' AND chat_id != '' THEN 'pending' ELSE 'web_only' END "
            f"WHERE status = 'active' AND last_seen_price > 0 AND last_seen_price <= target_price;",
            f"INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) "
            f"SELECT 'autonomous_v4_sync', {total_offers}, "
            f"(SELECT COUNT(*) FROM catalog_items WHERE updated_at >= {now - 5:.2f}), "
            f"MAX(0, {total_offers} - (SELECT COUNT(*) FROM catalog_items WHERE updated_at >= {now - 5:.2f})), "
            f"0, {duration_ms}, "
            f"{sql_str(json.dumps(sync_meta_payload, ensure_ascii=False))}, {now:.2f};",
        ]
    )

    # Write clean SQL batch files (items, offers & finalize first, then deduplicated price_history)
    BATCH_DIR.mkdir(parents=True, exist_ok=True)
    for old in BATCH_DIR.glob("batch_*.sql"):
        old.unlink()

    all_stmts = item_stmts + offer_stmts + finalize_stmts + hist_stmts
    bsz = max(50, args.batch_size)
    batch_files: list[Path] = []
    for idx in range(0, len(all_stmts), bsz):
        chunk = all_stmts[idx : idx + bsz]
        bf = BATCH_DIR / f"batch_{len(batch_files):03d}.sql"
        bf.write_text("\n".join(chunk) + "\n", encoding="utf-8")
        batch_files.append(bf)
    print(f"Wrote {len(batch_files)} SQL batch files to {BATCH_DIR}", flush=True)

    if args.apply_remote:
        total_rw = 0
        max_rw = max(1000, int(args.max_remote_rows_written))
        budget = D1DailyBudget(ceiling=max_rw)
        if args.use_d1_api:
            acct = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
            db_id = (os.environ.get("CLOUDFLARE_D1_DB_ID") or "").strip() or "b0296dc9-5d90-4666-8374-b887fa7fec46"
            tok = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
            if not acct or not tok:
                print("ERROR: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required for --apply-remote --use-d1-api", file=sys.stderr, flush=True)
                sys.exit(1)
            for i, bf in enumerate(batch_files, 1):
                if total_rw >= max_rw:
                    print(
                        f"  [D1 API] Quota safety ceiling reached (total_rw={total_rw} >= max={max_rw}); "
                        f"stopping cleanly before {bf.name}.",
                        flush=True,
                    )
                    break
                try:
                    budget.check_can_write(1)
                except D1BudgetExceededError as exc:
                    abort_on_budget(exc)
                rw = upload_sql_via_d1_api(bf.read_text(encoding="utf-8"), acct, db_id, tok)
                total_rw += rw
                cum_budget = budget.record("autonomous_sync", rw, bf.name)
                print(f"  [D1 API] Uploaded {i}/{len(batch_files)} ({bf.name}) rows_written={rw} (cum={total_rw}, utc_day={cum_budget})", flush=True)
        else:
            for i, bf in enumerate(batch_files, 1):
                if total_rw >= max_rw:
                    print(
                        f"  [Wrangler D1] Quota safety ceiling reached (total_rw={total_rw} >= max={max_rw}); "
                        f"stopping cleanly before {bf.name}.",
                        flush=True,
                    )
                    break
                try:
                    budget.check_can_write(1)
                except D1BudgetExceededError as exc:
                    abort_on_budget(exc)
                rw = upload_sql_via_wrangler(bf)
                total_rw += rw
                cum_budget = budget.record("autonomous_sync", rw, bf.name)
                print(f"  [Wrangler D1] Uploaded {i}/{len(batch_files)} ({bf.name}) rows_written={rw} (cum={total_rw}, utc_day={cum_budget})", flush=True)
        print(f"Remote Cloudflare D1 sync COMPLETE! total rows_written={total_rw}", flush=True)


if __name__ == "__main__":
    main()
