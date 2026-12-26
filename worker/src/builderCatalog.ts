import { computeRawComponentScore } from './methodology';
import type { ComponentItem } from './types';

const GPU_VRAM_ALLOWLIST = new Set([1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64, 72, 80, 96, 128]);

const PASSIVE_SERVER_GPU_RE =
  /\b(?:server\s+edition|tesla|h100|h200|a100|a30|l40s?|l4|b100|b200|mi\d{3})\b|quadro\s*p\d{4}\b/i;

const WORKSTATION_GPU_RE =
  /\b(?:rtx\s*pro|quadro|ada\s+generation|ai\s*pro|pro\s*ai|arc\s*pro|rtx\s*a\d{4})\b/i;

const FLAGSHIP_CONSUMER_EXTRA_GPU_RE = /\brtx\s*(?:5090|4090|3090)\b/i;

/**
 * Returns true for passively cooled datacenter/server GPUs and legacy Pascal cards
 * that must not be auto-selected in desktop PC builds (unless explicitly pinned by the user).
 */
export function isPassiveServerGpu(item: Pick<ComponentItem, 'name' | 'raw_title'>): boolean {
  const txt = `${item.name || ''} ${item.raw_title || ''}`;
  return PASSIVE_SERVER_GPU_RE.test(txt);
}

/**
 * Returns true for workstation/AI GPUs (RTX PRO, Quadro, Ada Generation, Radeon AI PRO, Arc Pro).
 */
export function isWorkstationGpu(item: Pick<ComponentItem, 'name' | 'raw_title'>): boolean {
  const txt = `${item.name || ''} ${item.raw_title || ''}`;
  return WORKSTATION_GPU_RE.test(txt);
}

/**
 * Returns true for ultra-high-capacity workstation RAM kits (>= 96 GB).
 */
export function isWorkstationRam(item: Pick<ComponentItem, 'specs'>): boolean {
  return Number(item.specs?.gb ?? 0) >= 96;
}

function clampPerf(v: number, lo = 15, hi = 100): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

/**
 * Non-destructively enriches catalog parts with complete physical, electrical, and benchmark
 * attributes needed by the PC builder solver, compatibility audit, and scoring engine.
 */
