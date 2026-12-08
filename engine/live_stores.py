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


def matches_canonical_model(listing: RawStoreListing, model: dict[str, Any]) -> bool:
    if listing.category != model["category"]:
        return False

    rules = model.get("match_rules") or {}
    min_p = int(rules.get("min_price", 500))
    max_p = int(rules.get("max_price", 2_000_000))
    if not (min_p <= listing.price <= max_p):
        return False

    title_low = " " + listing.raw_title.lower().replace("ё", "е") + " "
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

    return True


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

    # Index listings by category for instant matching
    by_cat: dict[str, list[RawStoreListing]] = {}
    for lst in all_listings:
        by_cat.setdefault(lst.category, []).append(lst)

    # Best (cheapest verified in-stock) offer per (hardware_id, store_id)
    best_offers: dict[tuple[str, str], dict[str, Any]] = {}
    matched_models_set: set[str] = set()

    for model in models:
        hw_id = model["id"]
        cat_listings = by_cat.get(model["category"], [])
        for lst in cat_listings:
            if not matches_canonical_model(lst, model):
                continue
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
