import { getSpecFieldMeta, SPEC_CAT_LABELS, SPEC_HIGHLIGHT_PRIORITY } from './specExtractor';
import type { BuildSlotCategory, ComponentItem, ConfiguratorSlot, SpecFilterValue } from './types';

export const BUILDER_FILTER_CATEGORIES: BuildSlotCategory[] = [
  'cpu',
  'gpu',
  'mobo',
  'ram',
  'ssd',
  'psu',
  'cooler',
  'case',
  'monitor',
];

export interface SpecFacetOption {
  value: string;
  label: string;
  count: number;
}

export interface SpecFacetField {
  key: string;
  label: string;
  kind: 'enum' | 'range' | 'bool';
  unit?: string;
  options?: SpecFacetOption[];
  min?: number;
  max?: number;
  step?: number;
  true_count?: number;
  false_count?: number;
}

export interface CategorySpecFacets {
  category: ConfiguratorSlot;
  label: string;
  total_items: number;
  fields: SpecFacetField[];
}

const SKIP_SPEC_KEYS = new Set<string>(['igpu_score', 'mem_bw_score']);
const DISCRETE_NUMERIC_ENUM_KEYS = new Set<string>(['pcie_gen', 'pcie_lanes', 'radiator_mm']);
const SPARSE_TRUE_BOOL_KEYS = new Set<string>([
  'curved',
  'has_usbc',
  'has_dp',
  'has_hdmi',
  'has_sync',
  'has_lcd',
  'has_12vhpwr',
  'needs_12vhpwr',
  'has_wifi',
  'has_cuda',
  'has_igpu',
  'has_dram',
  'modular',
]);

function normToken(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е');
}

function formatEnumLabel(key: string, val: unknown): string {
  const s = String(val ?? '').trim();
  if (key === 'pcie_gen') return `PCIe ${s}.0`;
  if (key === 'pcie_lanes') return `×${s}`;
  if (key === 'radiator_mm') {
    const n = Number(s);
    return n > 0 ? `СЖО ${n} мм` : 'Воздух';
  }
  if (key === 'supported_radiators') return `${s} мм`;
  return s;
}

function sortEnumOptions(opts: SpecFacetOption[]): SpecFacetOption[] {
  return [...opts].sort((a, b) => {
    const na = a.label.match(/^[^\d]*(\d+(?:[.,]\d+)?)/);
    const nb = b.label.match(/^[^\d]*(\d+(?:[.,]\d+)?)/);
    if (na && nb && a.value !== '0' && b.value !== '0') {
      const va = Number(na[1].replace(',', '.'));
      const vb = Number(nb[1].replace(',', '.'));
      if (Number.isFinite(va) && Number.isFinite(vb) && va !== vb) return va - vb;
    }
    return b.count - a.count || a.label.localeCompare(b.label, 'ru');
  });
}

function classifyFieldOrder(cat: string, key: string): [number, number, string] {
  if (key === 'brand') return [0, 0, key];
  if (key === 'price') return [1, 0, key];
  const prio = SPEC_HIGHLIGHT_PRIORITY[cat] || [];
  const idx = prio.indexOf(key);
  if (idx >= 0) return [2, idx, key];
  const meta = getSpecFieldMeta(key);
  return [3, 0, meta?.label || key];
}

/**
 * Builds schema-driven filter facets for a single component category.
 */
