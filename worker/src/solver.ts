import { isPassiveServerGpu, isWorkstationGpu, isWorkstationRam } from './builderCatalog';
import { computeBuildBenchmarks } from './benchmarks';
import {
  buildDiagnosticsAndExplanations,
  checkSwapCandidate,
  isCpuGpuPairBalanced,
  minAirflowTierFor,
  minPsuTierFor,
  minRamGbFor,
  minSsdGbFor,
} from './compatibility';
import { calculateBuildDelivery, optimizeCartPlans, resolveCity, type CartPlanOption } from './delivery';
import {
  type AnalyticsMap,
  computeCatalogAnalytics,
  getItemAnalytics,
  withAnalytics,
} from './methodology';
import {
  computePeakPowerW,
  computePowerAndNoiseProfile,
  computeTotalScores,
  requiredPsuWattage,
  type TotalScores,
} from './scoring';
import { matchesItemSpecFilters } from './specFilters';
import {
  UNLIMITED_BUDGET_RUB,
  type BuildMode,
  type BuildSlotCategory,
  type CityPublic,
  type ComponentItem,
  type EvaluatedBuild,
  type PcCategory,
  type UpgradePlan,
  type UpgradeStep,
  type UserRequest,
} from './types';

const PC_CATEGORIES: PcCategory[] = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];
const ALL_SLOT_CATEGORIES: BuildSlotCategory[] = [...PC_CATEGORIES, 'monitor'];

type ParetoItem<T> = [number, number, T];

function paretoPrune<T>(items: ParetoItem<T>[], maxKeep = 12): ParetoItem<T>[] {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const frontier: ParetoItem<T>[] = [];
  let bestQ = -1e9;
  for (const entry of sorted) {
    if (entry[1] > bestQ + 1e-6) {
      frontier.push(entry);
      bestQ = entry[1];
    }
  }
  if (frontier.length > maxKeep) {
    const step = (frontier.length - 1) / (maxKeep - 1);
    const idxs = [...new Set(Array.from({ length: maxKeep }, (_, i) => Math.round(i * step)))].sort((a, b) => a - b);
    return idxs.map((i) => frontier[i]);
  }
  return frontier;
}

function dualFrontier<T>(
  items: T[],
  priceFn: (x: T) => number,
  benefitFn: (x: T) => number,
  scoreFn: (x: T) => number,
  keyFn: (x: T) => string,
  maxPerBranch = 2
): ParetoItem<T>[] {
  const byBen = paretoPrune(
    items.map((x): ParetoItem<T> => [priceFn(x), benefitFn(x), x]),
    maxPerBranch
  );
  const bySc = paretoPrune(
    items.map((x): ParetoItem<T> => [priceFn(x), scoreFn(x), x]),
    maxPerBranch
  );
  const bestByKey = new Map<string, ParetoItem<T>>();
  for (const entry of [...byBen, ...bySc]) {
    const k = keyFn(entry[2]);
    if (!bestByKey.has(k)) bestByKey.set(k, entry);
  }
  return [...bestByKey.values()].sort((a, b) => a[0] - b[0]);
}

function mergePareto(
  left: ParetoItem<Record<string, ComponentItem>>[],
  right: ParetoItem<ComponentItem>[],
  rightKey: string,
  maxPrice: number,
  maxKeep = 18
): ParetoItem<Record<string, ComponentItem>>[] {
  const merged: ParetoItem<Record<string, ComponentItem>>[] = [];
  for (const [p1, q1, d1] of left) {
    for (const [p2, q2, item] of right) {
      const totalP = p1 + p2;
      if (totalP <= maxPrice) {
        merged.push([totalP, q1 + q2, { ...d1, [rightKey]: item }]);
      }
    }
  }
  return paretoPrune(merged, maxKeep);
}

function buildDelivery(parts: Record<string, ComponentItem | null>, cityMeta: CityPublic) {
  const items = Object.values(parts)
    .filter((p): p is ComponentItem => p !== null)
    .map((p) => ({ store_id: p.store_id, store_name: p.store, category: p.category, specs: p.specs }));
  return calculateBuildDelivery(items, cityMeta);
}

function buildStoreSummary(parts: Record<string, ComponentItem | null>) {
  const byStore = new Map<string, { store_id: string; store_name: string; count: number; subtotal: number }>();
  let multiSavings = 0;
  let oldestVerified = 0;
  for (const p of Object.values(parts)) {
    if (!p) continue;
    const sid = p.store_id || 'unknown';
    const entry = byStore.get(sid) ?? { store_id: sid, store_name: p.store, count: 0, subtotal: 0 };
    entry.count += 1;
    entry.subtotal += p.price;
    byStore.set(sid, entry);
    if (p.offers.length >= 2) {
      const maxP = Math.max(...p.offers.map((o) => o.price));
      multiSavings += Math.max(0, maxP - p.price);
    }
    if (p.verified_at > 0 && (oldestVerified === 0 || p.verified_at < oldestVerified)) {
      oldestVerified = p.verified_at;
    }
  }
  const storesUsed = [...byStore.values()].sort((a, b) => b.subtotal - a.subtotal);
  return { stores_used: storesUsed, store_count: storesUsed.length, multi_store_savings: multiSavings, verified_at: oldestVerified };
}

function filterPinned(
  catalog: Record<PcCategory, ComponentItem[]>,
  allMap: Map<string, ComponentItem>,
  cat: PcCategory,
  req: UserRequest
): ComponentItem[] {
  const pinId = req.pinned_ids[cat];
  if (pinId) {
    const comp = allMap.get(pinId);
    return comp && comp.category === cat && comp.in_stock ? [comp] : [];
  }
  return (catalog[cat] || []).filter((item) => !item.is_trap);
}

function buildAnalyticsMapWithExtras(
  catalog: Record<PcCategory, ComponentItem[]>,
  extraItems: Array<ComponentItem | null | undefined>
): AnalyticsMap {
  const merged = {} as Record<PcCategory, ComponentItem[]>;
  for (const cat of PC_CATEGORIES) {
    const list = [...(catalog[cat] || [])];
    const seen = new Set(list.map((x) => x.id));
    for (const ex of extraItems) {
      if (ex && ex.category === cat && !seen.has(ex.id)) {
        list.push(ex);
        seen.add(ex.id);
      }
    }
    merged[cat] = list;
  }
  return computeCatalogAnalytics(merged);
}

function scoreMonitorForRequest(m: ComponentItem, req: UserRequest, mode: BuildMode): number {
  const s = m.specs || {};
  const diag = Number(s.diagonal_in ?? 24);
  const hz = Number(s.refresh_hz ?? 60);
  const panel = String(s.panel_type || '').toUpperCase();
  const resTier = String(s.res_tier || '');
  const resp = Number(s.response_ms ?? 5);
  const bright = Number(s.brightness_nits ?? 250);

  let fit = 50;
  if (req.profile === 'gaming' || req.profile === 'all_round') {
    if (req.resolution === '4k') {
      if (resTier === '4K UHD') fit += 28;
      else if (resTier === '2.5K / QHD' || resTier === 'UltraWide QHD') fit += 10;
      else if (resTier === 'Full HD') fit -= 12;
    } else if (req.resolution === '1440p') {
      if (resTier === '2.5K / QHD' || resTier === 'UltraWide QHD') fit += 26;
      else if (resTier === '4K UHD') fit += 14;
      else if (resTier === 'Full HD') fit -= 4;
    } else {
      if (resTier === 'Full HD') fit += 18;
      else if (resTier === '2.5K / QHD') fit += 14;
      else if (resTier === '4K UHD') fit += 6;
    }
    if (hz >= req.target_hz) fit += 16 + Math.min(4, (hz - req.target_hz) / 30);
    else if (hz >= 120) fit += 8;
    else fit -= req.target_hz >= 144 ? 12 : 4;
    if (resp <= 1.5) fit += 5;
  } else if (req.profile === 'workstation' || req.profile === 'local_ai') {
    if (resTier === '4K UHD') fit += 24;
    else if (resTier === '2.5K / QHD' || resTier === 'UltraWide QHD') fit += 20;
    else if (resTier === 'Full HD') fit -= 6;
    if (hz >= 100) fit += 6;
    if (s.has_usbc) fit += 8;
  } else {
    if (resTier === 'Full HD' || resTier === '2.5K / QHD') fit += 14;
    if (s.has_usbc) fit += 6;
  }

  if (panel.includes('OLED')) fit += 18;
  else if (panel.includes('MINI')) fit += 14;
  else if (panel.includes('IPS')) fit += 10;
  else if (panel.includes('VA')) fit += 4;
  else if (panel.includes('TN')) fit -= 16;

  if (s.has_dp) fit += 4;
  if (s.has_sync) fit += 4;
  if (diag >= 27 && resTier === 'Full HD') fit -= 18;
  if (diag >= 23.5 && diag <= 32) fit += 5;
  if (bright >= 300) fit += 3;

  const overall = Number(m.overall_score || 50);
  const valIdx = Number(m.value_index || 50);
  if (mode === 'max_perf') {
    return fit * 0.65 + overall * 0.35 + Math.min(12, Math.log10(Math.max(1000, m.price)) * 2);
  }
  if (mode === 'quiet_upgrade') {
    return (
      fit * 0.55 +
      overall * 0.25 +
      (s.has_dp ? 6 : 0) +
      (s.has_sync ? 6 : 0) +
      (s.has_usbc ? 5 : 0) +
      (panel.includes('IPS') || panel.includes('OLED') ? 8 : 0)
    );
  }
  return fit * 0.5 + valIdx * 0.3 + overall * 0.2;
}