export function hydratePcBuilderPart(item: ComponentItem): ComponentItem {
  const specs = { ...(item.specs || {}) };
  const benchmarks = { ...(item.benchmarks || {}) };
  const titleText = `${item.name || ''} ${item.raw_title || ''}`;
  const lowName = `${titleText} ${item.brand || ''}`.toLowerCase().replace(/ё/g, 'е');

  if (item.category === 'gpu') {
    const vendor =
      specs.vendor ||
      (lowName.includes('nvidia') ||
      lowName.includes('geforce') ||
      lowName.includes('quadro') ||
      lowName.includes('rtx') ||
      lowName.includes('gtx')
        ? 'NVIDIA'
        : lowName.includes('radeon') || lowName.includes('amd')
          ? 'AMD'
          : lowName.includes('intel') || lowName.includes('arc')
            ? 'Intel'
            : 'NVIDIA');
    specs.vendor = vendor;

    if (specs.has_cuda === undefined) {
      specs.has_cuda = String(vendor).toLowerCase() === 'nvidia';
    }

    if (specs.vram_gb === undefined || specs.vram_gb === null || Number(specs.vram_gb) <= 0) {
      const m = titleText.match(/(\d{1,3})\s*(?:gb|гб)(?![а-яёa-z0-9_])/i);
      const parsed = m ? Number(m[1]) : 0;
      if (parsed > 0 && GPU_VRAM_ALLOWLIST.has(parsed)) {
        specs.vram_gb = parsed;
      } else if (/rtx\s*pro\s*6000/i.test(lowName)) {
        specs.vram_gb = 96;
      } else if (/rtx\s*pro\s*5000/i.test(lowName)) {
        specs.vram_gb = 48;
      } else if (/6000\s*ada/i.test(lowName)) {
        specs.vram_gb = 48;
      } else if (/r9700|arc\s*pro\s*b70/i.test(lowName)) {
        specs.vram_gb = 32;
      } else if (/rtx\s*4090|rtx\s*3090|rtx\s*pro\s*4000/i.test(lowName)) {
        specs.vram_gb = 24;
      } else if (/4000\s*ada/i.test(lowName)) {
        specs.vram_gb = 20;
      } else {
        specs.vram_gb = 16;
      }
    }

    if (specs.tdp === undefined || specs.tdp === null) {
      if (/max-?q/i.test(lowName)) specs.tdp = 300;
      else if (/rtx\s*pro\s*6000/i.test(lowName)) specs.tdp = 600;
      else if (/rtx\s*5090/i.test(lowName)) specs.tdp = 575;
      else if (/rtx\s*pro\s*5000|6000\s*ada|r9700/i.test(lowName)) specs.tdp = 300;
      else if (/rtx\s*4090/i.test(lowName)) specs.tdp = 450;
      else if (/rtx\s*3090/i.test(lowName)) specs.tdp = 350;
      else if (/rtx\s*pro\s*4000/i.test(lowName)) specs.tdp = 145;
      else if (/4000\s*ada/i.test(lowName)) specs.tdp = 130;
      else if (/arc\s*pro\s*b70/i.test(lowName)) specs.tdp = 200;
      else specs.tdp = 220;
    }

    if (specs.mem_bw_gbs === undefined || specs.mem_bw_gbs === null) {
      const busW = Number(specs.bus_width_bit ?? 0);
      const memClk = Number(specs.mem_clock_mhz ?? 0);
      const computedBw = busW > 0 && memClk > 0 ? Math.round((busW * memClk) / 800) / 10 : 0;
      if (computedBw >= 128 && computedBw <= 2048) {
        specs.mem_bw_gbs = computedBw;
      } else if (/5090\s*d/i.test(lowName) || /rtx\s*pro\s*5000/i.test(lowName)) {
        specs.mem_bw_gbs = 1344;
      } else if (/rtx\s*pro\s*6000|rtx\s*5090/i.test(lowName)) {
        specs.mem_bw_gbs = 1792;
      } else if (/rtx\s*4090/i.test(lowName)) {
        specs.mem_bw_gbs = 1008;
      } else if (/6000\s*ada/i.test(lowName)) {
        specs.mem_bw_gbs = 960;
      } else if (/rtx\s*3090/i.test(lowName)) {
        specs.mem_bw_gbs = 936;
      } else if (/rtx\s*pro\s*4000/i.test(lowName)) {
        specs.mem_bw_gbs = 672;
      } else if (/r9700/i.test(lowName)) {
        specs.mem_bw_gbs = 640;
      } else if (/arc\s*pro\s*b70/i.test(lowName)) {
        specs.mem_bw_gbs = 456;
      } else if (/4000\s*ada/i.test(lowName)) {
        specs.mem_bw_gbs = 360;
      } else {
        specs.mem_bw_gbs = Math.max(256, Number(specs.vram_gb) * 16);
      }
    }

    if (specs.length_mm === undefined || specs.length_mm === null) {
      if ((/rtx\s*pro\s*6000/i.test(lowName) && !/max-?q/i.test(lowName)) || /rtx\s*3090/i.test(lowName)) {
        specs.length_mm = 305;
      } else {
        specs.length_mm = 267;
      }
    }

    if (specs.pcie_gen === undefined || specs.pcie_gen === null) {
      specs.pcie_gen = /blackwell|rtx\s*pro\s*[456]000|rtx\s*50\d0|r9700|arc\s*pro\s*b70/i.test(lowName) ? 5 : 4;
    }
    if (specs.pcie_lanes === undefined || specs.pcie_lanes === null) {
      specs.pcie_lanes = 16;
    }

    if (specs.needs_12vhpwr === undefined) {
      if (/rtx\s*3090/i.test(lowName)) {
        specs.needs_12vhpwr = false;
      } else if (/blackwell|rtx\s*pro|ada|r9700|rtx\s*4090|rtx\s*50/i.test(lowName)) {
        specs.needs_12vhpwr = Number(specs.tdp) >= 130;
      } else {
        specs.needs_12vhpwr = Number(specs.tdp) >= 280;
      }
    }

    const hydratedGpu = { ...item, specs, benchmarks };
    const { raw_score } = computeRawComponentScore(hydratedGpu);
    const perfIdx = clampPerf((raw_score / 39047) * 100);
    if (benchmarks.gaming_1080p === undefined) benchmarks.gaming_1080p = Math.min(100, perfIdx);
    if (benchmarks.gaming_1440p === undefined) benchmarks.gaming_1440p = Math.min(100, perfIdx);
    if (benchmarks.gaming_4k === undefined) benchmarks.gaming_4k = Math.min(100, perfIdx);
    if (benchmarks.rt_score === undefined) benchmarks.rt_score = Math.min(100, specs.has_cuda ? perfIdx : Math.round(perfIdx * 0.72));
    if (benchmarks.render_score === undefined) benchmarks.render_score = perfIdx;
    if (benchmarks.ai_tflops === undefined) {
      const aiMult = specs.has_cuda && /blackwell|rtx\s*pro\s*[56]000|5090/i.test(lowName) ? 1.05 : specs.has_cuda ? 1.0 : 0.68;
      benchmarks.ai_tflops = clampPerf(perfIdx * aiMult);
    }
  } else if (item.category === 'psu') {
    if (specs.wattage === undefined || specs.wattage === null) {
      const wm = lowName.match(/(\d{3,4})\s*(?:w|вт)/i);
      specs.wattage = wm ? Number(wm[1]) : 850;
    }
    const wattage = Number(specs.wattage);
    if (specs.length_mm === undefined || specs.length_mm === null) specs.length_mm = 160;
    if (specs.has_12vhpwr === undefined) {
      specs.has_12vhpwr = /12vhpwr|12v-2x6|pcie\s*5|pcie5|atx\s*3|pg5/i.test(lowName) || wattage >= 1200;
    }
    if (specs.modular === undefined) specs.modular = wattage >= 850;
    if (specs.psu_tier === undefined || specs.psu_tier === null) {
      specs.psu_tier = wattage >= 1200 && specs.has_12vhpwr ? 5 : 4;
    }
    if (!specs.tier_label) {
      specs.tier_label = Number(specs.psu_tier) >= 5 ? 'Tier A (Топ)' : 'Tier B (Хорошо)';
    }
    if (benchmarks.reliability === undefined) {
      benchmarks.reliability = /titan|platin/i.test(`${lowName} ${String(specs.efficiency || '')}`) ? 95 : 88;
    }
  } else if (item.category === 'ram') {
    if (specs.sticks === undefined || specs.sticks === null) {
      const gb = Number(specs.gb ?? 0);
      const isSoDimm = String(specs.form_factor || '').toUpperCase() === 'SO-DIMM';
      specs.sticks = gb >= 64 && !isSoDimm ? 2 : 1;
    }
    if (specs.cl === undefined || specs.cl === null) {
      specs.cl = String(specs.ram_type || '').toUpperCase() === 'DDR5' ? 34 : 16;
    }
  } else if (item.category === 'case') {
    if (specs.max_gpu_length_mm === undefined) specs.max_gpu_length_mm = 360;
    if (specs.max_cooler_height_mm === undefined) specs.max_cooler_height_mm = 165;
    if (specs.max_psu_length_mm === undefined) specs.max_psu_length_mm = 180;
    if (specs.airflow_tier === undefined) specs.airflow_tier = 3;
    if (!Array.isArray(specs.supported_form_factors)) specs.supported_form_factors = ['ATX', 'mATX', 'Mini-ITX'];
    if (!Array.isArray(specs.supported_radiators)) specs.supported_radiators = [240, 360];
  }

  return { ...item, specs, benchmarks };
}

