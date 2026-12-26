import type { ComponentItem, PcCategory } from './types';

export type ScoreSource = 'passmark_cpu' | 'passmark_gpu' | 'weighted_specs' | 'catalog_specs';

export interface ItemAnalytics {
  raw_score: number;
  score: number; // 0..100 normalized within category
  raw_benefit: number; // score / price
  benefit: number; // 0..100 normalized within category
  score_source: ScoreSource;
}

export interface HeatmapNormBounds {
  z_raw_min: number;
  z_raw_max: number;
  eps: number;
}

export type AnalyticsMap = Map<string, ItemAnalytics> & {
  heatmapNormBounds?: HeatmapNormBounds;
};

export interface CpuGpuBalanceEval {
  score_cpu: number; // raw PassMark CPU Mark
  score_gpu: number; // raw PassMark G3D Mark
  target_gpu: number; // round(raw_cpu * 1.25)
  target_cpu: number; // round(raw_gpu / 1.25)
  abs_diff: number; // |1.25 * raw_cpu - raw_gpu|
  diff: number; // % deviation from target_gpu: |raw_cpu * 1.25 - raw_gpu| / (raw_cpu * 1.25) * 100
  perf_optimal: boolean; // PassMark GPU >= 1.25 * PassMark CPU
  optimal_factor: number; // sqrt(1 / max(eps, |1.25 * raw_cpu - raw_gpu|))
  corridor_lo: number; // raw_cpu * 1.25
  corridor_hi: number; // raw_cpu / 0.75 (physical CPU-bottleneck guard for solver)
  corridor_gap: number; // % outside [corridor_lo .. corridor_hi] relative to target_gpu
  in_corridor: boolean;
  ratio: number; // raw_cpu / max(1, raw_gpu)
  status: string;
}

export interface HeatmapAxisItem {
  id: string;
  name: string;
  brand: string;
  vendor?: string;
  price: number;
  raw_score: number;
  score: number;
  benefit: number;
  tier: number;
  vram_gb?: number;
  cores?: number;
  socket?: string;
  variants_count?: number;
}

export interface HeatmapCell {
  cpu_id: string;
  gpu_id: string;
  z: number; // globally log-normalized to (0, 100] for valid cells, 0 if filtered out
  z_norm: number; // alias of normalized z in [0, 100]
  z_raw: number; // benefit_CPU * benefit_GPU * optimal(cpu, gpu)
  pair_benefit: number; // benefit_CPU * benefit_GPU
  optimal_factor: number; // sqrt(1 / max(eps, |1.25 * score_cpu - score_gpu|))
  perf_optimal: boolean; // PassMark GPU >= 1.25 * PassMark CPU
  on_curve: boolean; // within CURVE_BAND_MAX_PCT of 1.25 * score_cpu = score_gpu
  diff: number;
  balance_factor: number;
  corridor_gap: number;
  in_corridor: boolean;
  corridor_fallback?: boolean;
  target_gpu: number;
  target_cpu: number;
  pair_price: number;
  est_build_price: number;
}

export interface HeatmapTopPair extends HeatmapCell {
  cpu_name: string;
  gpu_name: string;
  cpu_score: number;
  gpu_score: number;
  cpu_benefit: number;
  gpu_benefit: number;
  cpu_raw: number;
  gpu_raw: number;
}

export interface HeatmapPayload {
  ok: boolean;
  cpus: HeatmapAxisItem[];
  gpus: HeatmapAxisItem[];
  matrix: HeatmapCell[][];
  compact?: boolean;
  support_baseline?: number;
  max_z: number;
  norm_bounds: HeatmapNormBounds;
  top_pairs: HeatmapTopPair[];
  methodology: {
    formula_z: string;
    formula_optimal: string;
    formula_benefit: string;
    gpu_target: string;
    cpu_target: string;
    category_weights: Record<string, Array<{ key: string; label: string; weight: number }>>;
  };
}

export const PASSMARK_CPU_SCORES: Record<string, number> = {
  cpu_celeron_g5905: 2762,
  cpu_i3_12100f: 13948,
  cpu_r5_5500: 19000,
  cpu_i5_12400f: 19511,
  cpu_r5_5600g: 19850,
  cpu_r5_5600: 21450,
  cpu_r5_8400f: 24300,
  cpu_i5_13400f: 24871,
  cpu_r5_8600g: 25200,
  cpu_i5_14400f: 25374,
  cpu_r5_7500f: 26487,
  cpu_r5_7600: 26950,
  cpu_r7_5700x: 26536,
  cpu_i5_12600kf: 27491,
  cpu_r5_7600x: 28250,
  cpu_r5_9600x: 30000,
  cpu_ultra5_225f: 30926,
  cpu_i7_12700kf: 33800,
  cpu_r7_7800x3d: 34280,
  cpu_r7_7700: 34300,
  cpu_r7_7700x: 35450,
  cpu_r7_9700x: 36900,
  cpu_i5_13600kf: 37278,
  cpu_i5_14600kf: 38203,
  cpu_r7_9800x3d: 39913,
  cpu_ultra5_245kf: 43008,
  cpu_i7_13700kf: 45500,
  cpu_r9_7900x: 51200,
  cpu_i7_14700kf: 51900,
  cpu_r9_9900x: 54300,
  cpu_i9_14900kf: 58000,
  cpu_ultra7_265k: 58450,
  cpu_r9_9950x: 65650,
  cpu_ultra9_285k: 67200,
  cpu_r9_9950x3d: 70100,
};

export const PASSMARK_GPU_SCORES: Record<string, number> = {
  gpu_rtx_3050_8g: 12444,
  gpu_rx_7600_8g: 16447,
  gpu_rtx_5050_8g: 16667,
  gpu_rtx_3060_12g: 16693,
  gpu_rx_7650_gre_8g: 17895,
  gpu_rx_9060_8g: 18200,
  gpu_rtx_4060_8g: 19474,
  gpu_rx_9060_xt_8g: 19731,
  gpu_rx_9060_xt_16g: 20150,
  gpu_rtx_5060_8g: 20568,
  gpu_rtx_5060_ti_8g: 21665,
  gpu_rtx_5060ti_16g: 22641,
  gpu_rx_9070_gre_12g: 22981,
  gpu_rx_9070_16g: 25382,
  gpu_rx_9070_xt: 26930,
  gpu_rtx_5070: 28688,
  gpu_rtx_5070_ti: 32340,
  gpu_rtx_5080: 35652,
  gpu_rtx_5090: 39047,
};