function pickBestMonitor(
  monitors: ComponentItem[],
  maxPrice: number,
  req: UserRequest,
  mode: BuildMode
): ComponentItem {
  const affordable = monitors.filter((m) => m.price <= maxPrice);
  const pool = affordable.length ? affordable : [monitors[0]];
  let best = pool[0];
  let bestScore = -Infinity;
  for (const m of pool) {
    const sc = scoreMonitorForRequest(m, req, mode);
    if (sc > bestScore || (sc === bestScore && m.price < best.price)) {
      bestScore = sc;
      best = m;
    }
  }
  return best;
}

function buildUpgradePlan(
  parts: Record<PcCategory, ComponentItem | null> & { monitor?: ComponentItem | null },
  req: UserRequest,
  catalog: Record<PcCategory, ComponentItem[]>,
  analyticsMap: AnalyticsMap
): UpgradePlan {
  const cpu = parts.cpu;
  const gpu = parts.gpu;
  const mobo = parts.mobo;
  const ram = parts.ram;
  const ssd = parts.ssd;
  const psu = parts.psu;
  const cooler = parts.cooler;
  const pcCase = parts.case;

  const bestMoboOfferTitle =
    mobo?.offers
      ?.slice()
      .sort((a, b) => a.price - b.price)[0]
      ?.raw_title ||
    mobo?.name ||
    '';
  const rawRamSlotsMatch = /(\d)\s*[xх×]\s*DDR/i.exec(bestMoboOfferTitle);
  const rawM2SlotsMatch = /(\d)\s*[xх×]\s*M\.2/i.exec(bestMoboOfferTitle);
  const strengths: string[] = [];
  const socket = String(mobo?.specs.socket || cpu?.specs.socket || '');
  const ramType = String(mobo?.specs.ram_type || ram?.specs.ram_type || 'DDR5');
  const ramSlots = rawRamSlotsMatch ? Math.max(1, Number(rawRamSlotsMatch[1])) : Number(mobo?.specs.ram_slots ?? 2);
  const m2Slots = rawM2SlotsMatch ? Math.max(1, Number(rawM2SlotsMatch[1])) : Number(mobo?.specs.m2_slots ?? 1);
  const psuW = Number(psu?.specs.wattage ?? 600);
  const peakW = cpu ? computePeakPowerW(cpu, gpu) : 250;
  const psuHeadroom = Math.max(0, psuW - peakW);
  const maxGpuLen = Number(pcCase?.specs.max_gpu_length_mm ?? 340);

  if (socket === 'AM5') {
    strengths.push('Актуальный сокет AM5 с поддержкой будущих поколений Ryzen и X3D');
  } else if (socket === 'LGA1851') {
    strengths.push('Платформа LGA1851 с DDR5 и интерфейсом PCIe 5.0');
  } else if (socket === 'LGA1700') {
    strengths.push('Сокет LGA1700 позволяет перейти на старшие 14-20-ядерные Core i7/i9');
  } else if (socket) {
    strengths.push(`Базовая платформа ${socket} (${ramType})`);
  }

  if (ramSlots >= 4) {
    strengths.push(`${ramType} с 4 слотами памяти на материнской плате`);
  }
  if (m2Slots >= 2) {
    strengths.push(`${m2Slots} слота M.2 для быстрого добавления второго SSD`);
  }
  if (psuHeadroom >= 180) {
    strengths.push(`БП ${psuW} Вт (запас +${psuHeadroom} Вт${psu?.specs.has_12vhpwr ? ', разъём 12VHPWR' : ''})`);
  }
  if (maxGpuLen >= 340) {
    strengths.push(`Корпус вмещает видеокарты длиной до ${maxGpuLen} мм`);
  }

  const steps: UpgradeStep[] = [];
  const scoreOf = (item: ComponentItem | null | undefined) => (item ? getItemAnalytics(item, analyticsMap).score : 0);

  // 1. GPU upgrade path (discrete upgrade or adding dGPU onto integrated graphics)
  const curGpuScore = scoreOf(gpu);
  const curGpuVram = gpu ? Number(gpu.specs.vram_gb ?? 8) : 0;
  const gpuPool = (catalog.gpu || []).filter((g) => {
    if (g.is_trap || !g.in_stock || (gpu && g.id === gpu.id)) return false;
    if (isPassiveServerGpu(g)) return false;
    if (req.profile !== 'local_ai' && req.profile !== 'workstation' && isWorkstationGpu(g)) return false;
    if (Number(g.specs.length_mm ?? 0) > maxGpuLen) return false;
    if (cpu && computePeakPowerW(cpu, g) > psuW * 0.9) return false;
    if (gpu && Number(g.specs.vram_gb ?? 8) < curGpuVram) return false;
    const gScore = scoreOf(g);
    return gpu ? gScore >= curGpuScore + 10 : gScore >= 32;
  });
  if (gpuPool.length) {
    const sortedGpus = [...gpuPool].sort((a, b) => scoreOf(b) - scoreOf(a) || a.price - b.price);
    const targetGpu = sortedGpus[0];
    const targetScore = scoreOf(targetGpu);
    const gainText = gpu
      ? `+${Math.max(10, Math.round(targetScore - curGpuScore))} б. GPU`
      : 'До 4-6× FPS в 3D';
    steps.push({
      priority: steps.length + 1,
      category: 'gpu',
      label: gpu ? 'Видеокарта' : 'Дискретная видеокарта',
      current_name: gpu ? gpu.name : 'Встроенная графика CPU',
      target_name: targetGpu.name,
      target_id: targetGpu.id,
      target_price: targetGpu.price,
      gain_label: gainText,
      reason: `Помещается в корпус (${Number(targetGpu.specs.length_mm ?? 0)}/${maxGpuLen} мм) и укладывается в запас текущего БП ${psuW} Вт.`,
    });
  }

  // 2. CPU upgrade path within the same motherboard socket and VRM tier
  if (cpu && mobo) {
    const curCpuScore = scoreOf(cpu);
    const moboVrm = Number(mobo.specs.vrm_tier ?? 2);
    const coolerTdp = Number(cooler?.specs.tdp_rating ?? 150);
    const cpuPool = (catalog.cpu || []).filter((c) => {
      if (c.is_trap || !c.in_stock || c.id === cpu.id) return false;
      if (String(c.specs.socket || '') !== socket) return false;
      if (Number(c.specs.required_vrm_tier ?? 2) > moboVrm) return false;
      return scoreOf(c) >= curCpuScore + 8;
    });
    if (cpuPool.length) {
      const coolerSafe = cpuPool.filter((c) => Number(c.specs.pl2_tdp ?? 88) <= Math.round(coolerTdp * 0.95));
      const candidates = (coolerSafe.length ? coolerSafe : cpuPool).sort((a, b) => scoreOf(b) - scoreOf(a) || a.price - b.price);
      const targetCpu = candidates[0];
      const needStrongerCooler = Number(targetCpu.specs.pl2_tdp ?? 88) > coolerTdp * 0.95;
      steps.push({
        priority: steps.length + 1,
        category: 'cpu',
        label: 'Процессор',
        current_name: cpu.name,
        target_name: targetCpu.name,
        target_id: targetCpu.id,
        target_price: targetCpu.price,
        gain_label: `+${Math.max(8, Math.round(scoreOf(targetCpu) - curCpuScore))} б. CPU`,
        reason: needStrongerCooler
          ? `Устанавливается в текущую плату (${socket}, VRM ур. ${moboVrm}); для раскрытия рекомендуется обновить кулер.`
          : `Прямая замена в сокет ${socket}: текущий VRM (ур. ${moboVrm}) и кулер (${coolerTdp} Вт) справляются без переделок.`,
      });
    }
  }

  // 3. RAM expansion path when starting below 32 GB (or 64 GB for AI/workstation)
  const curRamGb = Number(ram?.specs.gb ?? 16);
  const wantUpgRamGb = curRamGb < 32 ? 32 : (req.profile === 'local_ai' || req.profile === 'workstation') && curRamGb < 64 ? 64 : 0;
  if (ram && wantUpgRamGb > curRamGb) {
    const ramPool = (catalog.ram || []).filter((r) => {
      if (r.is_trap || !r.in_stock) return false;
      if (String(r.specs.ram_type || '') !== ramType) return false;
      if (Number(r.specs.gb ?? 0) < wantUpgRamGb) return false;
      return Number(r.specs.sticks ?? 2) <= ramSlots;
    });
    if (ramPool.length) {
      const targetRam = [...ramPool].sort(
        (a, b) =>
          (Number(a.specs.gb ?? 0) === wantUpgRamGb ? 0 : 1) - (Number(b.specs.gb ?? 0) === wantUpgRamGb ? 0 : 1) ||
          getItemAnalytics(b, analyticsMap).benefit - getItemAnalytics(a, analyticsMap).benefit ||
          a.price - b.price
      )[0];
      steps.push({
        priority: steps.length + 1,
        category: 'ram',
        label: 'Оперативная память',
        current_name: `${curRamGb} ГБ (${ram.name})`,
        target_name: targetRam.name,
        target_id: targetRam.id,
        target_price: targetRam.price,
        gain_label: `${curRamGb} -> ${Number(targetRam.specs.gb ?? wantUpgRamGb)} ГБ`,
        reason:
          ramSlots >= 4 && Number(ram.specs.sticks ?? 2) <= 2 && wantUpgRamGb === curRamGb * 2
            ? 'Можно докупить второй комплект в свободные слоты или заменить на объёмный 2-канальный кит.'
            : 'Снимает упор по объёму памяти в тяжёлых проектах и современных играх.',
      });
    }
  }

  // 4. Storage upgrade path (second M.2 slot or larger NVMe)
  const curSsdGb = Number(ssd?.specs.gb ?? 500);
  const wantSsdGb = curSsdGb < 1000 ? 1000 : m2Slots >= 2 && curSsdGb < 2000 ? 2000 : 0;
  if (ssd && wantSsdGb > curSsdGb) {
    const ssdPool = (catalog.ssd || []).filter((s) => !s.is_trap && s.in_stock && Number(s.specs.gb ?? 0) >= wantSsdGb);
    if (ssdPool.length) {
      const targetSsd = [...ssdPool].sort(
        (a, b) =>
          (Number(a.specs.gb ?? 0) === wantSsdGb ? 0 : 1) - (Number(b.specs.gb ?? 0) === wantSsdGb ? 0 : 1) ||
          getItemAnalytics(b, analyticsMap).benefit - getItemAnalytics(a, analyticsMap).benefit ||
          a.price - b.price
      )[0];
      steps.push({
        priority: steps.length + 1,
        category: 'ssd',
        label: 'Накопитель SSD',
        current_name: `${curSsdGb} ГБ (${ssd.name})`,
        target_name: targetSsd.name,
        target_id: targetSsd.id,
        target_price: targetSsd.price,
        gain_label: m2Slots >= 2 ? `+${Number(targetSsd.specs.gb ?? wantSsdGb)} ГБ (2-й M.2)` : `Объём ${Number(targetSsd.specs.gb ?? wantSsdGb)} ГБ`,
        reason:
          m2Slots >= 2
            ? 'На плате есть свободный слот M.2: добавляется вторым диском без переустановки системы.'
            : 'Позволяет держать больше игр, моделей и рабочих проектов на быстром NVMe.',
      });
    }
  }

  const toAccusativeTarget = (label: string): string => {
    const low = label.toLowerCase();
    if (low === 'видеокарта') return 'видеокарту';
    if (low === 'дискретная видеокарта') return 'дискретную видеокарту';
    if (low === 'оперативная память') return 'оперативную память';
    return low;
  };
  const topTargets = steps.slice(0, 2).map((s) => toAccusativeTarget(s.label)).join(' и ');
  const summary = steps.length
    ? `Платформа ${socket} с БП ${psuW} Вт уже готова к росту: для выхода на следующий уровень достаточно обновить ${topTargets}.`
    : `Сборка на базе ${socket} и БП ${psuW} Вт уже близка к потолку текущей платформы и сбалансирована на годы вперёд.`;

  return {
    summary,
    platform_strengths: strengths.slice(0, 4),
    steps: steps.slice(0, 4),
  };
}