export function extractCategorySpecFacets(
  cat: ConfiguratorSlot,
  items: ComponentItem[]
): CategorySpecFacets {
  const rawItems = items.filter((it) => !it.is_trap && it.in_stock && it.price > 0);
  const fields: SpecFacetField[] = [];

  // 1. Brand enum facet
  const brandMap = new Map<string, { label: string; count: number }>();
  let minPrice = Infinity;
  let maxPrice = 0;
  for (const it of rawItems) {
    if (it.brand) {
      const nk = normToken(it.brand);
      const cur = brandMap.get(nk);
      if (cur) cur.count += 1;
      else brandMap.set(nk, { label: it.brand.trim(), count: 1 });
    }
    if (it.price > 0) {
      if (it.price < minPrice) minPrice = it.price;
      if (it.price > maxPrice) maxPrice = it.price;
    }
  }
  if (brandMap.size > 0) {
    fields.push({
      key: 'brand',
      label: 'Бренд',
      kind: 'enum',
      options: [...brandMap.entries()]
        .map(([value, info]) => ({ value, label: info.label, count: info.count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'ru')),
    });
  }

  // 2. Price range facet
  if (Number.isFinite(minPrice) && maxPrice >= minPrice) {
    fields.push({
      key: 'price',
      label: 'Цена',
      kind: 'range',
      unit: '₽',
      min: Math.floor(minPrice / 100) * 100,
      max: Math.ceil(maxPrice / 100) * 100,
      step: 500,
    });
  }

  // 3. Gather all spec keys present in this category
  const specValuesByKey = new Map<string, Array<{ raw: unknown }>>();
  for (const it of rawItems) {
    const sp = it.specs || {};
    for (const [k, v] of Object.entries(sp)) {
      if (SKIP_SPEC_KEYS.has(k)) continue;
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v) && v.length === 0) continue;
      const arr = specValuesByKey.get(k) ?? [];
      arr.push({ raw: v });
      specValuesByKey.set(k, arr);
    }
  }

  for (const [key, entries] of specValuesByKey.entries()) {
    const meta = getSpecFieldMeta(key);
    const label = meta?.label || key.replace(/_/g, ' ');
    const unit = meta?.unit;

    const allBooleans = entries.every((e) => typeof e.raw === 'boolean');
    if (allBooleans) {
      let tCount = 0;
      let fCount = 0;
      for (const it of rawItems) {
        const val = it.specs?.[key];
        if (val === true) tCount += 1;
        else if (val === false || SPARSE_TRUE_BOOL_KEYS.has(key)) fCount += 1;
      }
      if (tCount > 0 || fCount > 0) {
        fields.push({
          key,
          label,
          kind: 'bool',
          true_count: tCount,
          false_count: fCount,
        });
      }
      continue;
    }

    const hasArrays = entries.some((e) => Array.isArray(e.raw));
    const allFiniteNumbers = !hasArrays && entries.every((e) => typeof e.raw === 'number' && Number.isFinite(e.raw));

    if (allFiniteNumbers && !DISCRETE_NUMERIC_ENUM_KEYS.has(key)) {
      let min = Infinity;
      let max = -Infinity;
      let hasFloat = false;
      const countByNum = new Map<number, number>();
      for (const e of entries) {
        const num = Number(e.raw);
        if (num < min) min = num;
        if (num > max) max = num;
        if (!Number.isInteger(num)) hasFloat = true;
        countByNum.set(num, (countByNum.get(num) || 0) + 1);
      }
      if (Number.isFinite(min) && Number.isFinite(max)) {
        const options =
          countByNum.size <= 8
            ? [...countByNum.entries()]
                .sort((a, b) => a[0] - b[0])
                .map(([num, count]) => ({
                  value: String(num),
                  label: unit && unit !== 'CL' ? `${num} ${unit}` : unit === 'CL' ? `CL${num}` : String(num),
                  count,
                }))
            : undefined;
        fields.push({
          key,
          label,
          kind: 'range',
          ...(unit ? { unit } : {}),
          min,
          max,
          step: hasFloat ? 0.1 : 1,
          ...(options ? { options } : {}),
        });
      }
      continue;
    }

    // Discrete enum (strings, arrays, or discrete numeric steps like pcie_gen/pcie_lanes/radiator_mm)
    const optMap = new Map<string, { label: string; count: number }>();
    for (const it of rawItems) {
      const rawVal = it.specs?.[key];
      if (rawVal === undefined || rawVal === null || rawVal === '') continue;
      const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
      const seenInItem = new Set<string>();
      for (const single of vals) {
        if (single === undefined || single === null || single === '') continue;
        const nv = typeof single === 'boolean' ? (single ? 'true' : 'false') : normToken(single);
        if (!nv || seenInItem.has(nv)) continue;
        seenInItem.add(nv);
        const display =
          typeof single === 'boolean' ? (single ? 'Да' : 'Нет') : formatEnumLabel(key, single);
        const cur = optMap.get(nv);
        if (cur) cur.count += 1;
        else optMap.set(nv, { label: display, count: 1 });
      }
    }

    if (optMap.size > 0) {
      fields.push({
        key,
        label,
        kind: 'enum',
        ...(unit ? { unit } : {}),
        options: sortEnumOptions(
          [...optMap.entries()].map(([value, info]) => ({
            value,
            label: info.label,
            count: info.count,
          }))
        ),
      });
    }
  }

  fields.sort((a, b) => {
    const [ga, ia, sa] = classifyFieldOrder(cat, a.key);
    const [gb, ib, sb] = classifyFieldOrder(cat, b.key);
    if (ga !== gb) return ga - gb;
    if (ia !== ib) return ia - ib;
    return sa.localeCompare(sb, 'ru');
  });

  return {
    category: cat,
    label: SPEC_CAT_LABELS[cat] || cat,
    total_items: rawItems.length,
    fields,
  };
}

/**
 * Builds schema-driven filter facets for every spec key across all 9 PC builder categories.
 */
export function extractBuilderSpecFacets(
  catalogByCat: Record<string, ComponentItem[]>
): Record<string, CategorySpecFacets> {
  const out: Record<string, CategorySpecFacets> = {};

  for (const cat of BUILDER_FILTER_CATEGORIES) {
    out[cat] = extractCategorySpecFacets(cat, catalogByCat[cat] || []);
  }

  return out;
}

/**
 * Evaluates whether a single component item satisfies all active spec filters for its category.
 */
export function matchesItemSpecFilters(
  item: ComponentItem,
  catFilters?: Record<string, SpecFilterValue>
): boolean {
  if (!catFilters) return true;
  const entries = Object.entries(catFilters);
  if (!entries.length) return true;

  for (const [key, filter] of entries) {
    if (key === 'brand') {
      if (filter.kind === 'enum' && filter.values.length) {
        const want = new Set(filter.values.map(normToken));
        if (!want.has(normToken(item.brand))) return false;
      }
      continue;
    }
    if (key === 'price') {
      if (filter.kind === 'range') {
        if (filter.min !== undefined && item.price < filter.min) return false;
        if (filter.max !== undefined && item.price > filter.max) return false;
      }
      continue;
    }

    const raw = item.specs?.[key];
    if (filter.kind === 'bool') {
      const actual = Boolean(raw);
      if (actual !== filter.value) return false;
    } else if (filter.kind === 'range') {
      if (raw === undefined || raw === null || raw === '') return false;
      const num = Number(raw);
      if (!Number.isFinite(num)) return false;
      if (filter.min !== undefined && num < filter.min) return false;
      if (filter.max !== undefined && num > filter.max) return false;
    } else if (filter.kind === 'enum') {
      if (!filter.values.length) continue;
      if (raw === undefined || raw === null || raw === '') return false;
      const want = new Set(filter.values.map(normToken));
      if (Array.isArray(raw)) {
        const matched = raw.some((el) => want.has(normToken(el)));
        if (!matched) return false;
      } else {
        const actual = typeof raw === 'boolean' ? (raw ? 'true' : 'false') : normToken(raw);
        if (!want.has(actual)) return false;
      }
    }
  }
  return true;
}
