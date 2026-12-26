"""All-Russia city directory (1,134 cities) & realistic multi-store delivery cost estimator.

Calculates transparent, distance- and weight-based shipping estimates (СДЭК / ПВЗ / ТК / Самовывоз)
from real Russian hardware store hubs (Moscow) to ANY city in Russia.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

MOSCOW_LAT = 55.7558
MOSCOW_LON = 37.6178

POPULAR_CITY_IDS: tuple[str, ...] = (
    "moscow",
    "spb",
    "ekb",
    "kamensk",
    "novosibirsk",
    "kazan",
    "nizhniy-novgorod",
    "chelyabinsk",
    "samara",
    "rostov-na-donu",
    "ufa",
    "krasnodar",
    "krasnoyarsk",
    "perm",
    "voronezh",
    "tyumen",
    "vladivostok",
    "kaliningrad",
    "sochi",
)

STORE_PICKUP_CITIES: dict[str, set[str]] = {
    "compday": {"moscow"},
    "regard": {"moscow"},
    "28bit": {"moscow"},
    "oldi": {"moscow"},
    "kns": {
        "moscow",
        "spb",
        "ekb",
        "novosibirsk",
        "kazan",
        "nizhniy-novgorod",
        "chelyabinsk",
        "samara",
        "rostov-na-donu",
        "ufa",
        "krasnodar",
        "perm",
        "voronezh",
        "krasnoyarsk",
        "tyumen",
    },
    "xcom": {"moscow", "spb"},
    "dns": set(POPULAR_CITY_IDS),
}


def has_local_free_pickup(store_id: str, city_id: str) -> bool:
    """Returns True if the given store supports free local pickup in city_id."""
    cities = STORE_PICKUP_CITIES.get((store_id or "").lower().strip())
    return bool(cities and (city_id or "").lower().strip() in cities)

AIR_FREIGHT_REGIONS: tuple[str, ...] = (
    "Камчатский край",
    "Сахалинская область",
    "Магаданская область",
    "Чукотский",
    "Якутия",
    "Ненецкий",
)

AIR_FREIGHT_CITIES: set[str] = {
    "Норильск",
    "Дудинка",
    "Игарка",
    "Певек",
    "Анадырь",
    "Билибино",
    "Мирный",
    "Нерюнгри",
    "Якутск",
    "Петропавловск-Камчатский",
    "Елизово",
    "Южно-Сахалинск",
    "Магадан",
    "Воркута",
    "Салехард",
    "Лабытнанги",
}

EXCLAVE_REGIONS: tuple[str, ...] = ("Калининградская область",)


def _norm(text: str) -> str:
    return (text or "").strip().lower().replace("ё", "е")


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in kilometers."""
    r = 6371.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def estimate_part_weight_kg(category: str, specs: dict[str, Any] | None = None) -> float:
    """Realistic packaged/volumetric weight in kg used by Russian courier/СДЭК tariffs."""
    s = specs or {}
    if category == "case":
        # Boxed PC case volumetric weight in Russian parcel carriers
        ff = s.get("supported_form_factors") or []
        return 10.5 if "ATX" in ff else 8.2
    if category == "psu":
        w = int(s.get("wattage", 650) or 650)
        return 2.7 if w >= 850 else 2.2
    if category == "gpu":
        length = int(s.get("length_mm", 250) or 250)
        return 2.2 if length >= 305 else 1.5
    if category == "mobo":
        return 1.5 if s.get("form_factor") == "ATX" else 1.2
    if category == "cooler":
        rad = int(s.get("radiator_mm", 0) or 0)
        if rad >= 360:
            return 2.6
        if rad > 0:
            return 2.1
        return 1.2 if int(s.get("tdp_rating", 150) or 150) >= 240 else 0.9
    if category == "cpu":
        return 0.25
    if category == "ram":
        return 0.20
    if category == "ssd":
        return 0.15
    return 0.50