function assembleEvaluatedBuild(
  mode: BuildMode,
  title: string,
  subtitle: string,
  parts: Record<PcCategory, ComponentItem | null> & { monitor?: ComponentItem | null },
  totalPrice: number,
  scores: TotalScores,
  req: UserRequest,
  cityMeta: CityPublic,
  analyticsMap: AnalyticsMap,
  opts?: { monitorStoreFallback?: boolean }
): EvaluatedBuild & { cart_plans: CartPlanOption[] } {
  const enrichedParts: Record<PcCategory, ComponentItem | null> & { monitor?: ComponentItem | null } = {
    cpu: null,
    gpu: null,
    mobo: null,
    ram: null,
    ssd: null,
    psu: null,
    cooler: null,
    case: null,
  };
  for (const cat of PC_CATEGORIES) {
    const p = parts[cat];
    enrichedParts[cat] = p ? withAnalytics(p, analyticsMap) : null;
  }
  if (parts.monitor) {
    enrichedParts.monitor = withAnalytics(parts.monitor, analyticsMap);
  }

  const [diag, explanations, partReasons] = buildDiagnosticsAndExplanations(enrichedParts, scores, req, analyticsMap, opts);
  const delivery = buildDelivery(enrichedParts, cityMeta);
  const powerProfile = computePowerAndNoiseProfile(enrichedParts);
  const effTotal = totalPrice + (req.include_delivery ? delivery.total_cost : 0);

  const planInputs = ALL_SLOT_CATEGORIES.filter((c) => Boolean(enrichedParts[c])).map((c) => ({
    key: c,
    part: enrichedParts[c]!,
  }));
  const cartPlans = optimizeCartPlans(planInputs, cityMeta);

  return {
    mode,
    mode_title: title,
    mode_subtitle: subtitle,
    parts: enrichedParts,
    total_price: totalPrice,
    budget_diff: req.budget_unlimited ? 0 : req.budget - effTotal,
    performance_score: Math.round(scores.p_total * 10) / 10,
    core_score: Math.round(scores.p_core * 10) / 10,
    value_score: Math.round(scores.value_score * 10) / 10,
    reliability_score: Math.round(scores.q_rel * 10) / 10,
    upgradability_score: Math.round(scores.q_upg * 10) / 10,
    part_scores: {
      cpu: Math.round(scores.s_cpu * 10) / 10,
      gpu: Math.round(scores.s_gpu * 10) / 10,
      ram: Math.round(scores.s_ram * 10) / 10,
      ssd: Math.round(scores.s_ssd * 10) / 10,
    },
    diagnostics: diag,
    explanations,
    part_reasons: partReasons,
    store_summary: buildStoreSummary(enrichedParts),
    delivery,
    power_profile: powerProfile,
    benchmarks: computeBuildBenchmarks(enrichedParts, req),
    cart_plans: cartPlans,
  };
}

