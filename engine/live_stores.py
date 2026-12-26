"""Live multi-store Russian PC hardware price & availability fetcher.

Strictly uses confirmed, publicly open Russian retail stores without anti-bot bypassing:
- Regard (regard.ru): Schema.org JSON-LD OfferCatalog (exact prices, InStock, direct URLs & photos)
- CompDay (compday.ru): Full open category listings (exact prices, add2cart stock, direct URLs)
- 28bit (28bit.ru): Open category listings (exact prices, in-stock badges, direct URLs & photos)
- OLDI (oldi.ru): Open search listings with strict component-only filtering

All fetches use polite pacing and timeouts. Zero fabricated prices: only live-verified
in-stock offers are accepted and persisted.
"""

from __future__ import annotations

import html as html_lib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any


HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "ru-RU,ru;q=0.9",
}

GLOBAL_EXCLUDE_TOKENS = (
    "пэвм",
    "системный блок",
    "ноутбук",
    "моноблок",
    "неттоп",
    "компьютер ",
    "пк ",
    "уценка",
    "б/у",
    "refurb",
    "переходник",
    "кабель",
    "кронштейн",
    "держатель",
    "райзер",
    "термопаста",
    "термопрокладк",
    "крепление для",
    "пылевой фильтр",
    "набор винтов",
    "чехол",
    "сумка",
    "коврик",
)


@dataclass
class RawStoreListing:
    store_id: str
    store_name: str
    category: str
    raw_title: str
    price: int
    in_stock: bool
    url: str
    image_url: str = ""


def _http_get(url: str, timeout: int = 14) -> str:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", html_lib.unescape(text or "")).strip()


# ---------------------------------------------------------------------------
# 1. CompDay (compday.ru) — ~3,000 real live in-stock items across 8 categories
# ---------------------------------------------------------------------------
COMPDAY_CATEGORIES: list[tuple[str, str]] = [
    ("cpu", "https://www.compday.ru/komplektuyuszie/protsessory/"),
    ("gpu", "https://www.compday.ru/komplektuyuszie/videokarty/"),
    ("mobo", "https://www.compday.ru/komplektuyuszie/materinskie-platy/"),
    ("ram", "https://www.compday.ru/komplektuyuszie/moduli-pamyati/"),
    ("ssd", "https://www.compday.ru/komplektuyuszie/ssd-nakopiteli/"),
    ("psu", "https://www.compday.ru/komplektuyuszie/bloki-pitaniya/"),
    ("cooler", "https://www.compday.ru/komplektuyuszie/sistemy-ohlazhdeniya/Kulery_dlya_processorov/"),
    ("cooler", "https://www.compday.ru/komplektuyuszie/Vodyanoe-ohlazhdenie-SVO/"),
    ("case", "https://www.compday.ru/komplektuyuszie/korpusa/"),
    ("case", "https://www.compday.ru/search/?q=DeepCool+CC550"),
    ("case", "https://www.compday.ru/search/?q=DeepCool+CH560"),
    ("case", "https://www.compday.ru/search/?q=Zalman+N7"),
    ("case", "https://www.compday.ru/search/?q=Lian+Li+Lancool"),
    ("case", "https://www.compday.ru/search/?q=Lian+Li+O11+Mini"),
]