def _tariff_for_city(city: dict[str, Any]) -> dict[str, Any]:
    """Determines logistics zone, distance, base fee, per-kg rate, and transit window."""
    cid = city.get("id", "")
    name = city.get("name", "")
    region = city.get("region", "")
    lat = float(city.get("lat", MOSCOW_LAT))
    lon = float(city.get("lon", MOSCOW_LON))

    straight_km = haversine_km(MOSCOW_LAT, MOSCOW_LON, lat, lon)
    road_km = int(round(straight_km * 1.22))

    if cid == "moscow" or (name == "Москва" and region == "Москва"):
        return {
            "zone": "moscow",
            "distance_km": 0,
            "pickup_free": True,
            "base": 0,
            "per_kg": 0,
            "courier_base": 450,
            "courier_per_kg": 20,
            "days_min": 0,
            "days_max": 1,
            "days_label": "Сегодня / 1 дн.",
            "method": "Самовывоз 0 ₽ (курьер по Москве от 450 ₽)",
        }

    if region == "Московская область" or road_km <= 115:
        return {
            "zone": "mo",
            "distance_km": max(15, road_km),
            "pickup_free": False,
            "base": 350,
            "per_kg": 32,
            "days_min": 1,
            "days_max": 2,
            "days_label": "1–2 дн.",
            "method": "Курьер / ПВЗ СДЭК",
        }

    if any(r in region for r in EXCLAVE_REGIONS):
        return {
            "zone": "kaliningrad",
            "distance_km": max(1250, road_km),
            "pickup_free": False,
            "base": 720,
            "per_kg": 85,
            "days_min": 4,
            "days_max": 7,
            "days_label": "4–7 дн.",
            "method": "СДЭК / Почта РФ (эксклав)",
        }

    if name in AIR_FREIGHT_CITIES or any(r in region for r in AIR_FREIGHT_REGIONS):
        return {
            "zone": "air_remote",
            "distance_km": max(3200, road_km),
            "pickup_free": False,
            "base": 1150,
            "per_kg": 185,
            "days_min": 5,
            "days_max": 10,
            "days_label": "5–10 дн.",
            "method": "СДЭК Авиа / EMS",
        }

    if road_km <= 750:
        return {
            "zone": "central",
            "distance_km": road_km,
            "pickup_free": False,
            "base": 420,
            "per_kg": 44,
            "days_min": 2,
            "days_max": 3,
            "days_label": "2–3 дн.",
            "method": "СДЭК / ПВЗ",
        }

    if road_km <= 1400:
        return {
            "zone": "volga_south",
            "distance_km": road_km,
            "pickup_free": False,
            "base": 490,
            "per_kg": 54,
            "days_min": 2,
            "days_max": 4,
            "days_label": "2–4 дн.",
            "method": "СДЭК / ПВЗ / ТК",
        }

    if road_km <= 2250:
        return {
            "zone": "ural",
            "distance_km": road_km,
            "pickup_free": False,
            "base": 560,
            "per_kg": 66,
            "days_min": 3,
            "days_max": 5,
            "days_label": "3–5 дн.",
            "method": "СДЭК / ПВЗ / ТК",
        }

    if road_km <= 3600:
        return {
            "zone": "west_siberia",
            "distance_km": road_km,
            "pickup_free": False,
            "base": 650,
            "per_kg": 80,
            "days_min": 4,
            "days_max": 6,
            "days_label": "4–6 дн.",
            "method": "СДЭК / ПВЗ / ТК",
        }

    if road_km <= 5300:
        return {
            "zone": "east_siberia",
            "distance_km": road_km,
            "pickup_free": False,
            "base": 760,
            "per_kg": 96,
            "days_min": 5,
            "days_max": 8,
            "days_label": "5–8 дн.",
            "method": "СДЭК / ТК",
        }

    return {
        "zone": "far_east",
        "distance_km": road_km,
        "pickup_free": False,
        "base": 890,
        "per_kg": 115,
        "days_min": 7,
        "days_max": 11,
        "days_label": "7–11 дн.",
        "method": "СДЭК / ТК (Дальний Восток)",
    }


def _round_rub_10(amount: float) -> int:
    if amount <= 0:
        return 0
    return int(round(amount / 10.0) * 10)


def compute_shipment_cost(weight_kg: float, tariff: dict[str, Any], has_case: bool = False) -> int:
    """Computes single-store parcel delivery cost in RUB."""
    if tariff["pickup_free"]:
        return 0
    raw = tariff["base"] + max(0.5, weight_kg) * tariff["per_kg"]
    if has_case:
        raw += 120  # Oversized packaging / обрешётка allowance for glass-panel case
    return _round_rub_10(raw)


