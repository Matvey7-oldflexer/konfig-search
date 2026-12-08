import citiesData from '../../data/russia_cities.json';
import type { BuildDelivery, CityPublic, CityRaw, ComponentItem, DeliveryEstimate, ShipmentBreakdown } from './types';

const MOSCOW_LAT = 55.7558;
const MOSCOW_LON = 37.6178;

const POPULAR_CITY_IDS = [
  'moscow', 'spb', 'ekb', 'kamensk', 'novosibirsk', 'kazan',
  'nizhniy-novgorod', 'chelyabinsk', 'samara', 'rostov-na-donu',
  'ufa', 'krasnodar', 'krasnoyarsk', 'perm', 'voronezh',
  'tyumen', 'vladivostok', 'kaliningrad', 'sochi',
];

// Real cities where each Russian store has its own free self-pickup point (0 RUB!)
export const STORE_PICKUP_CITIES: Record<string, Set<string>> = {
  compday: new Set(['moscow']),
  regard: new Set(['moscow']),
  '28bit': new Set(['moscow']),
  oldi: new Set(['moscow']),
  kns: new Set([
    'moscow', 'spb', 'ekb', 'kazan', 'novosibirsk', 'nizhniy-novgorod',
    'samara', 'rostov-na-donu', 'krasnodar', 'chelyabinsk', 'voronezh',
  ]),
  xcom: new Set(['moscow', 'spb']),
};

const STORE_NAMES_RU: Record<string, string> = {
  compday: 'CompDay',
  regard: 'Регард',
  '28bit': '28bit',
  oldi: 'ОЛДИ',
  kns: 'KNS',
  xcom: 'XCOM-SHOP',
};

const CF_CITY_MAP: Record<string, string> = {
  moscow: 'moscow',
  moskva: 'moscow',
  'saint petersburg': 'spb',
  'st petersburg': 'spb',
  'sankt-peterburg': 'spb',
  yekaterinburg: 'ekb',
  ekaterinburg: 'ekb',
  'kamensk-uralsky': 'kamensk',
  'kamensk-uralskiy': 'kamensk',
  novosibirsk: 'novosibirsk',
  kazan: 'kazan',
  'nizhny novgorod': 'nizhniy-novgorod',
  chelyabinsk: 'chelyabinsk',
  samara: 'samara',
  'rostov-on-don': 'rostov-na-donu',
  ufa: 'ufa',
  krasnodar: 'krasnodar',
  krasnoyarsk: 'krasnoyarsk',
  perm: 'perm',
  voronezh: 'voronezh',
  tyumen: 'tyumen',
  vladivostok: 'vladivostok',
  kaliningrad: 'kaliningrad',
  sochi: 'sochi',
  omsk: 'omsk',
  volgograd: 'volgograd',
  saratov: 'saratov',
  irkutsk: 'irkutsk',
  khabarovsk: 'khabarovsk',
  izhevsk: 'izhevsk',
  barnaul: 'barnaul',
  yaroslavl: 'yaroslavl',
  tomsk: 'tomsk',
  orenburg: 'orenburg',
  kemerovo: 'kemerovo',
  ryazan: 'ryazan',
  tula: 'tula',
  lipetsk: 'lipetsk',
  kirov: 'kirov',
  surgut: 'surgut',
};

const AIR_FREIGHT_REGIONS = [
  'Камчатский край', 'Сахалинская область', 'Магаданская область',
  'Чукотский', 'Якутия', 'Ненецкий',
];

const AIR_FREIGHT_CITIES = new Set([
  'Норильск', 'Дудинка', 'Игарка', 'Певек', 'Анадырь', 'Билибино',
  'Мирный', 'Нерюнгри', 'Якутск', 'Петропавловск-Камчатский', 'Елизово',
  'Южно-Сахалинск', 'Магадан', 'Воркута', 'Салехард', 'Лабытнанги',
]);

const EXCLAVE_REGIONS = ['Калининградская область'];

