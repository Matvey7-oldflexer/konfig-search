export interface PriceHistoryInput {
  day_key: string;
  min_price: number;
  avg_price?: number;
  max_price?: number;
}

export interface ComputedPriceStats90d {
  current_price: number;
  min_90d: number;
  max_90d: number;
  median_90d: number;
  prev_price: number | null;
  history_drop_rub: number;
  history_drop_pct: number;
  points_count: number;
  is_period_low: boolean;
}

const MS_PER_DAY = 86_400_000;

export function parseUtcDayNumber(dayKey: string): number | null {
  const ms = Date.parse(`${String(dayKey || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / MS_PER_DAY);
}

export function todayUtcDayKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Computes time-weighted 90-day median and period stats from sparse change-point price history (K11).
 * Each historical price holds its value until the next recorded change-point or today's date.
 */
export function computeWeightedMedian90d(
  points: PriceHistoryInput[],
  currentPrice: number,
  nowDayKey = todayUtcDayKey()
): ComputedPriceStats90d {
  const curP = Math.max(0, Math.round(Number(currentPrice || 0)));
  const nowDay = parseUtcDayNumber(nowDayKey) ?? Math.floor(Date.now() / MS_PER_DAY);
  const windowStartDay = nowDay - 89;

  // Sort ascending and deduplicate same-day rows (preserving lowest min_price if duplicate day_key exists)
  const byDay = new Map<number, { day_key: string; price: number }>();
  for (const pt of points || []) {
    const d = parseUtcDayNumber(pt.day_key);
    const p = Math.round(Number(pt.min_price || 0));
    if (d === null || p <= 0) continue;
    const prev = byDay.get(d);
    if (!prev || p < prev.price) {
      byDay.set(d, { day_key: String(pt.day_key).slice(0, 10), price: p });
    }
  }
  const sorted = [...byDay.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([dayNum, val]) => ({ dayNum, ...val }));

  const pointsCount = sorted.length;

  // Last distinct historical price different from current price
  let prevPrice: number | null = null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (curP > 0 && sorted[i].price !== curP) {
      prevPrice = sorted[i].price;
      break;
    }
  }

  if (!sorted.length) {
    return {
      current_price: curP,
      min_90d: curP,
      max_90d: curP,
      median_90d: curP,
      prev_price: prevPrice,
      history_drop_rub: 0,
      history_drop_pct: 0,
      points_count: 0,
      is_period_low: curP > 0,
    };
  }

  // Build time-weighted intervals clipped to [windowStartDay, nowDay + 1]
  const weighted: Array<{ price: number; weight: number }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const nextBoundary = i + 1 < sorted.length ? sorted[i + 1].dayNum : nowDay + 1;
    const segStart = Math.max(cur.dayNum, windowStartDay);
    const segEnd = Math.min(nextBoundary, nowDay + 1);
    const weight = segEnd - segStart;
    if (weight > 0) {
      weighted.push({ price: cur.price, weight });
    }
  }

  // Fallback if all recorded points are >90 days stale with somehow invalid dayNum
  if (!weighted.length) {
    const last = sorted[sorted.length - 1];
    weighted.push({ price: curP > 0 ? curP : last.price, weight: 1 });
  }

  const segPrices = weighted.map((w) => w.price);
  const effectivePrices = curP > 0 ? [...segPrices, curP] : segPrices;
  const min90 = Math.min(...effectivePrices);
  const max90 = Math.max(...effectivePrices);

  // Weighted median
  const byPrice = [...weighted].sort((a, b) => a.price - b.price);
  const totalWeight = byPrice.reduce((acc, x) => acc + x.weight, 0);
  const half = totalWeight / 2;
  let cum = 0;
  let median90 = byPrice[byPrice.length - 1].price;
  for (let i = 0; i < byPrice.length; i++) {
    cum += byPrice[i].weight;
    if (cum > half) {
      median90 = byPrice[i].price;
      break;
    }
    if (cum === half && i + 1 < byPrice.length) {
      median90 = Math.round((byPrice[i].price + byPrice[i + 1].price) / 2);
      break;
    }
    if (cum === half) {
      median90 = byPrice[i].price;
      break;
    }
  }

  const dropRub = curP > 0 && median90 > curP ? median90 - curP : 0;
  const dropPct = dropRub > 0 && median90 > 0 ? Math.round((dropRub * 1000) / median90) / 10 : 0;

  return {
    current_price: curP,
    min_90d: min90,
    max_90d: max90,
    median_90d: median90,
    prev_price: prevPrice,
    history_drop_rub: dropRub,
    history_drop_pct: dropPct,
    points_count: pointsCount,
    is_period_low: curP > 0 && curP <= min90,
  };
}