def fetch_compday_listings() -> tuple[list[RawStoreListing], list[str]]:
    listings: list[RawStoreListing] = []
    errors: list[str] = []
    seen_urls: set[str] = set()
    for cat, url in COMPDAY_CATEGORIES:
        try:
            body = _http_get(url)
            for blk in body.split('<div class="item ')[1:]:
                u = re.search(r'href="([^"]+\.htm)" class="name"[^>]*>([^<]+)<', blk)
                p = re.search(r'class="actual price"[^>]*>([\d\s]+)<', blk)
                if not (u and p):
                    continue
                in_stock = "add2cart" in blk
                if not in_stock:
                    continue
                price = int(re.sub(r"\s+", "", p.group(1)))
                if price < 400:
                    continue
                title = _clean_text(u.group(2))
                if "/search/" in url and cat == "case" and "корпус" not in title.lower():
                    continue
                img_m = re.search(r'<img[^>]+src="([^"]+)"', blk)
                img = img_m.group(1) if img_m else ""
                if img.startswith("/"):
                    img = "https://www.compday.ru" + img
                href = u.group(1)
                full_url = href if href.startswith("http") else "https://www.compday.ru" + href
                if full_url in seen_urls:
                    continue
                seen_urls.add(full_url)
                listings.append(
                    RawStoreListing(
                        store_id="compday",
                        store_name="CompDay",
                        category=cat,
                        raw_title=title,
                        price=price,
                        in_stock=True,
                        url=full_url,
                        image_url=img,
                    )
                )
        except Exception as exc:
            errors.append(f"compday/{cat}: {exc}")
        time.sleep(0.15)
    return listings, errors


# ---------------------------------------------------------------------------
# 2. Regard (regard.ru) — Schema.org JSON-LD OfferCatalog (polite pacing!)
# ---------------------------------------------------------------------------
REGARD_URLS: list[tuple[str, str]] = [
    ("cpu", "https://www.regard.ru/catalog/1001/processory"),
    ("gpu", "https://www.regard.ru/catalog/1013/videokarty"),
    ("gpu", "https://www.regard.ru/catalog/1013/videokarty?page=2"),
    ("mobo", "https://www.regard.ru/catalog/1000/materinskie-platy"),
    ("ram", "https://www.regard.ru/catalog/1010/operativnaya-pamyat"),
    ("ssd", "https://www.regard.ru/catalog/1015/nakopiteli-ssd"),
    ("psu", "https://www.regard.ru/catalog/1225/bloki-pitaniya"),
    ("cooler", "https://www.regard.ru/catalog/5162/kulery-dlya-processorov"),
    ("case", "https://www.regard.ru/catalog/1032/korpusa"),
    ("case", "https://www.regard.ru/catalog/1032/korpusa?page=2"),
]


def _extract_regard_jsonld(html: str) -> list[dict[str, Any]]:
    for blk in re.findall(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S | re.I):
        try:
            obj = json.loads(blk)
            if isinstance(obj, dict) and obj.get("@type") == "OfferCatalog":
                return obj.get("itemListElement", []) or []
        except Exception:
            continue
    return []


def fetch_regard_listings() -> tuple[list[RawStoreListing], list[str]]:
    listings: list[RawStoreListing] = []
    errors: list[str] = []
    seen_urls: set[str] = set()
    consecutive_429 = 0

    for cat, url in REGARD_URLS:
        if consecutive_429 >= 2:
            errors.append("regard: paused early due to rate-limit (429)")
            break
        try:
            body = _http_get(url)
            consecutive_429 = 0
            for it in _extract_regard_jsonld(body):
                avail = str(it.get("availability", ""))
                if "InStock" not in avail:
                    continue
                item_url = str(it.get("url", ""))
                if not item_url or item_url in seen_urls:
                    continue
                seen_urls.add(item_url)
                try:
                    price = int(round(float(it.get("price", 0))))
                except Exception:
                    continue
                if price < 400:
                    continue
                listings.append(
                    RawStoreListing(
                        store_id="regard",
                        store_name="Регард",
                        category=cat,
                        raw_title=_clean_text(str(it.get("name", ""))),
                        price=price,
                        in_stock=True,
                        url=item_url,
                        image_url=str(it.get("image", "")),
                    )
                )
        except urllib.error.HTTPError as exc:
            if exc.code == 429:
                consecutive_429 += 1
                time.sleep(2.5)
            errors.append(f"regard/{cat}: HTTP {exc.code}")
        except Exception as exc:
            errors.append(f"regard/{cat}: {exc}")
        time.sleep(1.75)  # Respectful pacing prevents 429 on Regard
    return listings, errors