export function solvePcBuilds(
  catalog: Record<PcCategory, ComponentItem[]>,
  allMap: Map<string, ComponentItem>,
  req: UserRequest,
  lastSync: Record<string, unknown> | null,
  monitors: ComponentItem[] = [],
  opts?: { monitorStoreFallback?: boolean }
): Record<string, unknown> {
  const t0 = Date.now();
  const cityMeta = resolveCity(req.city);
  const estShipReserve = req.include_delivery ? Number(cityMeta.delivery_estimate.estimated_cost_1_store || 0) : 0;
  const partsBudget = req.budget_unlimited ? UNLIMITED_BUDGET_RUB : Math.max(0, req.budget - estShipReserve);

  let eligibleMonitors: ComponentItem[] = [];
  if (req.include_monitor) {
    if (req.pinned_ids.monitor) {
      const pinMon =
        allMap.get(req.pinned_ids.monitor) ||
        (!opts?.monitorStoreFallback ? monitors.find((m) => m.id === req.pinned_ids.monitor) : undefined);
      if (!pinMon || pinMon.category !== 'monitor' || !pinMon.in_stock || pinMon.price <= 0) {
        return {
          ok: false,
          code: 'PINNED_UNAVAILABLE_IN_STORE',
          error: 'Закреплённый монитор отсутствует в наличии в выбранных магазинах.',
          builds: {},
          meta: { city: cityMeta, solve_ms: Date.now() - t0, cache_hit: false, pairs_checked: 0, imbalanced_rejected: 0, builds_evaluated: 0 },
        };
      }
      eligibleMonitors = [pinMon];
    } else {
      eligibleMonitors = monitors
        .filter((m) => !m.is_trap && m.in_stock && m.price > 0 && matchesItemSpecFilters(m, req.spec_filters?.monitor))
        .sort((a, b) => a.price - b.price);
    }
    if (!eligibleMonitors.length) {
      return {
        ok: false,
        error: 'Не найдено подходящих мониторов в наличии по заданным фильтрам. Попробуйте ослабить характеристики монитора или отключить опцию монитора.',
        builds: {},
        meta: { city: cityMeta, solve_ms: Date.now() - t0, cache_hit: false, pairs_checked: 0, imbalanced_rejected: 0, builds_evaluated: 0 },
      };
    }
  }

  const pinnedItems = Object.values(req.pinned_ids)
    .map((id) => allMap.get(id))
    .filter((x): x is ComponentItem => Boolean(x));
  const analyticsMap = buildAnalyticsMapWithExtras(catalog, pinnedItems);

  // K05: Fail explicitly if any pinned PC slot is missing from store_filter instead of silent substitution
  if (req.store_filter && req.store_filter !== 'all') {
    const missingPinned = PC_CATEGORIES.filter((cat) => {
      const pid = req.pinned_ids[cat];
      if (!pid) return false;
      const comp = allMap.get(pid);
      return !comp || comp.category !== cat || !comp.in_stock;
    }).map((cat) => `${cat}:${req.pinned_ids[cat]}`);
    if (missingPinned.length > 0) {
      return {
        ok: false,
        code: 'PINNED_UNAVAILABLE_IN_STORE',
        unavailable_pinned: missingPinned,
        error: `Закреплённые комплектующие (${missingPinned.join(', ')}) недоступны в выбранном магазине`,
        builds: {},
        meta: {
          city: cityMeta,
          solve_ms: Date.now() - t0,
          cache_hit: false,
          pairs_checked: 0,
          imbalanced_rejected: 0,
          builds_evaluated: 0,
        },
      };
    }
  }

  const filterWithSpecs = (cat: PcCategory) => {
    const base = filterPinned(catalog, allMap, cat, req);
    if (req.pinned_ids[cat]) return base;
    const cf = req.spec_filters?.[cat];
    return cf ? base.filter((item) => matchesItemSpecFilters(item, cf)) : base;
  };

  let cpus = filterWithSpecs('cpu');
  let gpusRaw = filterWithSpecs('gpu');
  let mobos = filterWithSpecs('mobo');
  let rams = filterWithSpecs('ram');
  const ssds = filterWithSpecs('ssd');
  let psus = filterWithSpecs('psu');
  let coolers = filterWithSpecs('cooler');
  let cases = filterWithSpecs('case');

  const hasGpuSpecFilters = Boolean(req.spec_filters?.gpu && Object.keys(req.spec_filters.gpu).length > 0);
  if (!req.pinned_ids.gpu) {
    gpusRaw = gpusRaw.filter((g) => !isPassiveServerGpu(g));
    if (!hasGpuSpecFilters && req.profile !== 'local_ai' && req.profile !== 'workstation') {
      const consumerGpus = gpusRaw.filter((g) => !isWorkstationGpu(g));
      if (consumerGpus.length) gpusRaw = consumerGpus;
    }
  }
  const hasRamSpecFilters = Boolean(req.spec_filters?.ram && Object.keys(req.spec_filters.ram).length > 0);
  if (!req.pinned_ids.ram && !hasRamSpecFilters && req.min_ram_gb < 96 && req.profile !== 'local_ai' && req.profile !== 'workstation') {
    const standardRams = rams.filter((r) => !isWorkstationRam(r));
    if (standardRams.length) rams = standardRams;
  }

  if (req.cpu_brand !== 'any' && !req.pinned_ids.cpu) {
    cpus = cpus.filter((c) => c.brand.toLowerCase() === req.cpu_brand);
  }
  if (req.gpu_brand !== 'any' && !req.pinned_ids.gpu) {
    gpusRaw = gpusRaw.filter((g) => String(g.specs.vendor || '').toLowerCase() === req.gpu_brand);
  }
  if (req.ram_type_pref !== 'any') {
    const want = req.ram_type_pref.toUpperCase();
    const pinnedCpu = cpus[0];
    const skipAutoMismatch =
      Boolean(req.auto_budget && req.pinned_ids.cpu && pinnedCpu) &&
      !mobos.some(
        (m) =>
          m.specs.socket === String(pinnedCpu.specs.socket || '') &&
          String(m.specs.ram_type || '').toUpperCase() === want
      );
    if (!skipAutoMismatch) {
      if (!req.pinned_ids.mobo) mobos = mobos.filter((m) => String(m.specs.ram_type || '').toUpperCase() === want);
      if (!req.pinned_ids.ram) rams = rams.filter((r) => String(r.specs.ram_type || '').toUpperCase() === want);
    }
  }
  if (req.form_factor_pref === 'matx') {
    if (!req.pinned_ids.mobo) mobos = mobos.filter((m) => m.specs.form_factor === 'mATX');
    if (!req.pinned_ids.case) {
      const mCases = cases.filter((cs) => {
        const ffs = Array.isArray(cs.specs.supported_form_factors) ? cs.specs.supported_form_factors : [];
        const ln = cs.name.toLowerCase();
        return !ffs.includes('ATX') || ln.includes('mini') || ln.includes('matx');
      });
      if (mCases.length) cases = mCases;
    }
  } else if (req.form_factor_pref === 'atx') {
    if (!req.pinned_ids.mobo) mobos = mobos.filter((m) => m.specs.form_factor === 'ATX');
    if (!req.pinned_ids.case) {
      cases = cases.filter((cs) => Array.isArray(cs.specs.supported_form_factors) && cs.specs.supported_form_factors.includes('ATX'));
    }
  }
  if (req.cooler_pref === 'air' && !req.pinned_ids.cooler) coolers = coolers.filter((cl) => Number(cl.specs.radiator_mm ?? 0) === 0);
  else if (req.cooler_pref === 'aio' && !req.pinned_ids.cooler) coolers = coolers.filter((cl) => Number(cl.specs.radiator_mm ?? 0) > 0);

  if (req.profile === 'office' && req.office_focus === 'upgradeable' && !req.pinned_ids.psu) {
    const upgPsus = psus.filter((p) => Number(p.specs.wattage ?? 0) >= 650 && Number(p.specs.psu_tier ?? 1) >= 3);
    if (upgPsus.length) psus = upgPsus;
  }

  const gpuCandidates: Array<ComponentItem | null> = [...gpusRaw];
  if (req.profile === 'office' && !req.pinned_ids.gpu && req.gpu_brand === 'any' && !hasGpuSpecFilters) {
    gpuCandidates.unshift(null);
  }

  let totalPairsChecked = 0;
  let rejectedImbalancedPairs = 0;
  let feasibleBuildsEvaluated = 0;

  // Keep full non-trap CPU and GPU pools so every balanced ±25% & high-Z pair is evaluated
  const prunedGpus = gpuCandidates;
  const prunedCpus = cpus;

  type BestEntry = [number, Record<PcCategory, ComponentItem | null>, number, TotalScores];
  type CoreSolveResult = {
    bestValue: BestEntry | null;
    bestMaxPerf: BestEntry | null;
    bestQuietUpg: BestEntry | null;
    cheapestPrice: number | null;
  };
  const allowImbalancedPinned = Boolean(req.pinned_ids.cpu && req.pinned_ids.gpu);

  const runCoreSolve = (pcBudgetLimit: number, activeReq: UserRequest): CoreSolveResult => {
    const reqSsdGb = minSsdGbFor(activeReq);
    const validSsds = ssds.filter((s) => Number(s.specs.gb ?? 0) >= reqSsdGb);
    const ssdPool = validSsds.length || activeReq.spec_filters?.ssd?.gb ? validSsds : ssds;
    const minPriceOf = (arr: ComponentItem[]) => (arr.length ? Math.min(...arr.map((x) => x.price)) : 0);
    const minSupportFloor =
      minPriceOf(mobos) + minPriceOf(rams) + minPriceOf(ssdPool) + minPriceOf(psus) + minPriceOf(coolers) + minPriceOf(cases);
    const ssdFrontier = dualFrontier(
      ssdPool,
      (s) => s.price,
      (s) => getItemAnalytics(s, analyticsMap).benefit,
      (s) => getItemAnalytics(s, analyticsMap).score,
      (s) => s.id,
      2
    );

    const ccCache = new Map<string, ParetoItem<[ComponentItem, ComponentItem]>[]>();
    const psuCache = new Map<string, ParetoItem<ComponentItem>[]>();
    const ramCache = new Map<string, ParetoItem<ComponentItem>[]>();
    const minRamSticks = activeReq.spec_filters?.ram?.sticks ? 1 : 2;
    const maxValueRamGb = activeReq.profile === 'local_ai' || activeReq.profile === 'workstation' ? 64 : 32;

    let bestValue: BestEntry | null = null;
    let bestMaxPerf: BestEntry | null = null;
    let bestQuietUpg: BestEntry | null = null;
    let fallbackValue: BestEntry | null = null;
    let fallbackQuietUpg: BestEntry | null = null;
    let cheapestPrice: number | null = null;
    const moboSsdCache = new Map<string, ParetoItem<Record<string, ComponentItem>>[]>();
    const supportCache = new Map<string, ParetoItem<Record<string, ComponentItem>>[]>();

    for (const cpu of prunedCpus) {
      const cpuSocket = String(cpu.specs.socket || '');
      const cpuReqVrm = Number(cpu.specs.required_vrm_tier ?? 2);
      const cpuPl2 = Number(cpu.specs.pl2_tdp ?? 88);
      const minCoolTdp = Math.trunc(cpuPl2 * 1.2);

      const compatCoolers = coolers.filter(
        (cl) => Array.isArray(cl.specs.supported_sockets) && cl.specs.supported_sockets.includes(cpuSocket) && Number(cl.specs.tdp_rating ?? 0) >= minCoolTdp
      );
      if (!compatCoolers.length) continue;

      for (const gpu of prunedGpus) {
        totalPairsChecked += 1;
        const corePrice = cpu.price + (gpu ? gpu.price : 0);
        if (corePrice + minSupportFloor > pcBudgetLimit) continue;

        const [balanced] = isCpuGpuPairBalanced(cpu, gpu, activeReq, analyticsMap);
        if (!balanced && !allowImbalancedPinned) {
          rejectedImbalancedPairs += 1;
          continue;
        }

        const remBudget = pcBudgetLimit - corePrice;
        const needPcie4 =
          activeReq.profile === 'local_ai' || (gpu !== null && Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4);

        const compatMobos = mobos.filter(
          (m) =>
            m.specs.socket === cpuSocket &&
            Number(m.specs.vrm_tier ?? 1) >= cpuReqVrm &&
            (!needPcie4 || Number(m.specs.pcie_gen ?? 3) >= 4) &&
            (!activeReq.need_wifi || Boolean(m.specs.has_wifi))
        );
        if (!compatMobos.length) continue;

        const minPsuW = requiredPsuWattage(cpu, gpu);
        const minPsuT = minPsuTierFor(activeReq.budget, gpu);
        const gpuNeeds12v = Boolean(gpu && gpu.specs.needs_12vhpwr && Number(gpu.specs.tdp ?? 0) >= 280);
        const psuKey = `${minPsuW}|${minPsuT}|${gpuNeeds12v}`;
        if (!psuCache.has(psuKey)) {
          let compatPsus = psus.filter(
            (p) => Number(p.specs.psu_tier ?? 1) >= Math.max(2, minPsuT) && Number(p.specs.wattage ?? 0) >= minPsuW && (!gpuNeeds12v || Boolean(p.specs.has_12vhpwr))
          );
          if (!compatPsus.length) {
            compatPsus = psus.filter((p) => Number(p.specs.psu_tier ?? 1) >= 2 && Number(p.specs.wattage ?? 0) >= minPsuW);
          }
          if (!compatPsus.length && activeReq.pinned_ids.gpu) {
            const maxW = Math.max(0, ...psus.map((p) => Number(p.specs.wattage ?? 0)));
            compatPsus = psus.filter((p) => Number(p.specs.psu_tier ?? 1) >= 4 && Number(p.specs.wattage ?? 0) >= maxW - 200);
          }
          psuCache.set(
            psuKey,
            compatPsus.length
              ? dualFrontier(
                  compatPsus,
                  (p) => p.price,
                  (p) => getItemAnalytics(p, analyticsMap).benefit,
                  (p) =>
                    getItemAnalytics(p, analyticsMap).score +
                    (p.specs.has_12vhpwr ? 6 : 0) +
                    Math.min(8, Math.max(0, (Number(p.specs.wattage ?? 600) - minPsuW) / 40)),
                  (p) => p.id,
                  3
                )
              : []
          );
        }
        const psuFrontier = psuCache.get(psuKey)!;
        if (!psuFrontier.length) continue;

        const gpuLen = gpu ? Number(gpu.specs.length_mm ?? 0) : 0;
        const reqAir = minAirflowTierFor(cpu, gpu);
        const compatCasesAll = cases.filter(
          (cs) => Number(cs.specs.max_gpu_length_mm ?? 0) >= gpuLen && Number(cs.specs.airflow_tier ?? 1) >= reqAir
        );
        if (!compatCasesAll.length) continue;
        const casesSig = compatCasesAll.map((cs) => cs.id).join(',');

        const moboGroups = new Map<string, { ramType: string; formFactor: string; list: ComponentItem[] }>();
        for (const m of compatMobos) {
          const rt = String(m.specs.ram_type || '');
          const ff = String(m.specs.form_factor || '');
          const k = `${rt}|${ff}`;
          const grp = moboGroups.get(k) ?? { ramType: rt, formFactor: ff, list: [] };
          grp.list.push(m);
          moboGroups.set(k, grp);
        }

        const reqRamGb = minRamGbFor(activeReq, gpu);
        const effectiveValueRamCap =
          activeReq.pinned_ids.ram || activeReq.spec_filters?.ram?.gb ? Number.POSITIVE_INFINITY : Math.max(reqRamGb, maxValueRamGb);
        for (const { ramType, formFactor, list: mList } of moboGroups.values()) {
          const ramKey = `${ramType}|${reqRamGb}|${effectiveValueRamCap}|${minRamSticks}`;
          if (!ramCache.has(ramKey)) {
            const compatRams = rams.filter(
              (r) => r.specs.ram_type === ramType && Number(r.specs.sticks ?? 1) >= minRamSticks && Number(r.specs.gb ?? 0) >= reqRamGb
            );
            const stdRams = compatRams.filter((r) => Number(r.specs.gb ?? 16) <= effectiveValueRamCap);
            const hiRams = compatRams.filter((r) => Number(r.specs.gb ?? 16) > effectiveValueRamCap);
            const stdFrontier = stdRams.length
              ? dualFrontier(
                  stdRams,
                  (r) => r.price,
                  (r) => getItemAnalytics(r, analyticsMap).benefit,
                  (r) => getItemAnalytics(r, analyticsMap).score + Math.min(8, Number(r.specs.gb ?? 16) * 0.25),
                  (r) => r.id,
                  3
                )
              : [];
            const hiFrontier = hiRams.length
              ? dualFrontier(
                  hiRams,
                  (r) => r.price,
                  (r) => getItemAnalytics(r, analyticsMap).benefit,
                  (r) => getItemAnalytics(r, analyticsMap).score + Number(r.specs.gb ?? 16) * 0.5,
                  (r) => r.id,
                  4
                )
              : [];
            const ramMerged = new Map<string, ParetoItem<ComponentItem>>();
            for (const entry of [...stdFrontier, ...hiFrontier]) {
              if (!ramMerged.has(entry[2].id)) ramMerged.set(entry[2].id, entry);
            }
            ramCache.set(ramKey, [...ramMerged.values()].sort((a, b) => a[0] - b[0]));
          }
          const ramFrontier = ramCache.get(ramKey)!;
          if (!ramFrontier.length) continue;

          const ccKey = `${cpuSocket}|${minCoolTdp}|${formFactor}|${casesSig}`;
          if (!ccCache.has(ccKey)) {
            const ffCases = compatCasesAll.filter(
              (cs) => Array.isArray(cs.specs.supported_form_factors) && cs.specs.supported_form_factors.includes(formFactor)
            );
            const ccPairs: Array<[ComponentItem, ComponentItem]> = [];
            for (const cl of compatCoolers) {
              const rad = Number(cl.specs.radiator_mm ?? 0);
              const clH = Number(cl.specs.height_mm ?? 150);
              for (const cs of ffCases) {
                if (rad > 0) {
                  const rads = Array.isArray(cs.specs.supported_radiators) ? cs.specs.supported_radiators : [];
                  if (!rads.includes(rad)) continue;
                } else if (clH > Number(cs.specs.max_cooler_height_mm ?? 150)) {
                  continue;
                }
                ccPairs.push([cl, cs]);
              }
            }
            const combined = dualFrontier(
              ccPairs,
              ([cl, cs]) => cl.price + cs.price,
              ([cl, cs]) =>
                0.55 * getItemAnalytics(cl, analyticsMap).benefit +
                0.45 * getItemAnalytics(cs, analyticsMap).benefit -
                (activeReq.quiet_priority ? Math.max(0, Number(cl.specs.noise_dba ?? 28) - 24) * 1.5 : 0),
              ([cl, cs]) =>
                0.55 * getItemAnalytics(cl, analyticsMap).score +
                0.45 * getItemAnalytics(cs, analyticsMap).score -
                (activeReq.quiet_priority ? Math.max(0, Number(cl.specs.noise_dba ?? 28) - 24) * 2.0 : 0),
              ([cl, cs]) => `${cl.id}|${cs.id}`,
              2
            );
            ccCache.set(ccKey, combined);
          }
          const ccFrontier = ccCache.get(ccKey)!;
          if (!ccFrontier.length) continue;

          const suppKey = `${cpuSocket}|${cpuReqVrm}|${needPcie4}|${ramType}|${formFactor}|${minCoolTdp}|${psuKey}|${casesSig}`;
          if (!supportCache.has(suppKey)) {
            const msKey = `${cpuSocket}|${cpuReqVrm}|${needPcie4}|${ramType}|${formFactor}`;
            if (!moboSsdCache.has(msKey)) {
              const moboFrontier = dualFrontier(
                mList,
                (m) => m.price,
                (m) => getItemAnalytics(m, analyticsMap).benefit,
                (m) =>
                  getItemAnalytics(m, analyticsMap).score +
                  (Number(m.specs.ram_slots ?? 2) >= 4 ? 3 : 0) +
                  (Number(m.specs.m2_slots ?? 1) >= 2 ? 2 : 0),
                (m) => m.id,
                3
              );
              const baseMobos: ParetoItem<Record<string, ComponentItem>>[] = moboFrontier.map(([p, q, m]) => [p, q, { mobo: m }]);
              moboSsdCache.set(msKey, mergePareto(baseMobos, ssdFrontier, 'ssd', pcBudgetLimit, 4));
            }
            const dpMoboSsd = moboSsdCache.get(msKey)!;
            const dpSupport = dpMoboSsd.length ? mergePareto(dpMoboSsd, psuFrontier, 'psu', pcBudgetLimit, 4) : [];
            const finalSupportRaw: ParetoItem<Record<string, ComponentItem>>[] = [];
            for (const [p1, q1, d1] of dpSupport) {
              const psuLen = Number(d1.psu.specs.length_mm ?? 140);
              for (const [p2, q2, [cl, cs]] of ccFrontier) {
                if (p1 + p2 > pcBudgetLimit) continue;
                if (psuLen > Number(cs.specs.max_psu_length_mm ?? 170)) continue;
                finalSupportRaw.push([p1 + p2, q1 + q2, { ...d1, cooler: cl, case: cs }]);
              }
            }
            supportCache.set(suppKey, paretoPrune(finalSupportRaw, 4));
          }
          const finalSupport = supportCache.get(suppKey)!.filter((x) => x[0] <= remBudget);
          if (!finalSupport.length) continue;

          for (const [rp, , ram] of ramFrontier) {
            if (rp > remBudget) continue;
            for (const [sp, , sdict] of finalSupport) {
              const totalPrice = corePrice + rp + sp;
              if (totalPrice > pcBudgetLimit) continue;
              if (Number(ram.specs.sticks ?? 2) > Number(sdict.mobo.specs.ram_slots ?? 4)) continue;

              const parts: Record<PcCategory, ComponentItem | null> = {
                cpu,
                gpu,
                mobo: sdict.mobo,
                ram,
                ssd: sdict.ssd,
                psu: sdict.psu,
                cooler: sdict.cooler,
                case: sdict.case,
              };
              const scores = computeTotalScores(parts, totalPrice, activeReq, analyticsMap);
              feasibleBuildsEvaluated += 1;
              if (cheapestPrice === null || totalPrice < cheapestPrice) cheapestPrice = totalPrice;

              const isBetterScore = (cand: number, entry: BestEntry | null) =>
                !entry || cand > entry[0] + 1e-6 || (Math.abs(cand - entry[0]) <= 1e-6 && totalPrice < entry[2]);

              const ramIsStd = Number(ram.specs.gb ?? 16) <= effectiveValueRamCap;
              if (isBetterScore(scores.p_total, bestMaxPerf)) bestMaxPerf = [scores.p_total, parts, totalPrice, scores];
              if (ramIsStd) {
                if (isBetterScore(scores.value_score, bestValue)) bestValue = [scores.value_score, parts, totalPrice, scores];
                if (isBetterScore(scores.p_quiet_upg, bestQuietUpg)) bestQuietUpg = [scores.p_quiet_upg, parts, totalPrice, scores];
              } else {
                if (isBetterScore(scores.value_score, fallbackValue)) fallbackValue = [scores.value_score, parts, totalPrice, scores];
                if (isBetterScore(scores.p_quiet_upg, fallbackQuietUpg)) fallbackQuietUpg = [scores.p_quiet_upg, parts, totalPrice, scores];
              }
            }
          }
        }
      }
    }

    if (!bestValue) bestValue = fallbackValue || bestMaxPerf;
    if (!bestQuietUpg) bestQuietUpg = fallbackQuietUpg;
    return { bestValue, bestMaxPerf, bestQuietUpg, cheapestPrice };
  };

  const solveScoped = (scopedReq: UserRequest, scopedPartsBudget: number): CoreSolveResult => {
    if (scopedReq.include_monitor && !scopedReq.budget_unlimited) {
      const cheapestMon = eligibleMonitors[0];
      let targetReserve = cheapestMon.price;
      if (!scopedReq.pinned_ids.monitor) {
        const pct = scopedReq.resolution === '4k' ? 0.22 : scopedReq.resolution === '1440p' ? 0.17 : 0.15;
        const cap = scopedReq.resolution === '4k' ? 90000 : scopedReq.resolution === '1440p' ? 50000 : 30000;
        const rawReserve = Math.min(cap, Math.round(scopedPartsBudget * pct));
        const maxReserve = Math.max(cheapestMon.price, Math.min(cap, scopedPartsBudget));
        targetReserve = Math.min(maxReserve, Math.max(cheapestMon.price, rawReserve));
      }
      const firstLimit = Math.max(0, scopedPartsBudget - targetReserve);
      let res = runCoreSolve(firstLimit, scopedReq);
      if ((!res.bestMaxPerf || !res.bestValue) && targetReserve > cheapestMon.price) {
        const fallbackLimit = Math.max(0, scopedPartsBudget - cheapestMon.price);
        res = runCoreSolve(fallbackLimit, scopedReq);
      }
      return res;
    }
    return runCoreSolve(scopedPartsBudget, scopedReq);
  };

  const computeAutoBudgetFromAnchor = (valPcPrice: number): { unlimited: boolean; budget: number } => {
    let monAllowance = 0;
    if (req.include_monitor && eligibleMonitors.length > 0) {
      if (req.pinned_ids.monitor) {
        monAllowance = eligibleMonitors[0].price;
      } else {
        const monPct = req.resolution === '4k' ? 0.22 : req.resolution === '1440p' ? 0.17 : 0.15;
        const monCap = req.resolution === '4k' ? 90000 : req.resolution === '1440p' ? 50000 : 30000;
        monAllowance = Math.max(
          eligibleMonitors[0].price,
          Math.min(monCap, Math.round(valPcPrice * (monPct / (1 - monPct))))
        );
      }
    }
    const headroom = Math.min(25000, Math.max(5000, Math.round(valPcPrice * 0.08)));
    const rawTotal = valPcPrice + monAllowance + estShipReserve + headroom;
    const rounded = Math.max(5000, Math.ceil(rawTotal / 5000) * 5000);
    return rounded > 1_000_000 ? { unlimited: true, budget: UNLIMITED_BUDGET_RUB } : { unlimited: false, budget: rounded };
  };

  let effectiveReq: UserRequest = req;
  let effectivePartsBudget = partsBudget;
  let autoBudgetApplied = false;
  let coreRes: CoreSolveResult;

  if (req.auto_budget && (req.pinned_ids.cpu || req.pinned_ids.gpu) && prunedCpus.length > 0 && prunedGpus.length > 0) {
    const probeEst = Math.max(60000, Math.round((prunedCpus[0].price + (prunedGpus[0]?.price || 0)) * 1.45));
    let probe = runCoreSolve(UNLIMITED_BUDGET_RUB, { ...req, budget: probeEst, budget_unlimited: true });
    if (!probe.bestValue && !probe.bestMaxPerf) {
      probe = runCoreSolve(UNLIMITED_BUDGET_RUB, { ...req, budget: 55000, budget_unlimited: true });
    }
    const anchor = probe.bestValue || probe.bestMaxPerf;
    if (anchor) {
      const target = computeAutoBudgetFromAnchor(anchor[2]);
      autoBudgetApplied = true;
      effectiveReq = { ...req, budget: target.budget, budget_unlimited: target.unlimited };
      effectivePartsBudget = target.unlimited ? UNLIMITED_BUDGET_RUB : Math.max(0, target.budget - estShipReserve);
      coreRes = solveScoped(effectiveReq, effectivePartsBudget);
      if (!coreRes.bestMaxPerf || !coreRes.bestValue) {
        const reProbe = runCoreSolve(UNLIMITED_BUDGET_RUB, { ...effectiveReq, budget_unlimited: true });
        const reAnchor = reProbe.bestValue || reProbe.bestMaxPerf;
        if (reAnchor) {
          const target2 = computeAutoBudgetFromAnchor(reAnchor[2]);
          effectiveReq = { ...req, budget: target2.budget, budget_unlimited: target2.unlimited };
          effectivePartsBudget = target2.unlimited ? UNLIMITED_BUDGET_RUB : Math.max(0, target2.budget - estShipReserve);
          coreRes = solveScoped(effectiveReq, effectivePartsBudget);
        }
        if (!coreRes.bestMaxPerf || !coreRes.bestValue) {
          const fallbackProbe = reAnchor ? reProbe : probe;
          coreRes = fallbackProbe;
          effectiveReq = { ...effectiveReq, budget_unlimited: true, budget: UNLIMITED_BUDGET_RUB };
          effectivePartsBudget = UNLIMITED_BUDGET_RUB;
        }
      }
    } else {
      coreRes = { bestValue: null, bestMaxPerf: null, bestQuietUpg: null, cheapestPrice: null };
    }
  } else {
    coreRes = solveScoped(effectiveReq, effectivePartsBudget);
  }

  const { bestValue, bestMaxPerf, bestQuietUpg } = coreRes;
  const solveMs = Date.now() - t0;

  if (!bestMaxPerf || !bestValue) {
    let minFeasiblePrice: number | null = null;
    let minFeasibleBudget: number | null = null;
    if (!effectiveReq.budget_unlimited) {
      const minProbe = runCoreSolve(UNLIMITED_BUDGET_RUB, { ...effectiveReq, budget_unlimited: true });
      if (minProbe.cheapestPrice !== null) {
        const monMin = effectiveReq.include_monitor && eligibleMonitors.length ? eligibleMonitors[0].price : 0;
        let minExact = minProbe.cheapestPrice + monMin + estShipReserve;
        let suggestedBudget = Math.max(1, Math.ceil(minExact / 1000) * 1000);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const verifyReq = { ...effectiveReq, budget: suggestedBudget, budget_unlimited: false };
          const verifyRes = solveScoped(verifyReq, Math.max(0, suggestedBudget - estShipReserve));
          if (verifyRes.bestMaxPerf && verifyRes.bestValue) break;
          const reProbe = runCoreSolve(UNLIMITED_BUDGET_RUB, { ...verifyReq, budget_unlimited: true });
          if (reProbe.cheapestPrice === null) break;
          minExact = reProbe.cheapestPrice + monMin + estShipReserve;
          const nextSuggested = Math.max(suggestedBudget + 1000, Math.ceil(minExact / 1000) * 1000);
          if (nextSuggested === suggestedBudget) break;
          suggestedBudget = nextSuggested;
        }
        minFeasiblePrice = minExact;
        minFeasibleBudget = suggestedBudget;
      }
    }
    const baseErr = effectiveReq.budget_unlimited
      ? 'Не удалось собрать совместимую и сбалансированную конфигурацию с выбранными фильтрами. Попробуйте ослабить часть фильтров или снять закрепление.'
      : minFeasiblePrice !== null
        ? `В бюджете ${effectiveReq.budget.toLocaleString('ru-RU')} ₽ нет совместимой и сбалансированной сборки: минимальная подходящая конфигурация сейчас стоит от ${minFeasiblePrice.toLocaleString('ru-RU')} ₽.${
            effectiveReq.profile !== 'office' && !effectiveReq.pinned_ids.gpu
              ? ' Для меньшего бюджета выберите профиль «Офис» (встроенная графика) или увеличьте бюджет.'
              : ' Попробуйте увеличить бюджет или ослабить фильтры.'
          }`
        : `Не удалось собрать совместимую и сбалансированную конфигурацию в бюджете ${effectiveReq.budget.toLocaleString('ru-RU')} ₽. Попробуйте увеличить бюджет или ослабить часть фильтров.`;
    return {
      ok: false,
      error: baseErr,
      builds: {},
      meta: {
        city: cityMeta,
        solve_ms: solveMs,
        cache_hit: false,
        pairs_checked: totalPairsChecked,
        imbalanced_rejected: rejectedImbalancedPairs,
        builds_evaluated: feasibleBuildsEvaluated,
        ...(minFeasibleBudget !== null ? { min_feasible_price: minFeasiblePrice, min_feasible_budget: minFeasibleBudget } : {}),
      },
    };
  }

  const finalizeEntry = (
    mode: BuildMode,
    title: string,
    subtitle: string,
    entry: BestEntry
  ): EvaluatedBuild => {
    if (!effectiveReq.include_monitor) {
      return assembleEvaluatedBuild(mode, title, subtitle, entry[1], entry[2], entry[3], effectiveReq, cityMeta, analyticsMap);
    }
    const pcPrice = entry[2];
    const remBudget = effectiveReq.budget_unlimited ? UNLIMITED_BUDGET_RUB : Math.max(0, effectivePartsBudget - pcPrice);
    const chosenMon = pickBestMonitor(eligibleMonitors, remBudget, effectiveReq, mode);
    const fullParts = { ...entry[1], monitor: chosenMon };
    return assembleEvaluatedBuild(
      mode,
      title,
      subtitle,
      fullParts,
      pcPrice + chosenMon.price,
      entry[3],
      effectiveReq,
      cityMeta,
      analyticsMap,
      opts
    );
  };

  const quietChoice = bestQuietUpg || bestMaxPerf;
  const maxPerfSubtitle =
    effectiveReq.profile === 'local_ai'
      ? 'Максимум VRAM, скорости нейросетей и мощности CPU в рамках бюджета'
      : 'Максимум производительности (CPU/GPU и до 64+ ГБ ОЗУ) в рамках бюджета';
  const buildsOut: Record<BuildMode, EvaluatedBuild> = {
    value: finalizeEntry('value', 'Оптимальная', 'Наиболее выгодное сочетание цены, выгоды и баланса CPU ↔ GPU', bestValue),
    max_perf: finalizeEntry('max_perf', 'Максимальная', maxPerfSubtitle, bestMaxPerf),
    quiet_upgrade: finalizeEntry('quiet_upgrade', 'Под апгрейд', 'Перспективный сокет, запас по БП и слотам для апгрейда в будущем', quietChoice),
  };
  buildsOut.quiet_upgrade.upgrade_plan = buildUpgradePlan(buildsOut.quiet_upgrade.parts, effectiveReq, catalog, analyticsMap);

  if (autoBudgetApplied && !effectiveReq.budget_unlimited) {
    const maxEff = Math.max(
      ...(['value', 'max_perf'] as BuildMode[]).map(
        (m) => buildsOut[m].total_price + (effectiveReq.include_delivery ? buildsOut[m].delivery.total_cost : 0)
      )
    );
    if (maxEff > effectiveReq.budget) {
      const bumped = Math.ceil(maxEff / 5000) * 5000;
      effectiveReq =
        bumped > 1_000_000
          ? { ...effectiveReq, budget_unlimited: true, budget: UNLIMITED_BUDGET_RUB }
          : { ...effectiveReq, budget: bumped };
      for (const m of ['value', 'max_perf', 'quiet_upgrade'] as BuildMode[]) {
        const b = buildsOut[m];
        const eff = b.total_price + (effectiveReq.include_delivery ? b.delivery.total_cost : 0);
        b.budget_diff = effectiveReq.budget_unlimited ? 0 : effectiveReq.budget - eff;
      }
    }
  }

  return {
    ok: true,
    builds: buildsOut,
    meta: {
      city: cityMeta,
      solve_ms: solveMs,
      cache_hit: false,
      pairs_checked: totalPairsChecked,
      imbalanced_rejected: rejectedImbalancedPairs,
      builds_evaluated: feasibleBuildsEvaluated,
      monitor_store_fallback: Boolean(opts?.monitorStoreFallback),
      last_sync: lastSync,
      ...(autoBudgetApplied
        ? {
            auto_budget: effectiveReq.budget_unlimited ? null : effectiveReq.budget,
            auto_budget_unlimited: effectiveReq.budget_unlimited,
          }
        : {}),
    },
  };
}