export const CATEGORY_WEIGHTS: Record<string, Array<{ key: string; label: string; weight: number }>> = {
  cpu: [{ key: 'passmark_cpu', label: 'PassMark CPU Mark', weight: 1.0 }],
  gpu: [{ key: 'passmark_gpu', label: 'PassMark G3D Mark', weight: 1.0 }],
  ram: [
    { key: 'mhz', label: 'Частота памяти (МГц)', weight: 0.4 },
    { key: 'per_stick_gb', label: 'Объём 1 модуля (ГБ / планка)', weight: 0.35 },
    { key: 'latency_ns', label: 'Тайминги / латентность (CL в нс)', weight: 0.25 },
  ],
  case: [
    { key: 'max_gpu_length_mm', label: 'Макс. длина видеокарты (мм)', weight: 0.3 },
    { key: 'max_cooler_height_mm', label: 'Макс. высота кулера (мм)', weight: 0.25 },
    { key: 'fans_included', label: 'Вентиляторы в комплекте', weight: 0.2 },
    { key: 'airflow_tier', label: 'Продуваемость шасси', weight: 0.15 },
    { key: 'radiators_psu', label: 'Поддержка СЖО и длина БП', weight: 0.1 },
  ],
  mobo: [
    { key: 'vrm_tier', label: 'Подсистема питания VRM', weight: 0.35 },
    { key: 'm2_slots', label: 'Количество слотов M.2', weight: 0.2 },
    { key: 'ram_subsystem', label: 'DDR5 / слоты / макс. ОЗУ', weight: 0.2 },
    { key: 'pcie_gen', label: 'Версия PCIe (3.0 / 4.0 / 5.0)', weight: 0.15 },
    { key: 'has_wifi', label: 'Встроенный Wi-Fi', weight: 0.1 },
  ],
  ssd: [
    { key: 'gb', label: 'Объём накопителя (лог. шкала)', weight: 0.35 },
    { key: 'read_mbs', label: 'Скорость чтения (МБ/с)', weight: 0.3 },
    { key: 'tbw', label: 'Ресурс записи (TBW)', weight: 0.2 },
    { key: 'dram_pcie', label: 'DRAM-кэш и PCIe', weight: 0.15 },
  ],
  psu: [
    { key: 'psu_tier', label: 'Класс схемотехники (Tier)', weight: 0.35 },
    { key: 'wattage', label: 'Мощность (Вт)', weight: 0.25 },
    { key: 'efficiency', label: 'Сертификат КПД (80+)', weight: 0.2 },
    { key: 'has_12vhpwr', label: 'Разъём ATX 3.0/3.1 12V-2x6', weight: 0.12 },
    { key: 'modular', label: 'Модульные кабели', weight: 0.08 },
  ],
  cooler: [
    { key: 'tdp_rating', label: 'Рассеиваемый теплопакет (TDP)', weight: 0.5 },
    { key: 'noise_dba', label: 'Уровень шума (дБА)', weight: 0.3 },
    { key: 'sockets_rad', label: 'Сокеты и формат радиатора', weight: 0.2 },
  ],
  hdd: [
    { key: 'gb', label: 'Объём (ГБ)', weight: 0.7 },
    { key: 'rpm', label: 'Скорость шпинделя (об/мин)', weight: 0.3 },
  ],
};