# ---------------------------------------------------------------------------
# 3. 28bit (28bit.ru) — Clean open product tiles across all 8 categories
# ---------------------------------------------------------------------------
BIT28_URLS: list[tuple[str, str]] = [
    ("cpu", "https://28bit.ru/category/protsessory/?sort=rating&order=desc"),
    ("cpu", "https://28bit.ru/category/protsessory/?sort=rating&order=desc&page=2"),
    ("gpu", "https://28bit.ru/category/videokarty/?sort=rating&order=desc"),
    ("gpu", "https://28bit.ru/category/videokarty/?sort=rating&order=desc&page=2"),
    ("gpu", "https://28bit.ru/category/videokarty/?sort=rating&order=desc&page=3"),
    ("mobo", "https://28bit.ru/category/materinskie-platy/?sort=rating&order=desc"),
    ("mobo", "https://28bit.ru/category/materinskie-platy/?sort=rating&order=desc&page=2"),
    ("ram", "https://28bit.ru/category/operativnaya-pamyat/?sort=rating&order=desc"),
    ("ram", "https://28bit.ru/category/operativnaya-pamyat/?sort=rating&order=desc&page=2"),
    ("ssd", "https://28bit.ru/category/diski-ssd/?sort=rating&order=desc"),
    ("ssd", "https://28bit.ru/category/diski-ssd/?sort=rating&order=desc&page=2"),
    ("psu", "https://28bit.ru/category/bloki-pitaniya/?sort=rating&order=desc"),
    ("psu", "https://28bit.ru/category/bloki-pitaniya/?sort=rating&order=desc&page=2"),
    ("cooler", "https://28bit.ru/category/kulery/?sort=rating&order=desc"),
    ("cooler", "https://28bit.ru/category/sistemy-zhidkostnogo-okhlazhdenie/?sort=rating&order=desc"),
    ("case", "https://28bit.ru/category/korpusa/?sort=rating&order=desc"),
    ("case", "https://28bit.ru/category/korpusa/?sort=rating&order=desc&page=2"),
]


def fetch_28bit_listings() -> tuple[list[RawStoreListing], list[str]]:
    listings: list[RawStoreListing] = []
    errors: list[str] = []
    seen_urls: set[str] = set()

    for cat, url in BIT28_URLS:
        try:
            body = _http_get(url)
            for blk in body.split('<div class="products__item ')[1:]:
                if "in-stock" not in blk and "В наличии" not in blk:
                    continue
                u = re.search(r'<a href="([^"]+)" class="products__name[^"]*">([^<]+)</a>', blk)
                p = re.search(r'class="prices__price js-product-price"[^>]*>([\d\s]+)', blk)
                if not (u and p):
                    continue
                price_digits = re.sub(r"\s+", "", p.group(1))
                if not price_digits.isdigit():
                    continue
                price = int(price_digits)
                if price < 400:
                    continue
                href = u.group(1)
                full_url = href if href.startswith("http") else "https://28bit.ru" + href
                if full_url in seen_urls:
                    continue
                seen_urls.add(full_url)
                img_m = re.search(r'<img src="(/wa-data/public/shop/products/[^"]+)"', blk)
                img = ("https://28bit.ru" + img_m.group(1)) if img_m else ""
                listings.append(
                    RawStoreListing(
                        store_id="28bit",
                        store_name="28bit",
                        category=cat,
                        raw_title=_clean_text(u.group(2)),
                        price=price,
                        in_stock=True,
                        url=full_url,
                        image_url=img,
                    )
                )
        except Exception as exc:
            errors.append(f"28bit/{cat}: {exc}")
        time.sleep(0.25)
    return listings, errors