export function evaluateCustomBuild(
  allMap: Map<string, ComponentItem>,
  partIds: Record<string, string | null | undefined>,
  req: UserRequest
): Record<string, unknown> {
  const t0 = Date.now();
  const cityMeta = resolveCity(req.city);
  const catalogByCat = {} as Record<PcCategory, ComponentItem[]>;
  for (const cat of PC_CATEGORIES) catalogByCat[cat] = [];
  for (const item of allMap.values()) {
    if (PC_CATEGORIES.includes(item.category as PcCategory)) {
      catalogByCat[item.category as PcCategory].push(item);
    }
  }
  const analyticsMap = computeCatalogAnalytics(catalogByCat);

  const parts: Record<PcCategory, ComponentItem | null> & { monitor?: ComponentItem | null } = {
    cpu: null,
    gpu: null,
    mobo: null,
    ram: null,
    ssd: null,
    psu: null,
    cooler: null,
    case: null,
  };
  const unavailableInStore: Array<{ slot: string; id: string }> = [];
  for (const cat of PC_CATEGORIES) {
    const pid = partIds[cat];
    const found = pid ? allMap.get(pid) ?? null : null;
    parts[cat] = found;
    if (pid && !found) unavailableInStore.push({ slot: cat, id: pid });
  }
  if (partIds.monitor) {
    const mon = allMap.get(partIds.monitor) ?? null;
    parts.monitor = mon;
    if (!mon) unavailableInStore.push({ slot: 'monitor', id: partIds.monitor });
  }
  const pcTotalPrice = PC_CATEGORIES.reduce((s, c) => s + (parts[c] ? parts[c]!.price : 0), 0);
  const totalPrice = pcTotalPrice + (parts.monitor ? parts.monitor.price : 0);
  const scores = computeTotalScores(parts, pcTotalPrice, req, analyticsMap);
  const build = assembleEvaluatedBuild('value', 'Своя конфигурация', 'Живая проверка совместимости и баланса с учётом замен', parts, totalPrice, scores, req, cityMeta, analyticsMap);
  if (unavailableInStore.length > 0 && typeof build.diagnostics === 'object' && build.diagnostics) {
    const diag = build.diagnostics as unknown as { errors?: Array<Record<string, unknown>> };
    diag.errors = diag.errors || [];
    for (const u of unavailableInStore) {
      diag.errors.push({
        code: 'PART_UNAVAILABLE_IN_STORE',
        severity: 'error',
        category: u.slot,
        title: `Нет в наличии в выбранном магазине (${u.slot.toUpperCase()})`,
        detail: `Позиция "${u.id}" отсутствует в наличии при фильтре магазинов "${req.store_filter}".`,
      });
    }
  }
  return {
    ok: true,
    unavailable_in_store: unavailableInStore,
    build,
    meta: { city: cityMeta, solve_ms: Date.now() - t0 },
  };
}