function clamp(lo: number, hi: number, val: number): number {
  return Math.max(lo, Math.min(hi, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

const GPU_TITLE_PASSMARK: Array<[RegExp, number]> = [
  [/rtx\s*pro\s*6000.*max-?q/i, 38800],
  [/rtx\s*pro\s*6000/i, 41200],
  [/rtx\s*6000\s*ada/i, 38200],
  [/rtx\s*pro\s*5000/i, 36800],
  [/rtx\s*5000\s*ada/i, 34200],
  [/rtx\s*(?:pro\s*)?4500(?:\s*ada)?/i, 29500],
  [/rtx\s*(?:pro\s*)?4000(?:\s*ada)?/i, 24500],
  [/rtx\s*a6000/i, 28100],
  [/rtx\s*a5000/i, 24800],
  [/rtx\s*a4000/i, 20200],
  [/rtx\s*5090/i, 39047],
  [/rtx\s*5080/i, 35652],
  [/rtx\s*5070\s*ti/i, 32340],
  [/rtx\s*5070/i, 28688],
  [/rtx\s*5060\s*ti/i, 22150],
  [/rtx\s*5060/i, 20568],
  [/rtx\s*5050/i, 16667],
  [/rtx\s*4090/i, 38600],
  [/rtx\s*4080\s*super/i, 35100],
  [/rtx\s*4080/i, 34500],
  [/rtx\s*4070\s*ti\s*super/i, 32600],
  [/rtx\s*4070\s*ti/i, 31800],
  [/rtx\s*4070\s*super/i, 29800],
  [/rtx\s*4070/i, 26900],
  [/rtx\s*4060\s*ti/i, 22600],
  [/rtx\s*4060/i, 19474],
  [/rtx\s*3090/i, 26800],
  [/rtx\s*3080/i, 25000],
  [/rtx\s*3070\s*ti/i, 23200],
  [/rtx\s*3070/i, 22500],
  [/rtx\s*3060\s*ti/i, 20500],
  [/rtx\s*3060/i, 16693],
  [/rtx\s*3050/i, 12444],
  [/rtx\s*2060\s*super/i, 16300],
  [/rtx\s*2060/i, 14100],
  [/gtx\s*1660\s*(?:ti|super)/i, 12800],
  [/gtx\s*1660/i, 12200],
  [/gtx\s*1650\s*super/i, 10100],
  [/gtx\s*1650/i, 7800],
  [/gtx\s*1060/i, 9900],
  [/gtx\s*1050/i, 5500],
  [/gtx\s*750\s*ti/i, 3890],
  [/gtx\s*750\b/i, 3290],
  [/gt\s*1030/i, 2550],
  [/gt\s*740\b/i, 1620],
  [/gt\s*730/i, 850],
  [/gt\s*710/i, 550],
  [/gt\s*610\b/i, 270],
  [/gt\s*420\b/i, 240],
  [/geforce\s*210|\bg210\b/i, 180],
  [/rx\s*9070\s*xt/i, 26930],
  [/rx\s*9070\s*gre/i, 22981],
  [/rx\s*9070/i, 25382],
  [/rx\s*9060\s*xt/i, 19950],
  [/rx\s*9060/i, 18200],
  [/rx\s*7900\s*xtx/i, 31500],
  [/rx\s*7900\s*xt/i, 28800],
  [/rx\s*7900\s*gre/i, 25800],
  [/rx\s*7800\s*xt/i, 24500],
  [/rx\s*7700\s*xt/i, 22500],
  [/rx\s*7650\s*gre/i, 17895],
  [/rx\s*7600/i, 16447],
  [/rx\s*6750|rx\s*6700/i, 19600],
  [/rx\s*6650|rx\s*6600/i, 15500],
  [/rx\s*6500/i, 9600],
  [/rx\s*6400/i, 6900],
  [/rx\s*580|rx\s*570/i, 8400],
  [/rx\s*560\b/i, 4550],
  [/rx\s*550/i, 1800],
  [/r9\s*370\b/i, 4720],
  [/r7\s*350\b/i, 1240],
  [/r7\s*240\b/i, 920],
  [/r5\s*230\b|r5\s*220\b/i, 420],
  [/radeon\s*(?:ai\s*pro|pro\s*ai)\s*r9700/i, 27750],
  [/arc\s*pro\s*b70/i, 22500],
  [/arc\s*b580/i, 16800],
  [/arc\s*a770/i, 14500],
  [/arc\s*a750/i, 13400],
  [/arc\s*a580/i, 11800],
  [/arc\s*a380/i, 6500],
];

const CPU_TITLE_PASSMARK: Array<[RegExp, number]> = [
  [/9950x3d/i, 70100],
  [/9950x/i, 65650],
  [/9900x/i, 54300],
  [/9800x3d/i, 39913],
  [/9700x/i, 36900],
  [/9600x/i, 30000],
  [/7950x3d|7950x/i, 62500],
  [/7900x3d|7900x/i, 51200],
  [/7900\b/i, 48800],
  [/7800x3d/i, 34280],
  [/7700x/i, 35450],
  [/7700\b/i, 34300],
  [/7600x/i, 28250],
  [/7600\b/i, 26950],
  [/7500f/i, 26487],
  [/8700g/i, 31500],
  [/8600g/i, 25200],
  [/8500g/i, 21500],
  [/8400f/i, 24300],
  [/5950x/i, 45600],
  [/5900x/i, 39200],
  [/5800x3d|5800x/i, 28400],
  [/5700x3d/i, 26307],
  [/5700x/i, 26536],
  [/5700g/i, 24500],
  [/5600gt|5600g/i, 19850],
  [/5600x/i, 21900],
  [/5600\b/i, 21450],
  [/5500gt/i, 20200],
  [/5500\b/i, 19000],
  [/4600g|4500\b/i, 15800],
  [/3600\b/i, 17700],
  [/ultra\s*9\s*285/i, 67200],
  [/ultra\s*7\s*265/i, 58450],
  [/ultra\s*5\s*245/i, 43008],
  [/ultra\s*5\s*225/i, 30926],
  [/14900/i, 58000],
  [/14700/i, 51900],
  [/14600/i, 38203],
  [/14400/i, 25374],
  [/14100/i, 15200],
  [/13900/i, 56500],
  [/13700/i, 45500],
  [/13600/i, 37278],
  [/13400/i, 24871],
  [/13100/i, 14600],
  [/12900/i, 41500],
  [/12700/i, 33800],
  [/12600/i, 27491],
  [/12400/i, 19511],
  [/12100/i, 13948],
  [/11700/i, 21000],
  [/11400/i, 17100],
  [/10700/i, 16800],
  [/10400/i, 12300],
  [/10100/i, 8800],
  [/xeon\s*silver\s*4110\b/i, 10165],
  [/pentium.*g7400/i, 6800],
  [/pentium.*g6400|pentium/i, 5100],
  [/celeron.*g6900/i, 4471],
  [/celeron.*g5905|celeron/i, 2762],
  [/athlon\s*3000g|athlon\s*300ge|athlon/i, 4500],
];

export function estimatePassMarkFromTitle(category: string, name: string, specs: Record<string, unknown>): number {
  const txt = name || '';
  if (category === 'gpu') {
    for (const [re, score] of GPU_TITLE_PASSMARK) {
      if (re.test(txt)) return score;
    }
    const vram = Number(specs.vram_gb ?? 2);
    if (vram >= 16) return 20000;
    if (vram >= 12) return 16500;
    if (vram >= 8) return 13000;
    if (vram >= 4) return 5500;
    return 800;
  }
  if (category === 'cpu') {
    for (const [re, score] of CPU_TITLE_PASSMARK) {
      if (re.test(txt)) return score;
    }
    const cores = Number(specs.cores ?? 4);
    return Math.max(2000, cores * 2600);
  }
  return 0;
}

export function computeRawComponentScore(item: ComponentItem): { raw_score: number; score_source: ScoreSource } {
  const cat = String(item.category);
  const s = item.specs || {};
  const b = item.benchmarks || {};

  if (cat === 'cpu') {
    const pm = Number(b.passmark_score ?? PASSMARK_CPU_SCORES[item.id] ?? 0);
    return {
      raw_score: pm > 0 ? pm : estimatePassMarkFromTitle('cpu', item.name, s),
      score_source: 'passmark_cpu',
    };
  }

  if (cat === 'gpu') {
    const pm = Number(b.passmark_score ?? PASSMARK_GPU_SCORES[item.id] ?? 0);
    return {
      raw_score: pm > 0 ? pm : estimatePassMarkFromTitle('gpu', item.name, s),
      score_source: 'passmark_gpu',
    };
  }

  if (cat === 'ram') {
    const ramType = String(s.ram_type || 'DDR4').toUpperCase();
    const defMhz = ramType === 'DDR5' ? 5600 : ramType === 'DDR3' ? 1600 : 3200;
    const defCl = ramType === 'DDR5' ? 36 : ramType === 'DDR3' ? 11 : 16;
    const mhz = Number(s.mhz ?? defMhz);
    const totalGb = Number(s.gb ?? 16);
    const sticks = Math.max(1, Number(s.sticks ?? 2));
    // Deliberately evaluates per-module capacity (not total stick count, not RGB)
    const perStickGb = totalGb / sticks;
    const cl = Number(s.cl ?? defCl);
    const ns = (2000 * cl) / Math.max(800, mhz);

    const freqScore = Math.min(100, (mhz / 7200) * 100);
    const capScore = Math.min(100, (perStickGb / 32) * 100);
    const latScore = clamp(0, 100, ((18 - ns) / 10) * 100);
    return {
      raw_score: round1(0.4 * freqScore + 0.35 * capScore + 0.25 * latScore),
      score_source: 'weighted_specs',
    };
  }

  if (cat === 'case') {
    const gpuMm = Number(s.max_gpu_length_mm ?? 300);
    const coolMm = Number(s.max_cooler_height_mm ?? 155);
    const fans = Number(s.fans_included ?? 1);
    const air = Number(s.airflow_tier ?? 2);
    const rads = Array.isArray(s.supported_radiators) ? s.supported_radiators.map(Number) : [];
    const psuMm = Number(s.max_psu_length_mm ?? 165);

    const gpuS = clamp(0, 100, ((gpuMm - 220) / 220) * 100);
    const coolS = clamp(0, 100, ((coolMm - 130) / 60) * 100);
    const fanS = Math.min(100, (fans / 4) * 100);
    const airS = clamp(0, 100, (air / 4) * 100);
    const radS = rads.includes(360) ? 100 : rads.includes(280) || rads.includes(240) ? 65 : 20;
    const psuS = clamp(0, 100, ((psuMm - 140) / 80) * 100);
    return {
      raw_score: round1(0.3 * gpuS + 0.25 * coolS + 0.2 * fanS + 0.15 * airS + 0.1 * (0.6 * radS + 0.4 * psuS)),
      score_source: 'weighted_specs',
    };
  }

  if (cat === 'mobo') {
    const vrm = Number(s.vrm_tier ?? 2);
    const m2 = Number(s.m2_slots ?? 1);
    const pcie = Number(s.pcie_gen ?? 4);
    const isDdr5 = String(s.ram_type || '').toUpperCase() === 'DDR5';
    const slots = Number(s.ram_slots ?? 2);
    const maxRam = Number(s.max_ram_gb ?? 128);
    const wifi = Boolean(s.has_wifi);

    const vrmS = clamp(0, 100, (vrm / 5) * 100);
    const m2S = Math.min(100, (m2 / 4) * 100);
    const pcieS = pcie >= 5 ? 100 : pcie === 4 ? 72 : 40;
    const ramSubS =
      0.45 * (isDdr5 ? 100 : 60) + 0.35 * (slots >= 4 ? 100 : 50) + 0.2 * Math.min(100, (maxRam / 256) * 100);
    const wifiS = wifi ? 100 : 35;
    return {
      raw_score: round1(0.35 * vrmS + 0.2 * m2S + 0.2 * ramSubS + 0.15 * pcieS + 0.1 * wifiS),
      score_source: 'weighted_specs',
    };
  }

  if (cat === 'ssd') {
    const gb = Number(s.gb ?? 500);
    const pcie = Number(s.pcie_gen ?? 4);
    const read = Number(s.read_mbs ?? (pcie >= 5 ? 12000 : pcie === 4 ? 5000 : 2500));
    const tbw = Number(s.tbw ?? Math.round(gb * 0.5));
    const hasDram = Boolean(s.has_dram);

    const capS = clamp(10, 100, (Math.log2(Math.max(250, gb) / 250) / Math.log2(4000 / 250)) * 100);
    const readS = Math.min(100, (read / 14000) * 100);
    const tbwS = Math.min(100, (tbw / 2400) * 100);
    const dramPcieS = 0.6 * (hasDram ? 100 : 40) + 0.4 * (pcie >= 5 ? 100 : pcie === 4 ? 75 : 45);
    return {
      raw_score: round1(0.35 * capS + 0.3 * readS + 0.2 * tbwS + 0.15 * dramPcieS),
      score_source: 'weighted_specs',
    };
  }

  if (cat === 'psu') {
    const tier = Number(s.psu_tier ?? 2);
    const watt = Number(s.wattage ?? 550);
    const eff = String(s.efficiency || '').toLowerCase();
    const effS =
      eff.includes('plat') || eff.includes('titan')
        ? 100
        : eff.includes('gold') && !eff.includes('bronze')
          ? 88
          : eff.includes('bronze/gold')
            ? 72
            : eff.includes('bronze')
              ? 64
              : eff.includes('white')
                ? 45
                : eff.includes('no')
                  ? 10
                  : 58;
    const tierS = tier <= 1 ? 10 : clamp(0, 100, (tier / 5) * 100);
    const wattS = Math.min(100, (watt / 1200) * 100);
    const pwr12S = s.has_12vhpwr ? 100 : 30;
    const modS = s.modular ? 100 : 45;
    return {
      raw_score: round1(0.35 * tierS + 0.25 * wattS + 0.2 * effS + 0.12 * pwr12S + 0.08 * modS),
      score_source: 'weighted_specs',
    };
  }

  if (cat === 'cooler') {
    const tdp = Number(s.tdp_rating ?? (Number(s.radiator_mm ?? 0) >= 360 ? 320 : Number(s.radiator_mm ?? 0) >= 240 ? 250 : 150));
    const dba = Number(s.noise_dba ?? 29);
    const rad = Number(s.radiator_mm ?? 0);
    const socks = Array.isArray(s.supported_sockets) ? s.supported_sockets.length : 4;

    const tdpS = Math.min(100, (tdp / 330) * 100);
    const noiseS = clamp(15, 100, ((38 - dba) / 18) * 100);
    const compatS =
      0.6 * Math.min(100, (socks / 4) * 100) +
      0.4 * (rad >= 360 ? 100 : rad >= 280 ? 92 : rad >= 240 ? 80 : 65);
    return {
      raw_score: round1(0.5 * tdpS + 0.3 * noiseS + 0.2 * compatS),
      score_source: 'weighted_specs',
    };
  }

  if (cat === 'hdd') {
    const gb = Number(s.gb ?? 1000);
    const rpm = Number(s.rpm ?? 5400);
    return {
      raw_score: round1(0.7 * Math.min(100, (gb / 16000) * 100) + 0.3 * (rpm >= 7200 ? 100 : 55)),
      score_source: 'weighted_specs',
    };
  }

  const ov = Number(b.overall_score ?? b.quality ?? b.reliability ?? b.cooling_quality ?? b.case_quality ?? 50);
  return { raw_score: clamp(1, 100, ov), score_source: 'catalog_specs' };
}

export function computeCatalogAnalytics(byCategory: Record<string, ComponentItem[]>): AnalyticsMap {
  const result: AnalyticsMap = new Map();

  for (const items of Object.values(byCategory)) {
    if (!items || !items.length) continue;

    const rawEntries = items.map((it) => {
      const { raw_score, score_source } = computeRawComponentScore(it);
      return { item: it, raw_score, score_source };
    });

    const refPool = rawEntries.filter((e) => !e.item.is_trap && e.item.in_stock && e.item.price > 0);
    const scorePool = refPool.length ? refPool : rawEntries;
    const maxRawScore = Math.max(1e-6, ...scorePool.map((e) => e.raw_score));

    const scoredEntries = rawEntries.map((e) => {
      const score = clamp(0, 100, round1((100 * e.raw_score) / maxRawScore));
      const rawBenefit = e.item.price > 0 ? score / e.item.price : 0;
      return { ...e, score, raw_benefit: rawBenefit };
    });

    const benPool = scoredEntries.filter((e) => !e.item.is_trap && e.item.in_stock && e.item.price > 0);
    const activeBenPool = benPool.length ? benPool : scoredEntries.filter((e) => e.item.price > 0);
    const maxRawBenefit = Math.max(1e-9, ...activeBenPool.map((e) => e.raw_benefit));

    for (const e of scoredEntries) {
      const benefit = e.item.price > 0 ? clamp(0, 100, round1((100 * e.raw_benefit) / maxRawBenefit)) : 0;
      result.set(e.item.id, {
        raw_score: Math.round(e.raw_score * 10) / 10,
        score: e.score,
        raw_benefit: e.raw_benefit,
        benefit,
        score_source: e.score_source,
      });
    }
  }

  if (byCategory.cpu?.length && byCategory.gpu?.length) {
    const activeCpus = byCategory.cpu.filter((c) => c.in_stock && c.price > 0 && !c.is_trap);
    const activeGpus = byCategory.gpu.filter((g) => g.in_stock && g.price > 0 && !g.is_trap);
    if (activeCpus.length && activeGpus.length) {
      const { cpus, gpus } = buildDeduplicatedHeatmapAxes(activeCpus, activeGpus, result);
      result.heatmapNormBounds = computeHeatmapNormBounds(cpus, gpus);
    }
  }

  return result;
}

const FALLBACK_REF_BEN_PER_1K: Record<string, number> = {
  cpu: 4.8,
  gpu: 1.6,
  ram: 11.5,
  case: 14.5,
  mobo: 7.5,
  ssd: 11.0,
  psu: 13.5,
  cooler: 30.0,
  hdd: 10.0,
  monitor: 4.5,
  laptop: 1.1,
};

export function getItemAnalytics(item: ComponentItem, analyticsMap?: AnalyticsMap): ItemAnalytics {
  const hit = analyticsMap?.get(item.id) ?? item.analytics;
  if (hit) return hit;

  const b = (item.benchmarks || {}) as Record<string, unknown>;
  const { raw_score, score_source } = computeRawComponentScore(item);
  if (typeof b.methodology_score === 'number' && typeof b.methodology_benefit === 'number') {
    const score = clamp(0, 100, round1(b.methodology_score));
    const benefit = clamp(0, 100, round1(b.methodology_benefit));
    return {
      raw_score: Math.round((typeof b.raw_score === 'number' ? b.raw_score : raw_score) * 10) / 10,
      score,
      raw_benefit: item.price > 0 ? score / item.price : 0,
      benefit,
      score_source: (typeof b.score_source === 'string' ? b.score_source : score_source) as ScoreSource,
    };
  }

  let score = Number(item.overall_score ?? 0);
  if (score <= 0 || score > 100) {
    if (item.category === 'cpu') score = clamp(0, 100, round1((100 * raw_score) / 70100));
    else if (item.category === 'gpu') score = clamp(0, 100, round1((100 * raw_score) / 39047));
    else score = clamp(0, 100, round1(raw_score));
  }
  const rawBenefit = item.price > 0 ? score / item.price : 0;
  const refPer1k = FALLBACK_REF_BEN_PER_1K[item.category] ?? 6.0;
  const benefit = item.price > 0 ? clamp(1, 100, round1((100 * (rawBenefit * 1000)) / refPer1k)) : 0;
  return {
    raw_score: Math.round(raw_score * 10) / 10,
    score: round1(score),
    raw_benefit: rawBenefit,
    benefit,
    score_source,
  };
}

export function withAnalytics(item: ComponentItem, analyticsMap?: AnalyticsMap): ComponentItem {
  const analytics = getItemAnalytics(item, analyticsMap);
  return {
    ...item,
    overall_score: analytics.score,
    value_index: analytics.benefit,
    analytics,
  };
}

export const GPU_TO_CPU_TARGET = 1.25; // PassMark GPU >= 1.25 * PassMark CPU
export const OPTIMAL_DIFF_EPS = 250.0; // PassMark smoothing floor preventing 1/0 singularities
export const CURVE_BAND_MAX_PCT = 10.0; // Relative deviation band highlighting the 1.25 * CPU curve
export const CORRIDOR_GAP_MAX = 10.0;
export const RIDGE_GAP_MAX = 4.0;
export const DEFAULT_HEATMAP_NORM_BOUNDS: HeatmapNormBounds = {
  z_raw_min: 0.002,
  z_raw_max: 500.0,
  eps: OPTIMAL_DIFF_EPS,
};

export function computeRawHeatmapCellZ(
  rawCpu: number,
  cpuBenefit: number,
  rawGpu: number,
  gpuBenefit: number,
  eps = OPTIMAL_DIFF_EPS
): {
  z_raw: number;
  pair_benefit: number;
  optimal_factor: number;
  abs_diff: number;
} {
  const cpu = Math.max(0, Number(rawCpu) || 0);
  const gpu = Math.max(0, Number(rawGpu) || 0);
  const bCpu = Math.max(0, Number(cpuBenefit) || 0);
  const bGpu = Math.max(0, Number(gpuBenefit) || 0);
  const absDiff = Math.abs(cpu * GPU_TO_CPU_TARGET - gpu);
  const safeEps = Math.max(1e-6, Number(eps) || OPTIMAL_DIFF_EPS);
  const optimalFactor = Math.sqrt(1 / Math.max(safeEps, absDiff));
  const pairBenefit = bCpu * bGpu;
  const zRaw = pairBenefit * optimalFactor;
  return {
    z_raw: zRaw,
    pair_benefit: round1(pairBenefit),
    optimal_factor: optimalFactor,
    abs_diff: round1(absDiff),
  };
}

export function normalizeHeatmapZ(
  zRaw: number,
  bounds: HeatmapNormBounds = DEFAULT_HEATMAP_NORM_BOUNDS
): number {
  const v = Number(zRaw) || 0;
  if (v <= 0) return 0;
  const lo = Math.log1p(Math.max(0, Number(bounds.z_raw_min) || 0));
  const hi = Math.log1p(Math.max((Number(bounds.z_raw_min) || 0) + 1e-6, Number(bounds.z_raw_max) || 1));
  if (hi <= lo + 1e-9) return 100;
  const t = clamp(0, 1, (Math.log1p(v) - lo) / (hi - lo));
  return clamp(0.1, 100, round1(100 * t));
}

export function computeHeatmapNormBounds(
  cpus: Array<Pick<ItemAnalytics, 'raw_score' | 'benefit'>>,
  gpus: Array<Pick<ItemAnalytics, 'raw_score' | 'benefit'>>,
  eps = OPTIMAL_DIFF_EPS
): HeatmapNormBounds {
  const safeEps = Math.max(1e-6, Number(eps) || OPTIMAL_DIFF_EPS);
  let minRaw = Infinity;
  let maxRaw = 0;

  for (let ci = 0; ci < cpus.length; ci++) {
    const c = cpus[ci];
    const cBen = Math.max(0, Number(c.benefit) || 0);
    if (cBen <= 0) continue;
    const cTarget = Math.max(0, Number(c.raw_score) || 0) * GPU_TO_CPU_TARGET;
    for (let gi = 0; gi < gpus.length; gi++) {
      const g = gpus[gi];
      const gBen = Math.max(0, Number(g.benefit) || 0);
      if (gBen <= 0) continue;
      const absDiff = Math.abs(cTarget - Math.max(0, Number(g.raw_score) || 0));
      const zRaw = cBen * gBen * Math.sqrt(1 / Math.max(safeEps, absDiff));
      if (zRaw > 0) {
        if (zRaw < minRaw) minRaw = zRaw;
        if (zRaw > maxRaw) maxRaw = zRaw;
      }
    }
  }

  if (!Number.isFinite(minRaw) || maxRaw <= 0) {
    return { ...DEFAULT_HEATMAP_NORM_BOUNDS, eps: safeEps };
  }
  return {
    z_raw_min: minRaw,
    z_raw_max: maxRaw,
    eps: safeEps,
  };
}

export function evaluateCpuGpuBalance(rawCpu: number, rawGpu: number): CpuGpuBalanceEval {
  const cpu = Math.max(0, Number(rawCpu) || 0);
  const gpu = Math.max(0, Number(rawGpu) || 0);
  const exactTargetGpu = cpu * GPU_TO_CPU_TARGET;
  const targetGpu = Math.round(exactTargetGpu);
  const targetCpu = Math.round(gpu / GPU_TO_CPU_TARGET);
  const absDiff = Math.abs(exactTargetGpu - gpu);
  const ref = Math.max(1, exactTargetGpu);
  const diff = round1((absDiff / ref) * 100);
  const perfOptimal = gpu > 0 && gpu + 1e-6 >= exactTargetGpu;
  const optimalFactor = Math.sqrt(1 / Math.max(OPTIMAL_DIFF_EPS, absDiff));

  const corridorLo = targetGpu;
  const corridorHi = Math.round(cpu / 0.75);
  let gapRaw = 0;
  if (gpu < corridorLo) gapRaw = corridorLo - gpu;
  else if (gpu > corridorHi) gapRaw = gpu - corridorHi;

  const corridorGap = round1((gapRaw / ref) * 100);
  const inCorridor = corridorGap <= CORRIDOR_GAP_MAX;
  const ratio = cpu / Math.max(1, gpu);

  let status = 'Ниже порога GPU ≥ 1,25 × CPU';
  if (diff <= 5) {
    status = 'На кривой оптимума (GPU ≈ 1,25 × CPU)';
  } else if (perfOptimal && corridorGap <= CORRIDOR_GAP_MAX) {
    status = 'Оптимально по производительности (GPU ≥ 1,25 × CPU)';
  } else if (perfOptimal && corridorGap <= 24) {
    status = 'Запас по GPU (GPU > 1,25 × CPU)';
  } else if (perfOptimal) {
    status = 'Ботлнек CPU (GPU значительно выше 1,25 × CPU)';
  } else if (diff <= CORRIDOR_GAP_MAX) {
    status = 'Близко к порогу 1,25 × CPU';
  }

  return {
    score_cpu: Math.round(cpu),
    score_gpu: Math.round(gpu),
    target_gpu: targetGpu,
    target_cpu: targetCpu,
    abs_diff: round1(absDiff),
    diff,
    perf_optimal: perfOptimal,
    optimal_factor: Math.round(optimalFactor * 10000) / 10000,
    corridor_lo: corridorLo,
    corridor_hi: corridorHi,
    corridor_gap: corridorGap,
    in_corridor: inCorridor,
    ratio,
    status,
  };
}

export function computeHeatmapCellZ(
  cpuAnalytics: Pick<ItemAnalytics, 'raw_score' | 'benefit'>,
  gpuAnalytics: Pick<ItemAnalytics, 'raw_score' | 'benefit'>,
  normBounds: HeatmapNormBounds = DEFAULT_HEATMAP_NORM_BOUNDS
): {
  z: number;
  z_raw: number;
  pair_benefit: number;
  optimal_factor: number;
  perf_optimal: boolean;
  on_curve: boolean;
  diff: number;
  balance_factor: number;
  target_gpu: number;
  target_cpu: number;
  corridor_gap: number;
  in_corridor: boolean;
} {
  const bal = evaluateCpuGpuBalance(cpuAnalytics.raw_score, gpuAnalytics.raw_score);
  const rawCalc = computeRawHeatmapCellZ(
    cpuAnalytics.raw_score,
    cpuAnalytics.benefit,
    gpuAnalytics.raw_score,
    gpuAnalytics.benefit,
    normBounds.eps
  );
  const z = normalizeHeatmapZ(rawCalc.z_raw, normBounds);
  const optRounded = Math.round(rawCalc.optimal_factor * 10000) / 10000;
  return {
    z,
    z_raw: Math.round(rawCalc.z_raw * 1000) / 1000,
    pair_benefit: rawCalc.pair_benefit,
    optimal_factor: optRounded,
    perf_optimal: bal.perf_optimal,
    on_curve: bal.diff <= CURVE_BAND_MAX_PCT,
    diff: bal.diff,
    balance_factor: optRounded,
    target_gpu: bal.target_gpu,
    target_cpu: bal.target_cpu,
    corridor_gap: bal.corridor_gap,
    in_corridor: bal.perf_optimal,
  };
}

export interface HeatmapOptions {
  cpu_brand?: string;
  gpu_brand?: string;
  max_pair_price?: number;
  include_traps?: boolean;
  compact?: boolean;
  support_baseline?: number;
}

function capHeatmapAxis(items: HeatmapAxisItem[], maxLen: number): HeatmapAxisItem[] {
  if (items.length <= maxLen) return items;

  const deduped = new Map<string, HeatmapAxisItem>();
  for (const it of items) {
    const key = `${it.brand.toLowerCase()}|${Math.round(it.raw_score)}`;
    const prev = deduped.get(key);
    if (!prev || it.price < prev.price) {
      deduped.set(key, it);
    }
  }

  const pool = [...deduped.values()].sort((a, b) => b.score - a.score || a.price - b.price);
  if (pool.length <= maxLen) return pool;

  const sampled: HeatmapAxisItem[] = [];
  let lastIdx = -1;
  for (let i = 0; i < maxLen; i++) {
    const idx = Math.min(pool.length - 1, Math.floor((i * (pool.length - 1)) / (maxLen - 1)));
    if (idx > lastIdx) {
      sampled.push(pool[idx]);
      lastIdx = idx;
    }
  }
  return sampled;
}

function normalizeHeatmapCpuKey(brand: string, name: string): string {
  let s = String(name || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/^процессор\s+/, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(oem|box|mpk|tray|wof|woz|bulk|retail|кулер|с\s+кулером|без\s+кулера|w\/o\s+cooler|processor)\b/g, ' ')
    .replace(/\b(intel|amd)\b/g, ' ')
    .replace(/\b(i[3579])\s+(\d{4,5}[a-z]{0,3})\b/g, '$1-$2');
  // Match canonical combined SKU labels like "5600G / 5600GT", "7600 / 7600X", "265KF / 265K"
  if (s.includes('/')) {
    s = s.split('/')[0];
  }
  s = s.replace(/[^a-z0-9]+/g, ' ').trim();
  if (s === 'core ultra 7 265k' || s === 'core ultra 7 265kf') s = 'core ultra 7 265kf';
  if (s === 'ryzen 5 5600gt' || s === 'ryzen 5 5600g') s = 'ryzen 5 5600g';
  if (s === 'ryzen 5 7600x' || s === 'ryzen 5 7600') s = 'ryzen 5 7600';
  if (s === 'celeron g6900' || s === 'celeron g5905') s = 'celeron g5905';

  let br = String(brand || '').toLowerCase().trim();
  if (/\b(ryzen|athlon|epyc|threadripper|fx)\b/.test(s)) br = 'amd';
  else if (/\b(core|xeon|celeron|pentium|i[3579])\b/.test(s)) br = 'intel';
  return `cpu:${br}:${s}`;
}

const GPU_CHIP_PATTERNS: Array<[RegExp, string, 'NVIDIA' | 'AMD' | 'Intel']> = [
  [/\brtx\s*pro\s*6000\b/i, 'RTX PRO 6000', 'NVIDIA'],
  [/\brtx\s*pro\s*5000\b/i, 'RTX PRO 5000', 'NVIDIA'],
  [/\brtx\s*pro\s*4500\b/i, 'RTX PRO 4500', 'NVIDIA'],
  [/\brtx\s*pro\s*4000\b/i, 'RTX PRO 4000', 'NVIDIA'],
  [/\brtx\s*pro\s*2000\b/i, 'RTX PRO 2000', 'NVIDIA'],
  [/\brtx\s*6000\s*ada\b/i, 'RTX 6000 Ada', 'NVIDIA'],
  [/\brtx\s*a?(\d{4})\b/i, '', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5090\s*d\b/i, 'RTX 5090 D', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5090\b/i, 'RTX 5090', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5080\b/i, 'RTX 5080', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5070\s*ti\b/i, 'RTX 5070 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5070\b/i, 'RTX 5070', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5060\s*ti\b/i, 'RTX 5060 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5060\b/i, 'RTX 5060', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*5050\b/i, 'RTX 5050', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4090\b/i, 'RTX 4090', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4080\s*super\b/i, 'RTX 4080 Super', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4080\b/i, 'RTX 4080', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4070\s*ti\s*super\b/i, 'RTX 4070 Ti Super', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4070\s*ti\b/i, 'RTX 4070 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4070\s*super\b/i, 'RTX 4070 Super', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4070\b/i, 'RTX 4070', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4060\s*ti\b/i, 'RTX 4060 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*4060\b/i, 'RTX 4060', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3090\s*ti\b/i, 'RTX 3090 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3090\b/i, 'RTX 3090', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3080\s*ti\b/i, 'RTX 3080 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3080\b/i, 'RTX 3080', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3070\s*ti\b/i, 'RTX 3070 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3070\b/i, 'RTX 3070', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3060\s*ti\b/i, 'RTX 3060 Ti', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3060\b/i, 'RTX 3060', 'NVIDIA'],
  [/\b(?:geforce\s+)?rtx\s*3050\b/i, 'RTX 3050', 'NVIDIA'],
  [/\bgtx\s*1660\s*(?:ti|super)\b/i, '', 'NVIDIA'],
  [/\bgtx\s*1660\b/i, 'GTX 1660', 'NVIDIA'],
  [/\bgtx\s*1650\b/i, 'GTX 1650', 'NVIDIA'],
  [/\bgtx\s*1050\s*ti\b/i, 'GTX 1050 Ti', 'NVIDIA'],
  [/\bgt\s*(1030|740|730|710|610|210)\b/i, '', 'NVIDIA'],
  [/\b(?:nvidia\s+)?(l40s|l40|l4)\b/i, '', 'NVIDIA'],
  [/\b(?:quadro\s+)?(t1000|t600|t400|p400|p620|p1000)\b/i, '', 'NVIDIA'],
  [/\brx\s*9070\s*xt\b/i, 'RX 9070 XT', 'AMD'],
  [/\brx\s*9070\s*gre\b/i, 'RX 9070 GRE', 'AMD'],
  [/\brx\s*9070\b/i, 'RX 9070', 'AMD'],
  [/\brx\s*9060\s*xt\b/i, 'RX 9060 XT', 'AMD'],
  [/\brx\s*9060\b/i, 'RX 9060', 'AMD'],
  [/\brx\s*7900\s*xtx\b/i, 'RX 7900 XTX', 'AMD'],
  [/\brx\s*7900\s*xt\b/i, 'RX 7900 XT', 'AMD'],
  [/\brx\s*7900\s*gre\b/i, 'RX 7900 GRE', 'AMD'],
  [/\brx\s*7800\s*xt\b/i, 'RX 7800 XT', 'AMD'],
  [/\brx\s*7700\s*xt\b/i, 'RX 7700 XT', 'AMD'],
  [/\brx\s*7650\s*gre\b/i, 'RX 7650 GRE', 'AMD'],
  [/\brx\s*7600\s*xt\b/i, 'RX 7600 XT', 'AMD'],
  [/\brx\s*7600\b/i, 'RX 7600', 'AMD'],
  [/\brx\s*6600\b/i, 'RX 6600', 'AMD'],
  [/\brx\s*6500\s*xt\b/i, 'RX 6500 XT', 'AMD'],
  [/\brx\s*6400\b/i, 'RX 6400', 'AMD'],
  [/\brx\s*5500\s*xt\b/i, 'RX 5500 XT', 'AMD'],
  [/\brx\s*5500\b/i, 'RX 5500', 'AMD'],
  [/\brx\s*590\s*gme\b/i, 'RX 590 GME', 'AMD'],
  [/\brx\s*(590|580|570|560|550)\b/i, '', 'AMD'],
  [/\b(?:radeon\s+)?(r7\s*350|r7\s*240|r5\s*230|r5\s*220)\b/i, '', 'AMD'],
  [/\barc\s*pro\s*([ab]\d{2,3}\w*)\b/i, '', 'Intel'],
  [/\barc\s*([ab]\d{3}\w*)\b/i, '', 'Intel'],
];

function extractGpuChipLabel(
  vendor: string,
  brand: string,
  name: string,
  specs: Record<string, unknown>
): { key: string; label: string } {
  const vramGb = Math.max(0, Number(specs.vram_gb ?? 0));
  const rawModel = String(specs.gpu_model || '').trim();
  const haystack = `${rawModel} ${name}`.replace(/ё/g, 'е');

  for (const [rePat, fixedChip, stdVendor] of GPU_CHIP_PATTERNS) {
    const m = haystack.match(rePat);
    if (!m) continue;
    let chip = fixedChip;
    if (!chip) {
      if (rePat.source.includes('rtx\\s*a')) chip = `RTX ${m[0].replace(/^rtx\s*/i, '').toUpperCase()}`;
      else if (rePat.source.includes('1660')) chip = m[0].replace(/\s+/g, ' ').toUpperCase().replace('SUPER', 'Super').replace('TI', 'Ti');
      else if (rePat.source.includes('gt\\s*')) chip = `GT ${m[1]}`;
      else if (rePat.source.includes('rx\\s*(')) chip = `RX ${m[1]}`;
      else if (rePat.source.includes('arc\\s*pro')) chip = `Arc Pro ${m[1].toUpperCase()}`;
      else if (rePat.source.includes('arc\\s*(')) chip = `Arc ${m[1].toUpperCase()}`;
      else chip = m[0].trim().toUpperCase().replace(/\s+/g, ' ');
    }
    const line =
      stdVendor === 'NVIDIA'
        ? /^(RTX|GTX|GT)\s+\d{3,4}/.test(chip) && !chip.startsWith('RTX 6000')
          ? `NVIDIA GeForce ${chip}`
          : `NVIDIA ${chip}`
        : stdVendor === 'AMD'
          ? `AMD Radeon ${chip}`
          : `Intel ${chip}`;
    const label = vramGb > 0 ? `${line} ${vramGb}GB` : line;
    const key = `${stdVendor.toLowerCase()}:${chip.toLowerCase().replace(/\s+/g, ' ')}:${vramGb}gb`;
    return { key, label };
  }

  const fallbackName = String(name || '')
    .toLowerCase()
    .replace(/^видеокарта\s+/, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const vLow = (vendor || brand || 'gpu').toLowerCase().trim();
  return {
    key: `${vLow}:${fallbackName}:${vramGb}gb`,
    label: name,
  };
}

function isCanonicalId(id: string): boolean {
  return !id.includes('_cd_') && !id.includes('_kns_') && !id.includes('_dns_');
}

function buildDeduplicatedHeatmapAxes(
  cpusRaw: ComponentItem[],
  gpusRaw: ComponentItem[],
  analyticsMap: AnalyticsMap
): { cpus: HeatmapAxisItem[]; gpus: HeatmapAxisItem[] } {
  const cpuGroups = new Map<string, HeatmapAxisItem[]>();
  for (const c of cpusRaw) {
    const a = getItemAnalytics(c, analyticsMap);
    const key = normalizeHeatmapCpuKey(c.brand, c.name);
    const item: HeatmapAxisItem = {
      id: c.id,
      name: c.name,
      brand: c.brand,
      price: c.price,
      raw_score: a.raw_score,
      score: a.score,
      benefit: a.benefit,
      tier: c.tier,
      cores: Number(c.specs.cores ?? 0),
      socket: String(c.specs.socket || ''),
    };
    const arr = cpuGroups.get(key) ?? [];
    arr.push(item);
    cpuGroups.set(key, arr);
  }

  const cpus: HeatmapAxisItem[] = [];
  for (const grp of cpuGroups.values()) {
    grp.sort(
      (a, b) =>
        a.price - b.price ||
        Number(isCanonicalId(b.id)) - Number(isCanonicalId(a.id)) ||
        b.raw_score - a.raw_score
    );
    const winner = grp[0];
    cpus.push({ ...winner, variants_count: grp.length });
  }
  cpus.sort((a, b) => b.raw_score - a.raw_score || a.price - b.price);

  const gpuGroups = new Map<string, { items: HeatmapAxisItem[]; chipLabel: string }>();
  for (const g of gpusRaw) {
    const a = getItemAnalytics(g, analyticsMap);
    const lowName = `${g.name || ''} ${g.brand || ''}`.toLowerCase();
    const rawVendor = String(g.specs.vendor || '').trim();
    const vendor =
      rawVendor ||
      (lowName.includes('nvidia') || lowName.includes('geforce') || lowName.includes('rtx') || lowName.includes('gtx') || lowName.includes('gt ') || lowName.includes('quadro')
        ? 'NVIDIA'
        : lowName.includes('radeon') || lowName.includes('rx ') || lowName.includes('amd')
          ? 'AMD'
          : lowName.includes('intel') || lowName.includes('arc')
            ? 'Intel'
            : g.brand || '');
    const { key, label } = extractGpuChipLabel(vendor, g.brand, g.name, g.specs);
    const item: HeatmapAxisItem = {
      id: g.id,
      name: g.name,
      brand: g.brand,
      vendor,
      price: g.price,
      raw_score: a.raw_score,
      score: a.score,
      benefit: a.benefit,
      tier: g.tier,
      vram_gb: Number(g.specs.vram_gb ?? 0),
    };
    const bucket = gpuGroups.get(key);
    if (bucket) bucket.items.push(item);
    else gpuGroups.set(key, { items: [item], chipLabel: label });
  }

  const gpus: HeatmapAxisItem[] = [];
  for (const { items: grp, chipLabel } of gpuGroups.values()) {
    grp.sort(
      (a, b) =>
        a.price - b.price ||
        Number(isCanonicalId(b.id)) - Number(isCanonicalId(a.id)) ||
        b.raw_score - a.raw_score
    );
    const winner = grp[0];
    const displayName = !isCanonicalId(winner.id) && grp.length > 1 ? chipLabel : winner.name;
    gpus.push({ ...winner, name: displayName, variants_count: grp.length });
  }
  const gpuNameCounts = new Map<string, number>();
  for (const g of gpus) {
    const k = g.name.trim().toLowerCase();
    gpuNameCounts.set(k, (gpuNameCounts.get(k) || 0) + 1);
  }
  for (const g of gpus) {
    if ((gpuNameCounts.get(g.name.trim().toLowerCase()) || 0) > 1 && (g.vram_gb || 0) > 0) {
      g.name = `${g.name} (${g.vram_gb}GB)`;
    }
  }
  gpus.sort((a, b) => b.raw_score - a.raw_score || a.price - b.price);
  return { cpus, gpus };
}

const HEATMAP_METHODOLOGY = {
  formula_z: 'Z = normalize_0_100(benefit_CPU × benefit_GPU × optimal(cpu, gpu))',
  formula_optimal: 'optimal(cpu, gpu) = sqrt(1 / |1,25 × score_cpu − score_gpu|)',
  formula_benefit: 'benefit_pair = benefit_CPU × benefit_GPU, где benefit = normalize_0_100(score / price)',
  gpu_target: 'PassMark GPU ≥ 1,25 × PassMark CPU',
  cpu_target: 'PassMark CPU ≤ PassMark GPU / 1,25',
  category_weights: CATEGORY_WEIGHTS,
};

export function buildCpuGpuHeatmap(
  catalog: Partial<Record<PcCategory, ComponentItem[]>>,
  opts: HeatmapOptions = {}
): HeatmapPayload {
  const analyticsMap = computeCatalogAnalytics({
    cpu: catalog.cpu || [],
    gpu: catalog.gpu || [],
  });
  const cpuBrand = (opts.cpu_brand || 'all').toLowerCase();
  const gpuBrand = (opts.gpu_brand || 'all').toLowerCase();
  const maxPairPrice = Number(opts.max_pair_price || 0);
  const includeTraps = Boolean(opts.include_traps);
  const compact = Boolean(opts.compact);

  const supportBaseline =
    opts.support_baseline !== undefined && opts.support_baseline > 0
      ? Math.round(opts.support_baseline)
      : (['mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'] as PcCategory[]).reduce((sum, cat) => {
          const items = (catalog[cat] || []).filter((x) => !x.is_trap && x.in_stock && x.price > 0);
          if (!items.length) return sum;
          return sum + Math.min(...items.map((x) => x.price));
        }, 0);

  const allCpusRaw = (catalog.cpu || []).filter((c) => c.in_stock && c.price > 0 && (includeTraps || !c.is_trap));
  const allGpusRaw = (catalog.gpu || []).filter((g) => g.in_stock && g.price > 0 && (includeTraps || !g.is_trap));

  const { cpus: allCpus, gpus: allGpus } = buildDeduplicatedHeatmapAxes(allCpusRaw, allGpusRaw, analyticsMap);
  const normBounds = computeHeatmapNormBounds(allCpus, allGpus);

  const cpus =
    cpuBrand !== 'all' && cpuBrand !== 'any'
      ? allCpus.filter((c) => c.brand.toLowerCase() === cpuBrand)
      : allCpus;
  const gpus =
    gpuBrand !== 'all' && gpuBrand !== 'any'
      ? allGpus.filter((g) => String(g.vendor || g.brand || '').toLowerCase() === gpuBrand)
      : allGpus;

  let maxZ = 0;
  const topPairs: HeatmapTopPair[] = [];
  const pushTop = (cand: HeatmapTopPair) => {
    if (topPairs.length < 8) {
      topPairs.push(cand);
      topPairs.sort((a, b) => b.z_raw - a.z_raw || b.z - a.z || a.diff - b.diff || a.pair_price - b.pair_price);
      return;
    }
    const worst = topPairs[topPairs.length - 1];
    if (
      cand.z_raw > worst.z_raw ||
      (cand.z_raw === worst.z_raw && (cand.diff < worst.diff || (cand.diff === worst.diff && cand.pair_price < worst.pair_price)))
    ) {
      topPairs[topPairs.length - 1] = cand;
      topPairs.sort((a, b) => b.z_raw - a.z_raw || b.z - a.z || a.diff - b.diff || a.pair_price - b.pair_price);
    }
  };

  if (compact) {
    for (let ci = 0; ci < cpus.length; ci++) {
      const c = cpus[ci];
      for (let gi = 0; gi < gpus.length; gi++) {
        const g = gpus[gi];
        const pairPrice = c.price + g.price;
        if (maxPairPrice > 0 && pairPrice > maxPairPrice) continue;
        const calc = computeHeatmapCellZ(c, g, normBounds);
        if (calc.z <= 0) continue;
        if (calc.z > maxZ) maxZ = calc.z;
        pushTop({
          cpu_id: c.id,
          gpu_id: g.id,
          z: calc.z,
          z_norm: calc.z,
          z_raw: calc.z_raw,
          pair_benefit: calc.pair_benefit,
          optimal_factor: calc.optimal_factor,
          perf_optimal: calc.perf_optimal,
          on_curve: calc.on_curve,
          diff: calc.diff,
          balance_factor: calc.balance_factor,
          corridor_gap: calc.corridor_gap,
          in_corridor: calc.perf_optimal,
          target_gpu: calc.target_gpu,
          target_cpu: calc.target_cpu,
          pair_price: pairPrice,
          est_build_price: pairPrice + supportBaseline,
          cpu_name: c.name,
          gpu_name: g.name,
          cpu_score: c.score,
          gpu_score: g.score,
          cpu_benefit: c.benefit,
          gpu_benefit: g.benefit,
          cpu_raw: c.raw_score,
          gpu_raw: g.raw_score,
        });
      }
    }

    return {
      ok: true,
      compact: true,
      support_baseline: supportBaseline,
      cpus,
      gpus,
      matrix: [],
      max_z: round1(maxZ),
      norm_bounds: normBounds,
      top_pairs: topPairs,
      methodology: HEATMAP_METHODOLOGY,
    };
  }

  // Guard Workers 128 MB memory limit when building full N×M JSON matrix for API consumers
  const matrixCpus = cpus.length * gpus.length > 30000 ? capHeatmapAxis(cpus, 150) : cpus;
  const matrixGpus = cpus.length * gpus.length > 30000 ? capHeatmapAxis(gpus, 150) : gpus;

  const matrix: HeatmapCell[][] = [];
  for (let ci = 0; ci < matrixCpus.length; ci++) {
    const c = matrixCpus[ci];
    const row: HeatmapCell[] = [];
    for (let gi = 0; gi < matrixGpus.length; gi++) {
      const g = matrixGpus[gi];
      const pairPrice = c.price + g.price;
      const calc = computeHeatmapCellZ(c, g, normBounds);
      const withinPrice = maxPairPrice <= 0 || pairPrice <= maxPairPrice;
      const z = withinPrice ? calc.z : 0;
      const zRaw = withinPrice ? calc.z_raw : 0;
      if (z > maxZ) maxZ = z;
      const cell: HeatmapCell = {
        cpu_id: c.id,
        gpu_id: g.id,
        z,
        z_norm: z,
        z_raw: zRaw,
        pair_benefit: calc.pair_benefit,
        optimal_factor: calc.optimal_factor,
        perf_optimal: calc.perf_optimal,
        on_curve: calc.on_curve,
        diff: calc.diff,
        balance_factor: calc.balance_factor,
        corridor_gap: calc.corridor_gap,
        in_corridor: calc.perf_optimal,
        target_gpu: calc.target_gpu,
        target_cpu: calc.target_cpu,
        pair_price: pairPrice,
        est_build_price: pairPrice + supportBaseline,
      };
      row.push(cell);
      if (z > 0) {
        pushTop({
          ...cell,
          cpu_name: c.name,
          gpu_name: g.name,
          cpu_score: c.score,
          gpu_score: g.score,
          cpu_benefit: c.benefit,
          gpu_benefit: g.benefit,
          cpu_raw: c.raw_score,
          gpu_raw: g.raw_score,
        });
      }
    }
    matrix.push(row);
  }

  return {
    ok: true,
    support_baseline: supportBaseline,
    cpus: matrixCpus,
    gpus: matrixGpus,
    matrix,
    max_z: round1(maxZ),
    norm_bounds: normBounds,
    top_pairs: topPairs,
    methodology: HEATMAP_METHODOLOGY,
  };
}