def estimate_full_pc_reference_delivery(city: dict[str, Any]) -> dict[str, Any]:
    """Quick delivery estimate for a typical 1-store full PC build (~15 kg incl. case)."""
    tariff = _tariff_for_city(city)
    cost = compute_shipment_cost(15.2, tariff, has_case=True)
    courier_cost = (
        _round_rub_10(tariff.get("courier_base", 450) + 15.2 * tariff.get("courier_per_kg", 20))
        if tariff["pickup_free"]
        else cost
    )
    return {
        "city_id": city["id"],
        "city_name": city["name"],
        "region": city.get("region", ""),
        "distance_km": tariff["distance_km"],
        "zone": tariff["zone"],
        "estimated_cost_1_store": cost,
        "courier_cost_moscow": courier_cost if tariff["pickup_free"] else None,
        "pickup_free": tariff["pickup_free"],
        "days_label": tariff["days_label"],
        "method": tariff["method"],
    }


def calculate_build_delivery(
    store_items: list[dict[str, Any]],
    city: dict[str, Any],
) -> dict[str, Any]:
    """Calculates exact multi-store shipping breakdown for a build.

    Each item in `store_items` is `{ "store_id", "store_name", "category", "specs" }`.
    """
    tariff = _tariff_for_city(city)
    by_store: dict[str, dict[str, Any]] = {}
    total_weight = 0.0
    any_case = False

    for it in store_items:
        sid = str(it.get("store_id") or "store")
        sname = str(it.get("store_name") or sid)
        cat = str(it.get("category") or "")
        w = estimate_part_weight_kg(cat, it.get("specs"))
        is_case = cat == "case"
        total_weight += w
        if is_case:
            any_case = True
        grp = by_store.setdefault(
            sid,
            {
                "store_id": sid,
                "store_name": sname,
                "items_count": 0,
                "weight_kg": 0.0,
                "has_case": False,
            },
        )
        grp["items_count"] += 1
        grp["weight_kg"] += w
        if is_case:
            grp["has_case"] = True

    shipments: list[dict[str, Any]] = []
    total_cost = 0
    city_id = str(city.get("id") or "")
    for grp in by_store.values():
        w = round(grp["weight_kg"], 1)
        store_free = bool(tariff["pickup_free"]) or has_local_free_pickup(grp["store_id"], city_id)
        cost = 0 if store_free else compute_shipment_cost(w, tariff, has_case=grp["has_case"])
        courier_cost = (
            _round_rub_10(tariff.get("courier_base", 450) + w * tariff.get("courier_per_kg", 20))
            if store_free
            else cost
        )
        total_cost += cost
        shipments.append(
            {
                "store_id": grp["store_id"],
                "store_name": grp["store_name"],
                "items_count": grp["items_count"],
                "weight_kg": w,
                "cost": cost,
                "courier_cost": courier_cost,
                "days_label": "Сегодня / 1 дн." if (store_free and not tariff["pickup_free"]) else tariff["days_label"],
                "method": (
                    f"Самовывоз {grp['store_name']} (0 ₽)"
                    if (store_free and not tariff["pickup_free"])
                    else tariff["method"]
                ),
                "pickup_free": store_free,
            }
        )

    shipments.sort(key=lambda x: (-x["items_count"], x["store_name"]))
    single_store_ref = compute_shipment_cost(round(total_weight, 1), tariff, has_case=any_case)
    extra_split_cost = max(0, total_cost - single_store_ref)
    all_free = all(s["pickup_free"] for s in shipments) if shipments else bool(tariff["pickup_free"])

    return {
        "city": {
            "id": city["id"],
            "name": city["name"],
            "region": city.get("region", ""),
            "district": city.get("district", ""),
            "distance_km": tariff["distance_km"],
        },
        "total_cost": total_cost,
        "total_weight_kg": round(total_weight, 1),
        "days_label": tariff["days_label"],
        "method": tariff["method"],
        "pickup_free": all_free,
        "store_shipments_count": len(shipments),
        "single_store_reference_cost": single_store_ref,
        "extra_multi_store_shipping": extra_split_cost,
        "by_store": shipments,
        "note": (
            "В Москве доступен бесплатный самовывоз со складов магазинов (или курьер от 450 ₽)."
            if tariff["pickup_free"]
            else f"Расчёт доставки в г. {city['name']} (~{tariff['distance_km']} км от складов в Москве, вес {round(total_weight, 1)} кг, {tariff['method']}). Точный тариф подтверждается при оформлении заказа."
        ),
    }


