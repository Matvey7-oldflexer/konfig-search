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
  computePowerAndNoiseProfile,
  computeTotalScores,
  requiredPsuWattage,
  scoreCpu,
  scoreGpu,
  scoreRam,
  scoreSsd,
  type TotalScores,
} from './scoring';
import type { BuildMode, CityPublic, ComponentItem, EvaluatedBuild, PcCategory, UserRequest } from './types';

const PC_CATEGORIES: PcCategory[] = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];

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
  return catalog[cat] || [];
}

function assembleEvaluatedBuild(
  mode: BuildMode,
  title: string,
  subtitle: string,
  parts: Record<PcCategory, ComponentItem | null>,
  totalPrice: number,
  scores: TotalScores,
  req: UserRequest,
  cityMeta: CityPublic
): EvaluatedBuild & { cart_plans: CartPlanOption[] } {
  const [diag, explanations, partReasons] = buildDiagnosticsAndExplanations(parts, scores, req);
  const delivery = buildDelivery(parts, cityMeta);
  const powerProfile = computePowerAndNoiseProfile(parts);
  const effTotal = totalPrice + (req.include_delivery ? delivery.total_cost : 0);

  const planInputs = PC_CATEGORIES.filter((c) => parts[c] !== null).map((c) => ({ key: c, part: parts[c]! }));
  const cartPlans = optimizeCartPlans(planInputs, cityMeta);

  return {
    mode,
    mode_title: title,
    mode_subtitle: subtitle,
    parts,
    total_price: totalPrice,
    budget_diff: req.budget - effTotal,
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
    store_summary: buildStoreSummary(parts),
    delivery,
    power_profile: powerProfile,
    benchmarks: computeBuildBenchmarks(parts, req),
    cart_plans: cartPlans,
  };
}