function norm(text: string): string {
  return (text || '').trim().toLowerCase().replaceAll('ё', 'е');
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = 6371.0;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dp = toRad(lat2 - lat1);
  const dl = toRad(lon2 - lon1);
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function estimatePartWeightKg(category: string, specs?: Record<string, unknown> | null): number {
  const s = specs || {};
  if (category === 'case') {
    const ff = Array.isArray(s.supported_form_factors) ? s.supported_form_factors : [];
    return ff.includes('ATX') ? 10.5 : 8.2;
  }
  if (category === 'tv') {
    const diag = Number(s.diagonal_in || 50);
    return diag >= 65 ? 24 : diag >= 50 ? 15 : 9;
  }
  if (category === 'monitor') {
    const diag = Number(s.diagonal_in || 27);
    return diag >= 32 ? 9.5 : diag >= 27 ? 6.8 : 4.8;
  }
  if (category === 'psu') return Number(s.wattage || 650) >= 850 ? 2.7 : 2.2;
  if (category === 'gpu') return Number(s.length_mm || 250) >= 305 ? 2.2 : 1.5;
  if (category === 'mobo') return s.form_factor === 'ATX' ? 1.5 : 1.2;
  if (category === 'cooler') {
    const rad = Number(s.radiator_mm || 0);
    if (rad >= 360) return 2.6;
    if (rad > 0) return 2.1;
    return Number(s.tdp_rating || 150) >= 240 ? 1.2 : 0.9;
  }
  if (category === 'laptop') return 3.2;
  if (category === 'tablet') return 0.9;
  if (category === 'smartphone') return 0.4;
  if (category === 'keyboard') return 1.1;
  if (category === 'mouse' || category === 'webcam') return 0.35;
  if (category === 'headset' || category === 'microphone') return 0.65;
  if (category === 'hdd') return 0.75;
  if (category === 'cpu') return 0.25;
  if (category === 'ram') return 0.2;
  if (category === 'ssd') return 0.15;
  return 0.5;
}

export function hasLocalFreePickup(storeId: string, cityId: string): boolean {
  const set = STORE_PICKUP_CITIES[storeId.toLowerCase()];
  return Boolean(set && set.has(cityId.toLowerCase()));
}

export function listLocalPickupStoresForCity(cityId: string): string[] {
  const cid = cityId.toLowerCase();
  const out: string[] = [];
  for (const [sid, cities] of Object.entries(STORE_PICKUP_CITIES)) {
    if (cities.has(cid)) out.push(STORE_NAMES_RU[sid] || sid);
  }
  return out;
}

interface Tariff {
  zone: string;
  distance_km: number;
  pickup_free: boolean;
  base: number;
  per_kg: number;
  courier_base: number;
  courier_per_kg: number;
  days_label: string;
  method: string;
}

function tariffForCity(city: CityRaw): Tariff {
  const cid = city.id || '';
  const name = city.name || '';
  const region = city.region || '';
  const lat = Number(city.lat ?? MOSCOW_LAT);
  const lon = Number(city.lon ?? MOSCOW_LON);

  const straightKm = haversineKm(MOSCOW_LAT, MOSCOW_LON, lat, lon);
  const roadKm = Math.round(straightKm * 1.22);

  if (cid === 'moscow' || (name === 'Москва' && region === 'Москва')) {
    return {
      zone: 'moscow', distance_km: 0, pickup_free: true, base: 0, per_kg: 0,
      courier_base: 450, courier_per_kg: 20, days_label: 'Сегодня / 1 дн.',
      method: 'Самовывоз 0 ₽ (курьер по Москве от 450 ₽)',
    };
  }
  if (region === 'Московская область' || roadKm <= 115) {
    return { zone: 'mo', distance_km: Math.max(15, roadKm), pickup_free: false, base: 350, per_kg: 32, courier_base: 590, courier_per_kg: 35, days_label: '1–2 дн.', method: 'Курьер / ПВЗ СДЭК' };
  }
  if (EXCLAVE_REGIONS.some((r) => region.includes(r))) {
    return { zone: 'kaliningrad', distance_km: Math.max(1250, roadKm), pickup_free: false, base: 720, per_kg: 85, courier_base: 980, courier_per_kg: 90, days_label: '4–7 дн.', method: 'СДЭК / Почта РФ (эксклав)' };
  }
  if (AIR_FREIGHT_CITIES.has(name) || AIR_FREIGHT_REGIONS.some((r) => region.includes(r))) {
    return { zone: 'air_remote', distance_km: Math.max(3200, roadKm), pickup_free: false, base: 1150, per_kg: 185, courier_base: 1490, courier_per_kg: 195, days_label: '5–10 дн.', method: 'СДЭК Авиа / EMS' };
  }
  if (roadKm <= 750) {
    return { zone: 'central', distance_km: roadKm, pickup_free: false, base: 420, per_kg: 44, courier_base: 680, courier_per_kg: 48, days_label: '2–3 дн.', method: 'СДЭК / ПВЗ' };
  }
  if (roadKm <= 1400) {
    return { zone: 'volga_south', distance_km: roadKm, pickup_free: false, base: 490, per_kg: 54, courier_base: 760, courier_per_kg: 58, days_label: '2–4 дн.', method: 'СДЭК / ПВЗ / ТК' };
  }
  if (roadKm <= 2250) {
    return { zone: 'ural', distance_km: roadKm, pickup_free: false, base: 560, per_kg: 66, courier_base: 850, courier_per_kg: 72, days_label: '3–5 дн.', method: 'СДЭК / ПВЗ / ТК' };
  }
  if (roadKm <= 3600) {
    return { zone: 'west_siberia', distance_km: roadKm, pickup_free: false, base: 650, per_kg: 80, courier_base: 950, courier_per_kg: 86, days_label: '4–6 дн.', method: 'СДЭК / ПВЗ / ТК' };
  }
  if (roadKm <= 5300) {
    return { zone: 'east_siberia', distance_km: roadKm, pickup_free: false, base: 760, per_kg: 96, courier_base: 1090, courier_per_kg: 104, days_label: '5–8 дн.', method: 'СДЭК / ТК' };
  }
  return { zone: 'far_east', distance_km: roadKm, pickup_free: false, base: 890, per_kg: 115, courier_base: 1250, courier_per_kg: 122, days_label: '7–11 дн.', method: 'СДЭК / ТК (Дальний Восток)' };
}

function roundRub10(amount: number): number {
  return amount <= 0 ? 0 : Math.round(amount / 10) * 10;
}

function computeShipmentCost(weightKg: number, tariff: Tariff, hasCase: boolean, storeFreePickup = false): number {
  if (tariff.pickup_free || storeFreePickup) return 0;
  let raw = tariff.base + Math.max(0.5, weightKg) * tariff.per_kg;
  if (hasCase) raw += 120;
  return roundRub10(raw);
}

function computeCourierCost(weightKg: number, tariff: Tariff): number {
  return roundRub10(tariff.courier_base + Math.max(0.5, weightKg) * tariff.courier_per_kg);
}

export function estimateFullPcReferenceDelivery(city: CityRaw): DeliveryEstimate {
  const tariff = tariffForCity(city);
  const localStores = listLocalPickupStoresForCity(city.id);
  const cost = computeShipmentCost(15.2, tariff, true, false);
  const courierCost = computeCourierCost(15.2, tariff);
  return {
    city_id: city.id,
    city_name: city.name,
    region: city.region || '',
    distance_km: tariff.distance_km,
    zone: tariff.zone,
    estimated_cost_1_store: cost,
    courier_cost_moscow: tariff.pickup_free ? courierCost : null,
    courier_cost: courierCost,
    pickup_free: tariff.pickup_free,
    local_pickup_stores: localStores,
    days_label: tariff.days_label,
    method:
      localStores.length > 0 && !tariff.pickup_free
        ? `Самовывоз 0 ₽ (${localStores.join(', ')}) или СДЭК ~${cost} ₽`
        : tariff.method,
  };
}

export function estimateSingleItemDelivery(
  category: string,
  specs: Record<string, unknown>,
  city: CityRaw,
  storeId = ''
): { cost: number; courier_cost: number; days_label: string; pickup_free: boolean; label: string } {
  const tariff = tariffForCity(city);
  const w = estimatePartWeightKg(category, specs);
  const freeLocal = Boolean(storeId && hasLocalFreePickup(storeId, city.id));
  const cost = computeShipmentCost(w, tariff, category === 'case', freeLocal);
  const courier = computeCourierCost(w, tariff);
  const pickupFree = tariff.pickup_free || freeLocal;
  const label = pickupFree
    ? `Самовывоз 0 ₽ · курьер ~${courier.toLocaleString('ru-RU')} ₽`
    : `ПВЗ ~${cost.toLocaleString('ru-RU')} ₽ · курьер ~${courier.toLocaleString('ru-RU')} ₽ (${tariff.days_label})`;
  return { cost, courier_cost: courier, days_label: pickupFree ? '1–2 дн.' : tariff.days_label, pickup_free: pickupFree, label };
}

export function calculateBuildDelivery(
  storeItems: Array<{ store_id?: string; store_name?: string; category?: string; specs?: Record<string, unknown> }>,
  city: CityRaw
): BuildDelivery {
  const tariff = tariffForCity(city);
  const byStore = new Map<string, { store_id: string; store_name: string; items_count: number; weight_kg: number; has_case: boolean }>();
  let totalWeight = 0;
  let anyCase = false;

  for (const it of storeItems) {
    const sid = String(it.store_id || 'store');
    const sname = String(it.store_name || sid);
    const cat = String(it.category || '');
    const w = estimatePartWeightKg(cat, it.specs);
    const isCase = cat === 'case';
    totalWeight += w;
    if (isCase) anyCase = true;
    const grp = byStore.get(sid) ?? { store_id: sid, store_name: sname, items_count: 0, weight_kg: 0, has_case: false };
    grp.items_count += 1;
    grp.weight_kg += w;
    if (isCase) grp.has_case = true;
    byStore.set(sid, grp);
  }

  const shipments: ShipmentBreakdown[] = [];
  let totalCost = 0;
  let allFree = true;
  for (const grp of byStore.values()) {
    const w = Math.round(grp.weight_kg * 10) / 10;
    const freeLocal = hasLocalFreePickup(grp.store_id, city.id);
    const isFree = tariff.pickup_free || freeLocal;
    if (!isFree) allFree = false;
    const cost = computeShipmentCost(w, tariff, grp.has_case, freeLocal);
    const courierCost = computeCourierCost(w, tariff);
    totalCost += cost;
    shipments.push({
      store_id: grp.store_id,
      store_name: grp.store_name,
      items_count: grp.items_count,
      weight_kg: w,
      cost,
      courier_cost: courierCost,
      days_label: isFree ? (tariff.pickup_free ? 'Сегодня / 1 дн.' : '1–3 дн. в ПВЗ') : tariff.days_label,
      method: isFree ? `Самовывоз ${grp.store_name} 0 ₽ (курьер ~${courierCost} ₽)` : tariff.method,
      pickup_free: isFree,
    });
  }

  shipments.sort((a, b) => b.items_count - a.items_count || a.store_name.localeCompare(b.store_name, 'ru'));
  const roundedTotalWeight = Math.round(totalWeight * 10) / 10;
  const singleStoreRef = computeShipmentCost(roundedTotalWeight, tariff, anyCase, allFree);
  const extraSplit = Math.max(0, totalCost - singleStoreRef);

  return {
    city: {
      id: city.id,
      name: city.name,
      region: city.region || '',
      district: city.district || '',
      distance_km: tariff.distance_km,
    },
    total_cost: totalCost,
    total_weight_kg: roundedTotalWeight,
    days_label: tariff.days_label,
    method: tariff.method,
    pickup_free: allFree,
    store_shipments_count: shipments.length,
    single_store_reference_cost: singleStoreRef,
    extra_multi_store_shipping: extraSplit,
    by_store: shipments,
    note: tariff.pickup_free
      ? `В Москве доступен бесплатный самовывоз со складов магазинов (или курьер до двери ~${computeCourierCost(roundedTotalWeight, tariff).toLocaleString('ru-RU')} ₽).`
      : `Доставка в г. ${city.name} (~${tariff.distance_km} км от московских складов, вес ${roundedTotalWeight} кг). У магазинов с филиалом в городе (например, KNS) самовывоз 0 ₽.`,
  };
}

export interface CartPlanOption {
  id: string;
  label: string;
  strategy: 'multi_cheapest' | 'single_store' | 'two_store_optimal';
  store_count: number;
  stores_label: string;
  items_subtotal: number;
  delivery_cost: number;
  grand_total: number;
  savings_vs_split: number;
  recommended: boolean;
  offer_map: Record<string, string>;
}

export function optimizeCartPlans(
  items: Array<{ key: string; part: ComponentItem }>,
  city: CityRaw
): CartPlanOption[] {
  if (!items.length) return [];

  const evalOfferMap = (
    id: string,
    label: string,
    strategy: CartPlanOption['strategy'],
    offerMap: Record<string, string>
  ): CartPlanOption => {
    let subtotal = 0;
    const shipItems: Array<{ store_id: string; store_name: string; category: string; specs: Record<string, unknown> }> = [];
    const storeNames = new Set<string>();
    for (const { key, part } of items) {
      const targetSid = offerMap[key];
      const offer =
        part.offers.find((o) => o.store_id === targetSid && o.in_stock) ||
        part.offers.find((o) => o.in_stock) || {
          store_id: part.store_id,
          store_name: part.store,
          price: part.price,
        };
      subtotal += offer.price;
      storeNames.add(offer.store_name);
      shipItems.push({ store_id: offer.store_id, store_name: offer.store_name, category: part.category, specs: part.specs });
    }
    const deliv = calculateBuildDelivery(shipItems, city);
    return {
      id, label, strategy, store_count: deliv.store_shipments_count,
      stores_label: [...storeNames].join(' + '),
      items_subtotal: subtotal, delivery_cost: deliv.total_cost,
      grand_total: subtotal + deliv.total_cost, savings_vs_split: 0,
      recommended: false, offer_map: offerMap,
    };
  };

  const cheapestMap: Record<string, string> = {};
  const allStoreIds = new Set<string>();
  const storeNamesMap = new Map<string, string>();
  for (const { key, part } of items) {
    cheapestMap[key] = part.store_id;
    for (const o of part.offers) {
      if (o.in_stock) {
        allStoreIds.add(o.store_id);
        storeNamesMap.set(o.store_id, o.store_name);
      }
    }
  }
  const splitPlan = evalOfferMap('split_cheapest', 'Минимум по разным магазинам', 'multi_cheapest', cheapestMap);
  const plans: CartPlanOption[] = [splitPlan];

  for (const sid of allStoreIds) {
    if (!items.every(({ part }) => part.offers.some((o) => o.store_id === sid && o.in_stock))) continue;
    const singleMap: Record<string, string> = {};
    for (const { key } of items) singleMap[key] = sid;
    plans.push(evalOfferMap(`single_${sid}`, `Всё в одном магазине: ${storeNamesMap.get(sid) || sid}`, 'single_store', singleMap));
  }

  const storeList = [...allStoreIds];
  if (splitPlan.store_count >= 2 && storeList.length >= 2) {
    let bestTwo: CartPlanOption | null = null;
    for (let i = 0; i < storeList.length; i++) {
      for (let j = i + 1; j < storeList.length; j++) {
        const s1 = storeList[i];
        const s2 = storeList[j];
        const pairMap: Record<string, string> = {};
        let covered = true;
        for (const { key, part } of items) {
          const candidates = part.offers.filter((o) => o.in_stock && (o.store_id === s1 || o.store_id === s2));
          if (!candidates.length) {
            covered = false;
            break;
          }
          candidates.sort((a, b) => a.price - b.price);
          pairMap[key] = candidates[0].store_id;
        }
        if (!covered) continue;
        const plan = evalOfferMap(
          `pair_${s1}_${s2}`,
          `2 магазина: ${storeNamesMap.get(s1) || s1} + ${storeNamesMap.get(s2) || s2}`,
          'two_store_optimal',
          pairMap
        );
        if (plan.store_count === 2 && (!bestTwo || plan.grand_total < bestTwo.grand_total)) bestTwo = plan;
      }
    }
    if (bestTwo && bestTwo.grand_total < splitPlan.grand_total) plans.push(bestTwo);
  }

  const seen = new Set<string>();
  const uniquePlans: CartPlanOption[] = [];
  for (const p of plans) {
    const sig = Object.entries(p.offer_map).sort().map(([k, v]) => `${k}=${v}`).join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    p.savings_vs_split = splitPlan.grand_total - p.grand_total;
    uniquePlans.push(p);
  }
  uniquePlans.sort((a, b) => a.grand_total - b.grand_total || a.store_count - b.store_count);
  if (uniquePlans.length > 0) uniquePlans[0].recommended = true;
  return uniquePlans.slice(0, 4);
}

// ---------- Indexed All-Russia City Directory (1,134 cities) ----------

interface IndexedCity extends CityRaw {
  _n: string;
  _r: string;
}

const ALL_CITIES: IndexedCity[] = (citiesData as CityRaw[]).map((c) => ({
  ...c,
  _n: norm(c.name),
  _r: norm(c.region || ''),
}));

const BY_ID = new Map<string, IndexedCity>();
const BY_NAME = new Map<string, IndexedCity>();
for (const c of ALL_CITIES) {
  BY_ID.set(c.id.toLowerCase(), c);
  if (!BY_NAME.has(c._n)) BY_NAME.set(c._n, c);
}

function toPublic(c: IndexedCity): CityPublic {
  const ref = estimateFullPcReferenceDelivery(c);
  return {
    id: c.id,
    name: c.name,
    region: c.region || '',
    district: c.district || '',
    population: c.population || 0,
    lat: c.lat ?? MOSCOW_LAT,
    lon: c.lon ?? MOSCOW_LON,
    distance_km: ref.distance_km,
    delivery: `${ref.method} · ${ref.days_label}`,
    delivery_estimate: ref,
  };
}

export const TOTAL_CITIES_COUNT = ALL_CITIES.length;

export function listPopularCities(): CityPublic[] {
  const out: CityPublic[] = [];
  for (const cid of POPULAR_CITY_IDS) {
    const c = BY_ID.get(cid);
    if (c) out.push(toPublic(c));
  }
  return out;
}

export function resolveCity(query: string): CityPublic {
  const q = norm(query);
  const fallback = BY_ID.get('kamensk') || ALL_CITIES[0];
  if (!q) return toPublic(fallback);
  if (BY_ID.has(q)) return toPublic(BY_ID.get(q)!);
  if (BY_NAME.has(q)) return toPublic(BY_NAME.get(q)!);
  if (CF_CITY_MAP[q] && BY_ID.has(CF_CITY_MAP[q])) return toPublic(BY_ID.get(CF_CITY_MAP[q])!);
  for (const c of ALL_CITIES) {
    if (c._n.startsWith(q)) return toPublic(c);
  }
  for (const c of ALL_CITIES) {
    if (c._n.includes(q)) return toPublic(c);
  }
  return toPublic(fallback);
}

export function resolveCityFromCf(cfCity?: string | null, cfCountry?: string | null): CityPublic | null {
  if (!cfCity || (cfCountry && cfCountry.toUpperCase() !== 'RU')) return null;
  const low = norm(cfCity);
  if (CF_CITY_MAP[low] && BY_ID.has(CF_CITY_MAP[low])) return toPublic(BY_ID.get(CF_CITY_MAP[low])!);
  if (BY_ID.has(low)) return toPublic(BY_ID.get(low)!);
  if (BY_NAME.has(low)) return toPublic(BY_NAME.get(low)!);
  return null;
}

export function searchCities(query: string, limit = 20): CityPublic[] {
  const q = norm(query);
  if (!q) return listPopularCities().slice(0, limit);
  const exact: IndexedCity[] = [];
  const prefix: IndexedCity[] = [];
  const substr: IndexedCity[] = [];
  const byRegion: IndexedCity[] = [];
  for (const c of ALL_CITIES) {
    if (c._n === q) exact.push(c);
    else if (c._n.startsWith(q) || c.id.startsWith(q)) prefix.push(c);
    else if (c._n.includes(q)) substr.push(c);
    else if (c._r.includes(q)) byRegion.push(c);
  }
  return [...exact, ...prefix, ...substr, ...byRegion].slice(0, limit).map(toPublic);
}