/**
 * Checks whether a non-canonical catalog item belongs in the expanded PC builder pool
 * (high-VRAM AI/workstation GPUs, >=1300W ATX 3.x PSUs, and >=96GB DDR5 dual-channel RAM kits).
 */
export function isEligibleExtraBuilderItem(item: ComponentItem): boolean {
  if (item.is_trap || !item.in_stock || item.price <= 0) return false;

  if (item.category === 'gpu') {
    if (isPassiveServerGpu(item)) return false;
    if (Number(item.specs.vram_gb ?? 0) < 20) return false;
    return isWorkstationGpu(item) || FLAGSHIP_CONSUMER_EXTRA_GPU_RE.test(item.name);
  }

  if (item.category === 'psu') {
    const ff = String(item.specs.form_factor || '').toUpperCase();
    return (
      Number(item.specs.wattage ?? 0) >= 1300 &&
      Boolean(item.specs.has_12vhpwr) &&
      ff !== 'SFX' &&
      ff !== 'SFX-L' &&
      !/\bsfx(?:-l)?\b/i.test(item.name)
    );
  }

  if (item.category === 'ram') {
    const ff = String(item.specs.form_factor || '').toUpperCase();
    const txt = `${item.name || ''} ${item.raw_title || ''}`;
    return (
      String(item.specs.ram_type || '').toUpperCase() === 'DDR5' &&
      Number(item.specs.gb ?? 0) >= 96 &&
      Number(item.specs.sticks ?? 1) >= 2 &&
      ff !== 'SO-DIMM' &&
      ff !== 'RDIMM' &&
      ff !== 'LRDIMM' &&
      !item.specs.is_rdimm &&
      !item.specs.is_ecc &&
      !/so-?dimm|rdimm|lrdimm|ecc\s*reg|registered|ноутбук|серверн/i.test(txt)
    );
  }

  return false;
}

