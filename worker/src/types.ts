import type { ItemAnalytics } from './methodology';

export type PcCategory = 'cpu' | 'gpu' | 'mobo' | 'ram' | 'ssd' | 'psu' | 'cooler' | 'case';
export type BuildSlotCategory = PcCategory | 'monitor';
export type ConfiguratorSlot = BuildSlotCategory | 'hdd';
export type ExtendedCategory = 'hdd' | 'monitor' | 'laptop';
export type AnyCategory = PcCategory | ExtendedCategory;
export const ALLOWED_CATALOG_CATEGORIES = new Set<string>([
  'cpu', 'gpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case', 'monitor', 'laptop',
]);

export type SpecFilterValue =
  | { kind: 'enum'; values: string[] }
  | { kind: 'range'; min?: number; max?: number }
  | { kind: 'bool'; value: boolean };

export type ComponentSpecFilters = Record<string, Record<string, SpecFilterValue>>;
export type Vertical = 'pc_parts' | 'monitor' | 'laptop';
export type Profile = 'gaming' | 'local_ai' | 'workstation' | 'office' | 'all_round';
export type Resolution = '1080p' | '1440p' | '4k';
export type BuildMode = 'value' | 'max_perf' | 'quiet_upgrade';

export interface StoreOffer {
  store_id: string;
  store_name: string;
  price: number;
  in_stock: boolean;
  url: string;
  raw_title: string;
  image_url: string;
  verified_at: number;
}

export interface PriceStats {
  current_price: number;
  min_90d: number;
  max_90d: number;
  median_90d: number;
  prev_price: number | null;
  history_drop_pct: number;
  history_drop_rub: number;
  store_spread_pct: number;
  store_spread_rub: number;
  points_count: number;
  is_period_low: boolean;
}

export interface ComponentItem {
  id: string;
  vertical: Vertical;
  category: AnyCategory;
  name: string;
  brand: string;
  mpn: string;
  price: number;
  in_stock: boolean;
  tier: number;
  specs: Record<string, unknown>;
  benchmarks: Record<string, number>;
  description: string;
  url: string;
  store: string;
  store_id: string;
  raw_title: string;
  image_url: string;
  verified_at: number;
  offers: StoreOffer[];
  is_trap: boolean;
  search_text?: string;
  price_stats?: PriceStats;
  overall_score?: number;
  value_index?: number;
  analytics?: ItemAnalytics;
}

export const UNLIMITED_BUDGET_RUB = 1_000_000_000;

export interface UserRequest {
  budget: number;
  budget_unlimited: boolean;
  profile: Profile;
  resolution: Resolution;
  city: string;
  store_filter: string;
  target_hz: number;
  game_genre: 'esports' | 'aaa' | 'mixed';
  ai_focus: 'llm' | 'image_video' | 'training';
  work_focus: 'video' | '3d' | 'dev';
  office_focus: 'compact' | 'multitask' | 'upgradeable';
  prefer_cuda: boolean;
  ray_tracing: boolean;
  min_vram_gb: number;
  min_ram_gb: number;
  min_ssd_gb: number;
  cpu_brand: 'any' | 'amd' | 'intel';
  gpu_brand: 'any' | 'nvidia' | 'amd';
  ram_type_pref: 'any' | 'ddr5' | 'ddr4';
  form_factor_pref: 'any' | 'matx' | 'atx';
  cooler_pref: 'any' | 'air' | 'aio';
  need_wifi: boolean;
  quiet_priority: boolean;
  include_delivery: boolean;
  include_monitor: boolean;
  auto_budget?: boolean;
  spec_filters: ComponentSpecFilters;
  pinned_ids: Record<string, string>;
}

export interface CompatibilityIssue {
  severity: 'error' | 'warning';
  code: string;
  title: string;
  detail: string;
  categories: string[];
}

export interface BalanceDiagnostics {
  balance_index: number;
  cpu_gpu_ratio: number;
  ideal_cpu_gpu_ratio: number;
  cpu_gpu_status: string;
  gpu_budget_share_pct: number;
  cpu_budget_share_pct: number;
  peak_power_w: number;
  psu_wattage_w: number;
  psu_load_pct: number;
  psu_tier_label: string;
  vrm_status: string;
  cooler_status: string;
  pcie_status: string;
  ram_status: string;
  airflow_status: string;
  clearance_status: string;
  performance_estimate: string;
  target_gpu_score?: number;
  target_cpu_score?: number;
  heatmap_z?: number;
  corridor_gap?: number;
  warnings: CompatibilityIssue[];
  errors: CompatibilityIssue[];
}