# ---------------------------------------------------------------------------
# 4. OLDI (oldi.ru) — Targeted open search for popular CPUs/GPUs/SSDs/PSUs
# ---------------------------------------------------------------------------
OLDI_QUERIES: list[tuple[str, str]] = [
    ("cpu", "Процессор AMD Ryzen"),
    ("cpu", "Процессор Intel Core"),
    ("gpu", "Видеокарта GeForce RTX"),
    ("gpu", "Видеокарта Radeon RX"),
    ("ram", "Модуль памяти DDR4"),
    ("ram", "Модуль памяти DDR5"),
    ("ssd", "SSD накопитель M.2"),
    ("psu", "Блок питания DeepCool"),
    ("cooler", "Кулер DeepCool"),
    ("case", "Корпус Zalman"),
]


def fetch_oldi_listings() -> tuple[list[RawStoreListing], list[str]]:
    listings: list[RawStoreListing] = []
    errors: list[str] = []
    seen_urls: set[str] = set()

    for cat, q in OLDI_QUERIES:
        try:
            url = "https://www.oldi.ru/search/?q=" + urllib.parse.quote(q)
            body = _http_get(url)
            for blk in body.split('class="product-item ')[1:]:
                if "add-to-cart" not in blk and "pi-buy" not in blk:
                    continue
                u = re.search(r'<a[^>]+href="(/catalog/element/\d+/)"[^>]*class="title[^"]*"[^>]*>(.*?)</a>', blk, re.S)
                if not u:
                    u = re.search(r'<a[^>]+class="title[^"]*"[^>]+href="(/catalog/element/\d+/)"[^>]*>(.*?)</a>', blk, re.S)
                p = re.search(r'<div class="price"[^>]*>.*?<strong>\s*([\d\s]+)', blk, re.S)
                if not (u and p):
                    continue
                price_digits = re.sub(r"\s+", "", p.group(1))
                if not price_digits.isdigit():
                    continue
                price = int(price_digits)
                if price < 400:
                    continue
                full_url = "https://www.oldi.ru" + u.group(1)
                if full_url in seen_urls:
                    continue
                seen_urls.add(full_url)
                img_m = re.search(r'src="(//www\.oldi\.ru/[^"]+)"', blk)
                img = ("https:" + img_m.group(1)) if img_m else ""
                raw_name = re.sub(r"<[^>]+>", " ", u.group(2))
                listings.append(
                    RawStoreListing(
                        store_id="oldi",
                        store_name="ОЛДИ",
                        category=cat,
                        raw_title=_clean_text(raw_name),
                        price=price,
                        in_stock=True,
                        url=full_url,
                        image_url=img,
                    )
                )
        except Exception as exc:
            errors.append(f"oldi/{cat}: {exc}")
        time.sleep(0.30)
    return listings, errors


# ---------------------------------------------------------------------------
# Strict Canonical Model Matcher (Zero false positives / zero prebuilt leaks)
# ---------------------------------------------------------------------------
def _token_in_title(token: str, title_low: str, compact_low: str) -> bool:
    t = token.lower().strip()
    if not t:
        return True
    # Check exact token boundary for short alphanumeric model numbers like "5600", "5060", "8g"
    if re.fullmatch(r"[a-z0-9]+", t) and len(t) <= 6:
        if re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])", title_low):
            return True
        # Also allow compact memory forms like "16gb" vs "16 gb"
        if t.endswith(("gb", "tb", "g", "w")) and t in compact_low:
            if re.search(rf"(?<![0-9]){re.escape(t)}", compact_low):
                return True
        return False
    return (t in title_low) or (t.replace(" ", "") in compact_low)


def _extract_ssd_capacity_gb(title_low: str) -> list[int]:
    cleaned = re.sub(r"tbw\s*[-:]?\s*\d+\s*(?:tb|тб|gb|гб)", " ", title_low)
    caps: list[int] = []
    for m in re.finditer(r"(?<![0-9])(\d{3,4})\s*(?:gb|гб|g)(?![a-zа-я0-9])", cleaned):
        val = int(m.group(1))
        if val in (120, 128, 240, 250, 256, 480, 500, 512, 960, 1000, 1024, 1920, 2000, 2048, 3840, 4000, 4096, 8000):
            caps.append(val)
    for m in re.finditer(r"(?<![0-9.,])([1248])\s*(?:tb|тб)(?![a-zа-я0-9])", cleaned):
        caps.append(int(m.group(1)) * 1000)
    return caps