class RussiaCityDirectory:
    """In-memory indexed directory of all 1,134 Russian cities with instant search."""

    def __init__(self, json_path: str | Path):
        self.path = Path(json_path)
        self._cities: list[dict[str, Any]] = []
        self._by_id: dict[str, dict[str, Any]] = {}
        self._by_name_norm: dict[str, dict[str, Any]] = {}
        self._load()

    def _load(self) -> None:
        if self.path.is_file():
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        else:
            raw = [
                {"id": "moscow", "name": "Москва", "region": "Москва", "district": "Центральный", "population": 13010112, "lat": 55.7558, "lon": 37.6178},
                {"id": "spb", "name": "Санкт-Петербург", "region": "Санкт-Петербург", "district": "Северо-Западный", "population": 5601911, "lat": 59.95, "lon": 30.3167},
                {"id": "ekb", "name": "Екатеринбург", "region": "Свердловская область", "district": "Уральский", "population": 1544376, "lat": 56.8389, "lon": 60.6057},
                {"id": "kamensk", "name": "Каменск-Уральский", "region": "Свердловская область", "district": "Уральский", "population": 164192, "lat": 56.4, "lon": 61.9333},
            ]
        for c in raw:
            c_norm_name = _norm(c["name"])
            c_norm_reg = _norm(c.get("region", ""))
            entry = dict(c)
            entry["_n"] = c_norm_name
            entry["_r"] = c_norm_reg
            self._cities.append(entry)
            self._by_id[c["id"].lower()] = entry
            if c_norm_name not in self._by_name_norm:
                self._by_name_norm[c_norm_name] = entry

    @property
    def total_count(self) -> int:
        return len(self._cities)

    @staticmethod
    def _public(c: dict[str, Any]) -> dict[str, Any]:
        ref = estimate_full_pc_reference_delivery(c)
        return {
            "id": c["id"],
            "name": c["name"],
            "region": c.get("region", ""),
            "district": c.get("district", ""),
            "population": c.get("population", 0),
            "lat": c.get("lat", MOSCOW_LAT),
            "lon": c.get("lon", MOSCOW_LON),
            "distance_km": ref["distance_km"],
            "delivery": f"{ref['method']}, {ref['days_label']}",
            "delivery_estimate": ref,
        }

    def resolve(self, query: str) -> dict[str, Any]:
        q = _norm(query)
        if not q:
            return self._public(self._by_id.get("kamensk") or self._cities[0])
        if q in self._by_id:
            return self._public(self._by_id[q])
        if q in self._by_name_norm:
            return self._public(self._by_name_norm[q])
        # Prefix match fallback
        for c in self._cities:
            if c["_n"].startswith(q):
                return self._public(c)
        # Substring fallback
        for c in self._cities:
            if q in c["_n"]:
                return self._public(c)
        return self._public(self._by_id.get("kamensk") or self._cities[0])

    def list_popular(self) -> list[dict[str, Any]]:
        out = []
        for cid in POPULAR_CITY_IDS:
            c = self._by_id.get(cid)
            if c:
                out.append(self._public(c))
        return out

    def search(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        q = _norm(query)
        if not q:
            return self.list_popular()[:limit]

        exact: list[dict[str, Any]] = []
        prefix: list[dict[str, Any]] = []
        substr: list[dict[str, Any]] = []
        by_region: list[dict[str, Any]] = []

        for c in self._cities:
            cn = c["_n"]
            cr = c["_r"]
            if cn == q:
                exact.append(c)
            elif cn.startswith(q) or c["id"].startswith(q):
                prefix.append(c)
            elif q in cn:
                substr.append(c)
            elif q in cr:
                by_region.append(c)

        merged = exact + prefix + substr + by_region
        return [self._public(c) for c in merged[:limit]]