export interface StoreMeta {
  id: string;
  name: string;
  domain: string;
  delivery: string;
  live_supported: number;
  in_stock_models: number;
  pc_in_stock_models?: number;
  monitor_in_stock_models?: number;
  verified_at: number;
  rating?: number;
  years_on_market?: number;
  warranty_note?: string;
  pickup_cities?: string[];
}

export interface StoreLocation {
  id: string;
  store_id: string;
  store_name: string;
  city_id: string;
  city_name: string;
  address: string;
  lat: number;
  lon: number;
  hours: string;
  pickup_fee: number;
  location_type: string;
}

export interface GarageItem {
  id: string;
  owner_key: string;
  item_id: string;
  name: string;
  category: string;
  purchase_date: string;
  purchase_price: number;
  warranty_months: number;
  notes: string;
  created_at: number;
}

export interface CityRaw {
  id: string;
  name: string;
  region: string;
  district?: string;
  population?: number;
  lat: number;
  lon: number;
}

export interface DeliveryEstimate {
  city_id: string;
  city_name: string;
  region: string;
  distance_km: number;
  zone: string;
  estimated_cost_1_store: number;
  courier_cost_moscow: number | null;
  courier_cost: number;
  pickup_free: boolean;
  local_pickup_stores: string[];
  days_label: string;
  method: string;
}

export interface CityPublic {
  id: string;
  name: string;
  region: string;
  district: string;
  population: number;
  lat: number;
  lon: number;
  distance_km: number;
  delivery: string;
  delivery_estimate: DeliveryEstimate;
}

export interface ShipmentBreakdown {
  store_id: string;
  store_name: string;
  items_count: number;
  weight_kg: number;
  cost: number;
  courier_cost: number;
  days_label: string;
  method: string;
  pickup_free: boolean;
}

export interface BuildDelivery {
  city: {
    id: string;
    name: string;
    region: string;
    district: string;
    distance_km: number;
  };
  total_cost: number;
  total_weight_kg: number;
  days_label: string;
  method: string;
  pickup_free: boolean;
  store_shipments_count: number;
  single_store_reference_cost: number;
  extra_multi_store_shipping: number;
  by_store: ShipmentBreakdown[];
  note: string;
}

export interface PowerProfile {
  idle_w: number;
  load_w: number;
  peak_w: number;
  psu_w: number;
  monthly_rub: number;
  noise_dba: number;
  noise_label: string;
}

export interface UpgradeStep {
  priority: number;
  category: ConfiguratorSlot;
  label: string;
  current_name: string;
  target_name: string;
  target_id?: string;
  target_price?: number;
  gain_label: string;
  reason: string;
}

export interface UpgradePlan {
  summary: string;
  platform_strengths: string[];
  steps: UpgradeStep[];
}

export interface EvaluatedBuild {
  mode: BuildMode;
  mode_title: string;
  mode_subtitle: string;
  parts: Record<PcCategory, ComponentItem | null> & { monitor?: ComponentItem | null };
  total_price: number;
  budget_diff: number;
  performance_score: number;
  core_score: number;
  value_score: number;
  reliability_score: number;
  upgradability_score: number;
  part_scores: Record<string, number>;
  diagnostics: BalanceDiagnostics;
  explanations: string[];
  part_reasons: Record<string, string>;
  upgrade_plan?: UpgradePlan;
  store_summary: {
    stores_used: Array<{ store_id: string; store_name: string; count: number; subtotal: number }>;
    store_count: number;
    multi_store_savings: number;
    verified_at: number;
  };
  delivery: BuildDelivery;
  power_profile: PowerProfile;
  benchmarks?: Record<string, unknown>;
}

export interface PriceHistoryPoint {
  day_key: string;
  min_price: number;
  avg_price: number;
  max_price: number;
  best_store_id: string;
  best_store_name: string;
  offer_count: number;
  recorded_at: number;
}

export interface PriceAlert {
  id: string;
  item_id: string;
  item_name: string;
  category: string;
  target_price: number;
  initial_price: number;
  last_seen_price: number;
  channel: string;
  contact: string;
  chat_id: string;
  status: 'active' | 'triggered' | 'paused';
  created_at: number;
  triggered_at: number;
}