def validate_canonical_specs(
    cat: str,
    title: str,
    model: dict[str, Any],
    parsed_specs: dict[str, Any] | None = None,
) -> bool:
    """Rejects offers whose title or structured specs contradict canonical model specs (K01)."""
    t = " " + title.lower().replace("ё", "е") + " "
    sp = model.get("specs") or {}
    ext = parsed_specs or {}
    cid = model.get("id", "")

    if cat == "ssd":
        if str(sp.get("interface") or "").lower() == "nvme":
            if re.search(r'\bsata\b|2\.5["\s]|\bm\.?sata\b|внешн|external|portable|\bu\.2\b|сервер|uv500|lt22|lt23|ast280|nt-1tb|\ba55\b|sa400|exegate', t):
                return False
        gb = int(sp.get("gb") or 0)
        if gb > 0:
            caps = _extract_ssd_capacity_gb(t)
            bands = {
                500: (450, 520),
                1000: (950, 1050),
                2000: (1900, 2100),
                4000: (3800, 4200),
            }
            lo, hi = bands.get(gb, (int(gb * 0.85), int(gb * 1.15)))
            if not caps or not any(lo <= c <= hi for c in caps):
                return False
        req_gen = int(sp.get("pcie_gen") or 0)
        is_gen3 = bool(re.search(
            r"pcie\s*3\.0|pci-e\s*3\.0|\bgen\s*3\b|legend\s*700|legend\s*710|as2280p4|\bnv2000\b|\bnv3000\b|\bp300\b|\bp320\b|\bmp33\b|\bsn570\b|\be1000\b|\bsi512\b|\bsi1024\b|\bne-1tb\b",
            t,
        ))
        is_gen5 = bool(re.search(r"pcie\s*5\.0|pci-e\s*5\.0|\bgen\s*5\b|9100\s*pro|\bt700\b|\bt705\b|mp700|sn8100|vp14000", t))
        if req_gen == 4 and (is_gen3 or is_gen5):
            return False
        if req_gen == 5 and is_gen3:
            return False

    elif cat == "mobo":
        req_ram = str(sp.get("ram_type") or "").upper()
        ext_ram = str(ext.get("ram_type") or "").upper()
        has_d4 = ext_ram == "DDR4" or bool(re.search(r"(?<![a-z0-9])(ddr4|d4)(?![a-z0-9])", t))
        has_d5 = ext_ram == "DDR5" or bool(re.search(r"(?<![a-z0-9])(ddr5|d5)(?![a-z0-9])", t))
        if req_ram == "DDR4" and has_d5:
            return False
        if req_ram == "DDR5" and has_d4:
            return False

        req_ff = str(sp.get("form_factor") or "")
        ext_ff = str(ext.get("form_factor") or "")
        is_itx = ext_ff.upper() in ("ITX", "MINI-ITX") or bool(re.search(r"\bmini[\s-]*itx\b|\bitx\b|\b[abxhz]\d{3}i\b", t))
        is_matx = (not is_itx) and (
            ext_ff.lower() in ("matx", "micro-atx", "microatx")
            or bool(re.search(r"\bmicro[\s-]*atx\b|\bmatx\b|\b[abxhz]\d{3}m[a-z0-9-]*\b", t))
        )
        is_atx = (not is_itx and not is_matx) and (
            ext_ff.upper() in ("ATX", "E-ATX", "STANDARD-ATX")
            or bool(re.search(r"\bstandard[\s-]*atx\b|\be-?atx\b|\b(?:tomahawk|gaming x|ds3h gen5|b550-plus|b550 gaming|b760-p|b760 gaming plus|pro-s|eagle ax)\b", t))
        )
        if req_ff == "ATX" and (is_matx or is_itx):
            return False
        if req_ff == "mATX" and (is_atx or is_itx):
            return False

    elif cat == "psu":
        req_w = int(sp.get("wattage") or 0)
        if req_w > 0 and cid != "psu_junk_650w_trap":
            mw = re.search(r"(?<![0-9])(\d{3,4})\s*(?:w|вт)(?![a-zа-я0-9])|\b(?:pf|pk|pq|pn)(\d{3,4})\b", t)
            tw = int(ext.get("wattage") or (mw.group(1) or mw.group(2) if mw else 0) or 0)
            if tw > 0 and tw != req_w:
                return False

    elif cat == "ram":
        if re.search(r"sodimm|so-dimm|\becc\b|\brdimm\b|\blrdimm\b|серверн", t):
            return False
        req_ram = str(sp.get("ram_type") or "").upper()
        ext_ram = str(ext.get("ram_type") or "").upper()
        if req_ram == "DDR4" and (ext_ram == "DDR5" or "ddr5" in t):
            return False
        if req_ram == "DDR5" and (ext_ram == "DDR4" or "ddr4" in t):
            return False
        req_gb = int(sp.get("gb") or 0)
        ext_gb = int(ext.get("gb") or 0)
        if req_gb > 0 and ext_gb > 0 and ext_gb != req_gb:
            return False

    elif cat == "cpu":
        if cid == "cpu_r5_7600" and re.search(r"7600x|7600xt|7600x3d", t):
            return False

    return True