export function getSwapCandidatesList(
  catalog: Record<PcCategory, ComponentItem[]>,
  allMap: Map<string, ComponentItem>,
  partIds: Record<string, string | null | undefined>,
  category: BuildSlotCategory,
  req: UserRequest,
  monitors: ComponentItem[] = []
): Record<string, unknown> {
  const baseParts: Record<PcCategory, ComponentItem | null> & { monitor?: ComponentItem | null } = {
    cpu: null,
    gpu: null,
    mobo: null,
    ram: null,
    ssd: null,
    psu: null,
    cooler: null,
    case: null,
  };
  const extras: Array<ComponentItem | null> = [];
  for (const cat of PC_CATEGORIES) {
    const pid = partIds[cat];
    const p = pid ? allMap.get(pid) ?? null : null;
    baseParts[cat] = p;
    extras.push(p);
  }
  if (partIds.monitor) {
    baseParts.monitor = allMap.get(partIds.monitor) ?? null;
  }
  const analyticsMap = buildAnalyticsMapWithExtras(catalog, extras);

  let candidates: ComponentItem[];
  if (category === 'monitor') {
    const monFilter = req.spec_filters?.monitor;
    const filtered = monitors.filter((m) => !m.is_trap && m.in_stock && m.price > 0 && matchesItemSpecFilters(m, monFilter));
    const sorted = (filtered.length ? filtered : monitors.filter((m) => !m.is_trap && m.in_stock && m.price > 0))
      .slice()
      .sort((a, b) => Number(b.value_index || 0) - Number(a.value_index || 0) || a.price - b.price);
    candidates = sorted.slice(0, 200);
    if (baseParts.monitor && !candidates.some((c) => c.id === baseParts.monitor!.id)) {
      candidates.unshift(baseParts.monitor);
    }
  } else {
    candidates = catalog[category] || [];
  }

  const curPrice = baseParts[category]?.price ?? 0;
  const items = candidates.map((cand) => {
    const enriched = withAnalytics(cand, analyticsMap);
    return {
      ...enriched,
      compat: checkSwapCandidate(baseParts, category, enriched, req, analyticsMap),
      price_diff: enriched.price - curPrice,
    };
  });
  return { ok: true, category, items };
}