const BUILDER_SPEC_CATS = new Set<string>(['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case', 'monitor']);
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

/**
 * Normalizes single, comma-separated, or array store filter inputs into a sorted canonical key
 * ('all' or 'compday,dns').
 */
export function normalizeStoreFilter(raw: unknown): string {
  const parts: string[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      for (const tok of String(entry ?? '').split(',')) parts.push(tok);
    }
  } else if (typeof raw === 'string') {
    for (const tok of raw.split(',')) parts.push(tok);
  } else if (raw !== undefined && raw !== null) {
    for (const tok of String(raw).split(',')) parts.push(tok);
  }
  const clean = new Set<string>();
  for (const p of parts) {
    const t = p.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!t) continue;
    if (t === 'all') return 'all';
    clean.add(t);
  }
  if (!clean.size) return 'all';
  return [...clean].sort().join(',');
}

/**
 * Parses a store filter string into a lowercase Set of store IDs, or null when all stores are allowed.
 */
export function parseStoreFilterSet(storeFilter: string): Set<string> | null {
  const norm = normalizeStoreFilter(storeFilter);
  if (norm === 'all') return null;
  return new Set(norm.split(',').filter(Boolean));
}

/**
 * Validates and bounds per-component specification filters from untrusted client payloads.
 */
export function sanitizeSpecFilters(raw: unknown): ComponentSpecFilters {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: ComponentSpecFilters = {};
  for (const [rawCat, rawCatMap] of Object.entries(raw as Record<string, unknown>)) {
    const cat = String(rawCat || '').trim().toLowerCase();
    if (!BUILDER_SPEC_CATS.has(cat) || FORBIDDEN_KEYS.has(cat)) continue;
    if (!rawCatMap || typeof rawCatMap !== 'object' || Array.isArray(rawCatMap)) continue;
    const catOut: Record<string, SpecFilterValue> = {};
    let fieldCount = 0;
    for (const [rawKey, rawVal] of Object.entries(rawCatMap as Record<string, unknown>)) {
      if (fieldCount >= 25) break;
      const key = String(rawKey || '').trim();
      if (!key || FORBIDDEN_KEYS.has(key) || !/^[a-z0-9_]{1,40}$/.test(key)) continue;
      if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
      const obj = rawVal as Record<string, unknown>;
      if (obj.kind === 'enum' && Array.isArray(obj.values)) {
        const vals: string[] = [];
        const seen = new Set<string>();
        for (const v of obj.values) {
          if (vals.length >= 30) break;
          const s = String(v ?? '').trim().slice(0, 80);
          if (s && !seen.has(s)) {
            seen.add(s);
            vals.push(s);
          }
        }
        if (vals.length) {
          catOut[key] = { kind: 'enum', values: vals };
          fieldCount += 1;
        }
      } else if (obj.kind === 'range') {
        const hasMin = obj.min !== undefined && obj.min !== null && obj.min !== '' && Number.isFinite(Number(obj.min));
        const hasMax = obj.max !== undefined && obj.max !== null && obj.max !== '' && Number.isFinite(Number(obj.max));
        const min = hasMin ? Number(obj.min) : undefined;
        const max = hasMax ? Number(obj.max) : undefined;
        if (min !== undefined || max !== undefined) {
          catOut[key] = { kind: 'range', ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
          fieldCount += 1;
        }
      } else if (obj.kind === 'bool' && typeof obj.value === 'boolean') {
        catOut[key] = { kind: 'bool', value: obj.value };
        fieldCount += 1;
      }
    }
    if (Object.keys(catOut).length > 0) {
      out[cat] = catOut;
    }
  }
  return out;
}

export function sanitizeHttpUrl(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
    return '';
  } catch {
    return '';
  }
}