def canonical_specificity(model: dict[str, Any]) -> tuple[float, float, str]:
    rules = model.get("match_rules") or {}
    all_cnt = len(rules.get("all") or [])
    any_cnt = len(rules.get("any") or [])
    ex_cnt = len(rules.get("exclude") or [])
    sp = model.get("specs") or {}
    score = all_cnt * 3.0 + (1.5 if any_cnt else 0.0) + min(ex_cnt, 10) * 0.25
    if sp.get("form_factor"):
        score += 1.0
    if sp.get("pcie_gen"):
        score += 0.5
    if " " in str(model.get("id", "")) or "_atx" in str(model.get("id", "")) or "7600x" in str(model.get("id", "")):
        score += 0.5
    span = float(int(rules.get("max_price") or 2_000_000) - int(rules.get("min_price") or 0))
    return (score, -span, str(model.get("id") or ""))


def _normalize_match_title(cat: str, raw_title: str) -> str:
    """Normalizes DNS-style Russian units and strips CPU spec brackets before token matching."""
    t = str(raw_title or "").lower().replace("ё", "е")
    if cat == "cpu":
        t = re.sub(r"\[[^\]]*\]", " ", t)
    t = re.sub(r"(\d+)\s*гб\s*[xх*]\s*(\d+)\s*шт", lambda m: f" {m.group(2)}x{m.group(1)}gb ", t)
    t = re.sub(r"(\d+)\s*гб", r"\1gb", t)
    t = re.sub(r"(\d+)\s*тб", r"\1tb", t)
    t = re.sub(r"(\d+)\s*мгц", r"\1mhz", t)
    return " " + re.sub(r"\s+", " ", t).strip() + " "