/**
 * Bounds non-canonical PC builder additions so cache size and solver runtime stay small
 * while guaranteeing store coverage across high-end GPUs, >=1300W PSUs, and 128GB RAM kits.
 */
export function selectExtraBuilderSubset(items: ComponentItem[]): ComponentItem[] {
  const gpus: ComponentItem[] = [];
  const psus: ComponentItem[] = [];
  const rams: ComponentItem[] = [];

  for (const it of items) {
    if (!isEligibleExtraBuilderItem(it)) continue;
    if (it.category === 'gpu') gpus.push(it);
    else if (it.category === 'psu') psus.push(it);
    else if (it.category === 'ram') rams.push(it);
  }

  // Keep all active high-VRAM workstation/flagship GPUs (bounded ~20 items), highest VRAM/price first
  gpus.sort(
    (a, b) =>
      Number(b.specs.vram_gb ?? 0) - Number(a.specs.vram_gb ?? 0) ||
      a.price - b.price
  );
  const selectedGpus = gpus.slice(0, 24);

  // PSUs (>=1300W ATX 3.x): guarantee the cheapest unit per store (for store filters), then top high-wattage units up to 10
  const psuSortedByPrice = [...psus].sort((a, b) => a.price - b.price || Number(b.specs.wattage ?? 0) - Number(a.specs.wattage ?? 0));
  const selectedPsuMap = new Map<string, ComponentItem>();
  const seenPsuStores = new Set<string>();
  for (const p of psuSortedByPrice) {
    const offerStores = p.offers.length ? p.offers.map((o) => o.store_id) : p.store_id ? [p.store_id] : [];
    const addsNewStore = offerStores.some((sid) => sid && !seenPsuStores.has(sid));
    if (addsNewStore && selectedPsuMap.size < 10) {
      selectedPsuMap.set(p.id, p);
      for (const sid of offerStores) if (sid) seenPsuStores.add(sid);
    }
  }
  const psuSortedByWatt = [...psus].sort(
    (a, b) => Number(b.specs.wattage ?? 0) - Number(a.specs.wattage ?? 0) || a.price - b.price
  );
  for (const p of psuSortedByWatt) {
    if (selectedPsuMap.size >= 10) break;
    if (!selectedPsuMap.has(p.id)) selectedPsuMap.set(p.id, p);
  }

  // RAM (>=96GB DDR5 dual-channel DIMM): guarantee cheapest >=128GB kit per store,
  // top >=128GB capacity/score kits up to 5, then fill remaining slots up to 8 by lowest price
  const rams128ByPrice = rams
    .filter((r) => Number(r.specs.gb ?? 0) >= 128)
    .sort((a, b) => a.price - b.price || Number(b.specs.gb ?? 0) - Number(a.specs.gb ?? 0));
  const selectedRamMap = new Map<string, ComponentItem>();
  const seenRam128Stores = new Set<string>();
  for (const r of rams128ByPrice) {
    if (selectedRamMap.size >= 8) break;
    const offerStores = r.offers.length ? r.offers.map((o) => o.store_id) : r.store_id ? [r.store_id] : [];
    if (offerStores.some((sid) => sid && !seenRam128Stores.has(sid))) {
      selectedRamMap.set(r.id, r);
      for (const sid of offerStores) if (sid) seenRam128Stores.add(sid);
    }
  }
  const rams128ByCap = [...rams128ByPrice].sort(
    (a, b) =>
      Number(b.specs.gb ?? 0) - Number(a.specs.gb ?? 0) ||
      Number(b.overall_score ?? 50) - Number(a.overall_score ?? 50) ||
      a.price - b.price
  );
  for (const r of rams128ByCap) {
    if (selectedRamMap.size >= 5) break;
    if (!selectedRamMap.has(r.id)) selectedRamMap.set(r.id, r);
  }
  const ramsAllByPrice = [...rams].sort(
    (a, b) => a.price - b.price || Number(b.specs.gb ?? 0) - Number(a.specs.gb ?? 0)
  );
  for (const r of ramsAllByPrice) {
    if (selectedRamMap.size >= 8) break;
    if (!selectedRamMap.has(r.id)) selectedRamMap.set(r.id, r);
  }

  return [...selectedGpus, ...selectedPsuMap.values(), ...selectedRamMap.values()];
}