export function solvePcBuilds(
  catalog: Record<PcCategory, ComponentItem[]>,
  allMap: Map<string, ComponentItem>,
  req: UserRequest,
  lastSync: Record<string, unknown> | null
): Record<string, unknown> {
  const t0 = Date.now();
  const cityMeta = resolveCity(req.city);
  const estShipReserve = req.include_delivery ? Number(cityMeta.delivery_estimate.estimated_cost_1_store || 0) : 0;
  const partsBudget = Math.max(45000, req.budget - estShipReserve);

  let cpus = filterPinned(catalog, allMap, 'cpu', req);
  let gpusRaw = filterPinned(catalog, allMap, 'gpu', req);
  let mobos = filterPinned(catalog, allMap, 'mobo', req);
  let rams = filterPinned(catalog, allMap, 'ram', req);
  const ssds = filterPinned(catalog, allMap, 'ssd', req);
  let psus = filterPinned(catalog, allMap, 'psu', req);
  let coolers = filterPinned(catalog, allMap, 'cooler', req);
  let cases = filterPinned(catalog, allMap, 'case', req);

  if (req.cpu_brand !== 'any' && !req.pinned_ids.cpu) {
    cpus = cpus.filter((c) => c.brand.toLowerCase() === req.cpu_brand);
  }
  if (req.gpu_brand !== 'any' && !req.pinned_ids.gpu) {
    gpusRaw = gpusRaw.filter((g) => String(g.specs.vendor || '').toLowerCase() === req.gpu_brand);
  }
  if (req.ram_type_pref !== 'any') {
    const want = req.ram_type_pref.toUpperCase();
    if (!req.pinned_ids.mobo) mobos = mobos.filter((m) => String(m.specs.ram_type || '').toUpperCase() === want);
    if (!req.pinned_ids.ram) rams = rams.filter((r) => String(r.specs.ram_type || '').toUpperCase() === want);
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
  if (req.profile === 'office' && !req.pinned_ids.gpu && req.gpu_brand === 'any') gpuCandidates.unshift(null);

  let totalPairsChecked = 0;
  let rejectedImbalancedPairs = 0;
  let feasibleBuildsEvaluated = 0;

  const gpuBuckets = new Map<string, ParetoItem<ComponentItem | null>[]>();
  for (const g of gpuCandidates) {
    if (!g) {
      gpuBuckets.set('igpu', [[0, 50, null]]);
      continue;
    }
    const bk = `${g.specs.vendor}|${g.specs.vram_gb}|${g.specs.pcie_lanes}|${g.specs.needs_12vhpwr}`;
    const arr = gpuBuckets.get(bk) ?? [];
    arr.push([g.price, scoreGpu(g, req), g]);
    gpuBuckets.set(bk, arr);
  }
  const prunedGpus: Array<ComponentItem | null> = [];
  for (const entries of gpuBuckets.values()) {
    for (const [, , g] of paretoPrune(entries, 6)) prunedGpus.push(g);
  }

  const cpuBuckets = new Map<string, ParetoItem<ComponentItem>[]>();
  for (const c of cpus) {
    const bk = `${c.specs.socket}|${Number(c.specs.pcie_gen ?? 4) >= 4}|${c.specs.required_vrm_tier}|${req.profile === 'office' ? Boolean(c.specs.has_igpu) : false}`;
    const arr = cpuBuckets.get(bk) ?? [];
    arr.push([c.price, scoreCpu(c, req), c]);
    cpuBuckets.set(bk, arr);
  }
  const prunedCpus: ComponentItem[] = [];
  for (const entries of cpuBuckets.values()) {
    for (const [, , c] of paretoPrune(entries, 6)) prunedCpus.push(c);
  }

  type BestEntry = [number, Record<PcCategory, ComponentItem | null>, number, TotalScores];
  let bestValue: BestEntry | null = null;
  let bestMaxPerf: BestEntry | null = null;
  let bestQuietUpg: BestEntry | null = null;
  let fallbackValue: BestEntry | null = null;

  const valueFloor = Math.trunc(partsBudget * 0.8);
  const allowImbalancedPinned = Boolean(req.pinned_ids.cpu && req.pinned_ids.gpu);

  const reqSsdGb = minSsdGbFor(req);
  const validSsds = ssds.filter((s) => Number(s.specs.gb ?? 0) >= reqSsdGb);
  const ssdPool = validSsds.length ? validSsds : ssds;
  const ssdFrontier = paretoPrune(
    ssdPool.map((s): ParetoItem<ComponentItem> => [s.price, scoreSsd(s, req) * 0.65 + Number(s.benchmarks.endurance ?? 70) * 0.35, s]),
    4
  );

  const ccCache = new Map<string, ParetoItem<[ComponentItem, ComponentItem]>[]>();
  const moboSsdCache = new Map<string, ParetoItem<Record<string, ComponentItem>>[]>();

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
      if (corePrice >= partsBudget - 18000) continue;

      const [balanced] = isCpuGpuPairBalanced(cpu, gpu, req);
      if (!balanced && !allowImbalancedPinned) {
        rejectedImbalancedPairs += 1;
        continue;
      }

      const remBudget = partsBudget - corePrice;
      const needPcie4 =
        req.profile === 'local_ai' || (gpu !== null && Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4);

      const compatMobos = mobos.filter(
        (m) =>
          m.specs.socket === cpuSocket &&
          Number(m.specs.vrm_tier ?? 1) >= cpuReqVrm &&
          (!needPcie4 || Number(m.specs.pcie_gen ?? 3) >= 4) &&
          (!req.need_wifi || Boolean(m.specs.has_wifi))
      );
      if (!compatMobos.length) continue;

      const minPsuW = requiredPsuWattage(cpu, gpu);
      const minPsuT = minPsuTierFor(req.budget, gpu);
      const gpuNeeds12v = Boolean(gpu && gpu.specs.needs_12vhpwr && Number(gpu.specs.tdp ?? 0) >= 280);
      let compatPsus = psus.filter(
        (p) => Number(p.specs.psu_tier ?? 1) >= Math.max(2, minPsuT) && Number(p.specs.wattage ?? 0) >= minPsuW && (!gpuNeeds12v || Boolean(p.specs.has_12vhpwr))
      );
      if (!compatPsus.length) {
        compatPsus = psus.filter((p) => Number(p.specs.psu_tier ?? 1) >= 2 && Number(p.specs.wattage ?? 0) >= minPsuW);
      }
      if (!compatPsus.length) continue;

      const psuFrontier = paretoPrune(
        compatPsus.map((p): ParetoItem<ComponentItem> => [
          p.price,
          req.profile === 'office'
            ? Math.min(82, Number(p.benchmarks.reliability ?? 70))
            : Number(p.benchmarks.reliability ?? 70) + (p.specs.has_12vhpwr ? 6 : 0) + Math.min(10, (Number(p.specs.wattage ?? 600) - minPsuW) / 35),
          p,
        ]),
        3
      );

      const gpuLen = gpu ? Number(gpu.specs.length_mm ?? 0) : 0;
      const reqAir = minAirflowTierFor(cpu, gpu);
      const compatCasesAll = cases.filter(
        (cs) => Number(cs.specs.max_gpu_length_mm ?? 0) >= gpuLen && Number(cs.specs.airflow_tier ?? 1) >= reqAir
      );
      if (!compatCasesAll.length) continue;

      const moboGroups = new Map<string, { ramType: string; formFactor: string; list: ComponentItem[] }>();
      for (const m of compatMobos) {
        const rt = String(m.specs.ram_type || '');
        const ff = String(m.specs.form_factor || '');
        const k = `${rt}|${ff}`;
        const grp = moboGroups.get(k) ?? { ramType: rt, formFactor: ff, list: [] };
        grp.list.push(m);
        moboGroups.set(k, grp);
      }

      const reqRamGb = minRamGbFor(req, gpu);
      for (const { ramType, formFactor, list: mList } of moboGroups.values()) {
        const compatRams = rams.filter(
          (r) => r.specs.ram_type === ramType && Number(r.specs.sticks ?? 1) >= 2 && Number(r.specs.gb ?? 0) >= reqRamGb
        );
        if (!compatRams.length) continue;

        const ramFrontier = paretoPrune(
          compatRams.map((r): ParetoItem<ComponentItem> => [r.price, scoreRam(r, req, gpu), r]),
          3
        );

        const ccKey = `${cpu.id}|${formFactor}|${gpuLen}|${reqAir}`;
        if (!ccCache.has(ccKey)) {
          const ffCases = compatCasesAll.filter(
            (cs) => Array.isArray(cs.specs.supported_form_factors) && cs.specs.supported_form_factors.includes(formFactor)
          );
          const ccPairs: ParetoItem<[ComponentItem, ComponentItem]>[] = [];
          for (const cl of compatCoolers) {
            const rad = Number(cl.specs.radiator_mm ?? 0);
            const clH = Number(cl.specs.height_mm ?? 150);
            const clQ = Number(cl.benchmarks.cooling_quality ?? 75) - (Number(cl.specs.noise_dba ?? 28) - 22) * (req.quiet_priority ? 1.8 : 0.7);
            for (const cs of ffCases) {
              if (rad > 0) {
                const rads = Array.isArray(cs.specs.supported_radiators) ? cs.specs.supported_radiators : [];
                if (!rads.includes(rad)) continue;
              } else if (clH > Number(cs.specs.max_cooler_height_mm ?? 150)) {
                continue;
              }
              ccPairs.push([cl.price + cs.price, 0.55 * clQ + 0.45 * Number(cs.benchmarks.case_quality ?? 75), [cl, cs]]);
            }
          }
          ccCache.set(ccKey, paretoPrune(ccPairs, 4));
        }
        const ccFrontier = ccCache.get(ccKey)!;
        if (!ccFrontier.length) continue;

        const msKey = `${cpuSocket}|${cpuReqVrm}|${needPcie4}|${ramType}|${formFactor}`;
        if (!moboSsdCache.has(msKey)) {
          const moboFrontier = paretoPrune(
            mList.map((m): ParetoItem<ComponentItem> => [
              m.price,
              Number(m.benchmarks.quality ?? 70) + Number(m.specs.vrm_tier ?? 2) * 4 + (Number(m.specs.ram_slots ?? 2) >= 4 ? 4 : 0),
              m,
            ]),
            3
          );
          const baseMobos: ParetoItem<Record<string, ComponentItem>>[] = moboFrontier.map(([p, q, m]) => [p, q, { mobo: m }]);
          moboSsdCache.set(msKey, mergePareto(baseMobos, ssdFrontier, 'ssd', req.budget, 7));
        }
        const dpMoboSsd = moboSsdCache.get(msKey)!.filter((x) => x[0] <= remBudget);
        if (!dpMoboSsd.length) continue;

        const dpSupport = mergePareto(dpMoboSsd, psuFrontier, 'psu', remBudget, 7);
        if (!dpSupport.length) continue;

        const finalSupportRaw: ParetoItem<Record<string, ComponentItem>>[] = [];
        for (const [p1, q1, d1] of dpSupport) {
          const psuLen = Number(d1.psu.specs.length_mm ?? 140);
          for (const [p2, q2, [cl, cs]] of ccFrontier) {
            if (p1 + p2 > remBudget) continue;
            if (psuLen > Number(cs.specs.max_psu_length_mm ?? 170)) continue;
            finalSupportRaw.push([p1 + p2, q1 + q2, { ...d1, cooler: cl, case: cs }]);
          }
        }
        const finalSupport = paretoPrune(finalSupportRaw, 7);
        if (!finalSupport.length) continue;

        for (const [rp, , ram] of ramFrontier) {
          if (rp > remBudget) continue;
          for (const [sp, , sdict] of finalSupport) {
            const totalPrice = corePrice + rp + sp;
            if (totalPrice > partsBudget) continue;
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
            const scores = computeTotalScores(parts, totalPrice, req);
            feasibleBuildsEvaluated += 1;

            if (!bestMaxPerf || scores.p_total > bestMaxPerf[0]) bestMaxPerf = [scores.p_total, parts, totalPrice, scores];
            if (totalPrice >= valueFloor) {
              if (!bestValue || scores.value_score > bestValue[0]) bestValue = [scores.value_score, parts, totalPrice, scores];
            } else if (!fallbackValue || scores.p_total > fallbackValue[0]) {
              fallbackValue = [scores.p_total, parts, totalPrice, scores];
            }
            if (!bestQuietUpg || scores.p_quiet_upg > bestQuietUpg[0]) bestQuietUpg = [scores.p_quiet_upg, parts, totalPrice, scores];
          }
        }
      }
    }
  }

  if (!bestValue) bestValue = fallbackValue || bestMaxPerf;
  const solveMs = Date.now() - t0;

  if (!bestMaxPerf || !bestValue) {
    return {
      ok: false,
      error: `Не удалось собрать совместимую и сбалансированную конфигурацию в бюджете ${req.budget.toLocaleString('ru-RU')} ₽. Попробуйте увеличить бюджет или ослабить часть фильтров.`,
      builds: {},
      meta: { city: cityMeta, solve_ms: solveMs, cache_hit: false, pairs_checked: totalPairsChecked, imbalanced_rejected: rejectedImbalancedPairs, builds_evaluated: feasibleBuildsEvaluated },
    };
  }

  const quietChoice = bestQuietUpg || bestMaxPerf;
  const buildsOut: Record<BuildMode, EvaluatedBuild> = {
    value: assembleEvaluatedBuild('value', 'Оптимальная', 'Лучшее соотношение цены и реальной производительности без переплаты', bestValue[1], bestValue[2], bestValue[3], req, cityMeta),
    max_perf: assembleEvaluatedBuild('max_perf', 'Максимальная', 'Максимум производительности и FPS в рамках заданного бюджета', bestMaxPerf[1], bestMaxPerf[2], bestMaxPerf[3], req, cityMeta),
    quiet_upgrade: assembleEvaluatedBuild('quiet_upgrade', 'Тихая с запасом', 'Тихое охлаждение, свежий сокет и запас мощности БП под апгрейд', quietChoice[1], quietChoice[2], quietChoice[3], req, cityMeta),
  };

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
      last_sync: lastSync,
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
  const parts = {} as Record<PcCategory, ComponentItem | null>;
  for (const cat of PC_CATEGORIES) {
    const pid = partIds[cat];
    parts[cat] = pid ? allMap.get(pid) ?? null : null;
  }
  const totalPrice = Object.values(parts).reduce((s, p) => s + (p ? p.price : 0), 0);
  const scores = computeTotalScores(parts, totalPrice, req);
  const build = assembleEvaluatedBuild('value', 'Своя конфигурация', 'Живая проверка совместимости и баланса с учётом замен', parts, totalPrice, scores, req, cityMeta);
  return { ok: true, build, meta: { city: cityMeta, solve_ms: Date.now() - t0 } };
}

export function getSwapCandidatesList(
  catalog: Record<PcCategory, ComponentItem[]>,
  allMap: Map<string, ComponentItem>,
  partIds: Record<string, string | null | undefined>,
  category: PcCategory,
  req: UserRequest
): Record<string, unknown> {
  const baseParts = {} as Record<PcCategory, ComponentItem | null>;
  for (const cat of PC_CATEGORIES) {
    const pid = partIds[cat];
    baseParts[cat] = pid ? allMap.get(pid) ?? null : null;
  }
  const candidates = catalog[category] || [];
  const curPrice = baseParts[category]?.price ?? 0;
  const items = candidates.map((cand) => ({
    ...cand,
    compat: checkSwapCandidate(baseParts, category, cand, req),
    price_diff: cand.price - curPrice,
  }));
  return { ok: true, category, items };
}