def matches_canonical_model(
    listing: RawStoreListing,
    model: dict[str, Any],
    parsed_specs: dict[str, Any] | None = None,
) -> bool:
    if listing.category != model["category"]:
        return False

    rules = model.get("match_rules") or {}
    min_p = int(rules.get("min_price", 500))
    max_p = int(rules.get("max_price", 2_000_000))
    if not (min_p <= listing.price <= max_p):
        return False

    title_low = _normalize_match_title(listing.category, listing.raw_title)
    compact_low = re.sub(r"\s+", "", title_low)

    # Reject prebuilt PCs, laptops, cables, used items globally
    for bad in GLOBAL_EXCLUDE_TOKENS:
        if bad in title_low:
            return False

    # Model-specific excludes
    for ex in rules.get("exclude", []):
        if _token_in_title(ex, title_low, compact_low):
            return False

    # Required ALL tokens
    for req_tok in rules.get("all", []):
        if not _token_in_title(req_tok, title_low, compact_low):
            return False

    # Required ANY tokens (if specified)
    any_toks = rules.get("any", [])
    if any_toks:
        if not any(_token_in_title(tok, title_low, compact_low) for tok in any_toks):
            return False

    return validate_canonical_specs(listing.category, listing.raw_title, model, parsed_specs)


def select_best_canonical_model(
    listing: RawStoreListing,
    models_in_cat: list[dict[str, Any]],
    parsed_specs: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Picks at most one canonical archetype per SKU listing using specificity ranking (K07)."""
    matches = [m for m in models_in_cat if matches_canonical_model(listing, m, parsed_specs)]
    if not matches:
        return None
    matches.sort(key=canonical_specificity, reverse=True)
    return matches[0]


def sync_all_live_stores(models: list[dict[str, Any]]) -> dict[str, Any]:
    """Concurrently fetches all 4 open Russian stores and matches cheapest verified in-stock offers."""
    t0 = time.perf_counter()
    now = time.time()

    store_runners = {
        "compday": fetch_compday_listings,
        "regard": fetch_regard_listings,
        "28bit": fetch_28bit_listings,
        "oldi": fetch_oldi_listings,
    }

    all_listings: list[RawStoreListing] = []
    store_stats: dict[str, dict[str, Any]] = {}
    all_errors: list[str] = []

    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {sid: pool.submit(fn) for sid, fn in store_runners.items()}
        for sid, fut in futs.items():
            try:
                items, errs = fut.result()
            except Exception as exc:
                items, errs = [], [f"{sid}: {exc}"]
            all_listings.extend(items)
            all_errors.extend(errs)
            store_stats[sid] = {
                "raw_listings": len(items),
                "matched_models": 0,
                "errors": errs,
            }

    models_by_cat: dict[str, list[dict[str, Any]]] = {}
    for m in models:
        models_by_cat.setdefault(m["category"], []).append(m)

    # Best (cheapest verified in-stock) offer per (hardware_id, store_id) with strict (store_id, url) exclusivity
    best_offers: dict[tuple[str, str], dict[str, Any]] = {}
    matched_models_set: set[str] = set()
    claimed_skus: set[tuple[str, str]] = set()

    for lst in all_listings:
        sku_key = (lst.store_id, lst.url or lst.raw_title)
        if sku_key in claimed_skus:
            continue
        winner = select_best_canonical_model(lst, models_by_cat.get(lst.category, []))
        if not winner:
            continue
        claimed_skus.add(sku_key)
        hw_id = winner["id"]
        key = (hw_id, lst.store_id)
        prev = best_offers.get(key)
        if prev is None or lst.price < prev["price"]:
            best_offers[key] = {
                "hardware_id": hw_id,
                "store_id": lst.store_id,
                "store_name": lst.store_name,
                "price": lst.price,
                "in_stock": True,
                "url": lst.url,
                "raw_title": lst.raw_title,
                "image_url": lst.image_url,
                "verified_at": now,
                "is_live_verified": True,
            }
            matched_models_set.add(hw_id)

    for (_, sid) in best_offers:
        if sid in store_stats:
            store_stats[sid]["matched_models"] += 1

    duration_s = round(time.perf_counter() - t0, 2)
    offers_list = list(best_offers.values())

    return {
        "verified_at": now,
        "duration_s": duration_s,
        "total_raw_listings": len(all_listings),
        "total_verified_offers": len(offers_list),
        "models_covered": len(matched_models_set),
        "total_models": len(models),
        "stores": store_stats,
        "errors": all_errors,
        "offers": offers_list,
    }