export function parseUserRequest(raw: Record<string, unknown>): UserRequest {
  const num = (v: unknown, def: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : def;
  };
  const isUnlimited =
    Boolean(raw.budget_unlimited) ||
    raw.budget === 'unlimited' ||
    raw.budget === 0 ||
    raw.budget === '0';
  const budget = isUnlimited
    ? UNLIMITED_BUDGET_RUB
    : Math.max(1, Math.min(UNLIMITED_BUDGET_RUB, num(raw.budget, 160000)));
  const p = String(raw.profile || 'gaming');
  const profile: Profile = (['gaming', 'local_ai', 'workstation', 'office', 'all_round'] as const).includes(p as Profile)
    ? (p as Profile)
    : 'gaming';
  const r = String(raw.resolution || '1440p');
  const resolution: Resolution = (['1080p', '1440p', '4k'] as const).includes(r as Resolution)
    ? (r as Resolution)
    : '1440p';
  const hzVal = num(raw.target_hz, 144);
  const target_hz = [60, 144, 240].includes(hzVal) ? hzVal : 144;
  const gg = String(raw.game_genre || 'mixed').toLowerCase();
  const game_genre = (['esports', 'aaa', 'mixed'] as const).includes(gg as 'mixed') ? (gg as 'esports' | 'aaa' | 'mixed') : 'mixed';
  const aif = String(raw.ai_focus || 'llm').toLowerCase();
  const ai_focus = (['llm', 'image_video', 'training'] as const).includes(aif as 'llm') ? (aif as 'llm' | 'image_video' | 'training') : 'llm';
  const wf = String(raw.work_focus || 'video').toLowerCase();
  const work_focus = (['video', '3d', 'dev'] as const).includes(wf as 'video') ? (wf as 'video' | '3d' | 'dev') : 'video';
  const of = String(raw.office_focus || 'compact').toLowerCase();
  const office_focus = (['compact', 'multitask', 'upgradeable'] as const).includes(of as 'compact') ? (of as 'compact' | 'multitask' | 'upgradeable') : 'compact';
  const cb = String(raw.cpu_brand || 'any').toLowerCase();
  const cpu_brand = (['any', 'amd', 'intel'] as const).includes(cb as 'any') ? (cb as 'any' | 'amd' | 'intel') : 'any';
  const gb = String(raw.gpu_brand || 'any').toLowerCase();
  const gpu_brand = (['any', 'nvidia', 'amd'] as const).includes(gb as 'any') ? (gb as 'any' | 'nvidia' | 'amd') : 'any';
  const rt = String(raw.ram_type_pref || 'any').toLowerCase();
  const ram_type_pref = (['any', 'ddr5', 'ddr4'] as const).includes(rt as 'any') ? (rt as 'any' | 'ddr5' | 'ddr4') : 'any';
  const ff = String(raw.form_factor_pref || 'any').toLowerCase();
  const form_factor_pref = (['any', 'matx', 'atx'] as const).includes(ff as 'any') ? (ff as 'any' | 'matx' | 'atx') : 'any';
  const cool = String(raw.cooler_pref || 'any').toLowerCase();
  const cooler_pref = (['any', 'air', 'aio'] as const).includes(cool as 'any') ? (cool as 'any' | 'air' | 'aio') : 'any';

  const pinned_ids: Record<string, string> = {};
  if (raw.pinned_ids && typeof raw.pinned_ids === 'object' && !Array.isArray(raw.pinned_ids)) {
    for (const [k, v] of Object.entries(raw.pinned_ids as Record<string, unknown>)) {
      if (v) pinned_ids[String(k)] = String(v);
    }
  }

  return {
    budget,
    budget_unlimited: isUnlimited,
    profile,
    resolution,
    city: String(raw.city || 'kamensk'),
    store_filter: normalizeStoreFilter(raw.store_filter),
    target_hz,
    game_genre,
    ai_focus,
    work_focus,
    office_focus,
    prefer_cuda: profile === 'local_ai' ? (raw.prefer_cuda === undefined ? true : Boolean(raw.prefer_cuda)) : false,
    ray_tracing: Boolean(raw.ray_tracing),
    min_vram_gb: profile === 'local_ai' ? Math.max(0, num(raw.min_vram_gb, 0)) : 0,
    min_ram_gb: Math.max(0, num(raw.min_ram_gb, 0)),
    min_ssd_gb: Math.max(0, num(raw.min_ssd_gb, 0)),
    cpu_brand,
    gpu_brand,
    ram_type_pref,
    form_factor_pref,
    cooler_pref,
    need_wifi: Boolean(raw.need_wifi),
    quiet_priority: Boolean(raw.quiet_priority),
    include_delivery: Boolean(raw.include_delivery),
    include_monitor: Boolean(raw.include_monitor) || Boolean(pinned_ids.monitor),
    auto_budget: Boolean(raw.auto_budget),
    spec_filters: sanitizeSpecFilters(raw.spec_filters),
    pinned_ids,
  };
}
