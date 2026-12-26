import type { ComponentItem, PowerProfile, UserRequest } from './types';
import { type AnalyticsMap, type CpuGpuBalanceEval, computeHeatmapCellZ, evaluateCpuGpuBalance, getItemAnalytics } from './methodology';

interface ProfileCfg {
  w_gpu: number;
  w_cpu: number;
  w_ram: number;
  ideal_ratio: number;
  min_ratio: number;
  max_ratio: number;
  max_tier_gap: number;
  max_gpu_share: number;
  min_cpu_share: number;
  bottleneck_k: number;
  reverse_k: number;
}

const PROFILE_CONFIG: Record<string, ProfileCfg> = {
  gaming_1080p: { w_gpu: 0.55, w_cpu: 0.35, w_ram: 0.1, ideal_ratio: 0.8, min_ratio: 0.6, max_ratio: 1.35, max_tier_gap: 2, max_gpu_share: 0.72, min_cpu_share: 0.04, bottleneck_k: 45, reverse_k: 20 },
  gaming_1440p: { w_gpu: 0.58, w_cpu: 0.32, w_ram: 0.1, ideal_ratio: 0.8, min_ratio: 0.6, max_ratio: 1.35, max_tier_gap: 2, max_gpu_share: 0.74, min_cpu_share: 0.04, bottleneck_k: 45, reverse_k: 20 },
  gaming_4k: { w_gpu: 0.62, w_cpu: 0.28, w_ram: 0.1, ideal_ratio: 0.8, min_ratio: 0.58, max_ratio: 1.35, max_tier_gap: 2, max_gpu_share: 0.78, min_cpu_share: 0.04, bottleneck_k: 40, reverse_k: 18 },
  local_ai: { w_gpu: 0.62, w_cpu: 0.2, w_ram: 0.18, ideal_ratio: 0.8, min_ratio: 0.55, max_ratio: 1.75, max_tier_gap: 2, max_gpu_share: 0.8, min_cpu_share: 0.04, bottleneck_k: 36, reverse_k: 6 },
  workstation: { w_gpu: 0.45, w_cpu: 0.42, w_ram: 0.13, ideal_ratio: 0.8, min_ratio: 0.6, max_ratio: 1.45, max_tier_gap: 2, max_gpu_share: 0.72, min_cpu_share: 0.05, bottleneck_k: 40, reverse_k: 16 },
  office: { w_gpu: 0.14, w_cpu: 0.58, w_ram: 0.28, ideal_ratio: 0.8, min_ratio: 0.45, max_ratio: 2.5, max_tier_gap: 3, max_gpu_share: 0.55, min_cpu_share: 0.1, bottleneck_k: 10, reverse_k: 0 },
  all_round: { w_gpu: 0.52, w_cpu: 0.36, w_ram: 0.12, ideal_ratio: 0.8, min_ratio: 0.6, max_ratio: 1.45, max_tier_gap: 2, max_gpu_share: 0.74, min_cpu_share: 0.04, bottleneck_k: 42, reverse_k: 16 },
};

export function getProfileKey(req: UserRequest): string {
  return req.profile === 'gaming' ? `gaming_${req.resolution}` : req.profile;
}

export function getProfileCfg(req: UserRequest): ProfileCfg {
  return { ...PROFILE_CONFIG[getProfileKey(req)] };
}

export function scoreGpu(
  gpu: ComponentItem | null,
  req: UserRequest,
  cpu?: ComponentItem | null,
  analyticsMap?: AnalyticsMap
): number {
  if (!gpu) {
    if (cpu && cpu.specs.has_igpu) {
      const igpu = Number(cpu.specs.igpu_score ?? 25);
      return req.profile === 'office' ? Math.min(100, Math.round((80 + igpu * 0.3) * 10) / 10) : Math.max(5, igpu * 0.4);
    }
    return 1;
  }
  return getItemAnalytics(gpu, analyticsMap).score;
}

export function scoreCpu(
  cpu: ComponentItem,
  _req: UserRequest,
  analyticsMap?: AnalyticsMap
): number {
  return getItemAnalytics(cpu, analyticsMap).score;
}

export function scoreRam(
  ram: ComponentItem,
  _req: UserRequest,
  _gpu?: ComponentItem | null,
  analyticsMap?: AnalyticsMap
): number {
  return getItemAnalytics(ram, analyticsMap).score;
}

export function scoreSsd(
  ssd: ComponentItem,
  _req: UserRequest,
  analyticsMap?: AnalyticsMap
): number {
  return getItemAnalytics(ssd, analyticsMap).score;
}

export function computePeakPowerW(cpu: ComponentItem, gpu: ComponentItem | null): number {
  const cpuPl2 = Number(cpu.specs.pl2_tdp ?? cpu.specs.tdp ?? 65);
  const gpuTdp = gpu ? Number(gpu.specs.tdp ?? 0) : 0;
  return cpuPl2 + Math.round(gpuTdp * 1.2) + 80;
}

export function requiredPsuWattage(cpu: ComponentItem, gpu: ComponentItem | null): number {
  const peak = computePeakPowerW(cpu, gpu);
  return Math.ceil((peak * 1.22) / 50) * 50;
}

export function scoreReliability(
  cpu: ComponentItem,
  gpu: ComponentItem | null,
  mobo: ComponentItem,
  ssd: ComponentItem,
  psu: ComponentItem,
  cooler: ComponentItem,
  pcCase: ComponentItem,
  req: UserRequest
): number {
  const psuRel = Number(psu.benchmarks.reliability ?? 70);
  const peakW = computePeakPowerW(cpu, gpu);
  const psuW = Math.max(300, Number(psu.specs.wattage ?? 600));
  const loadRatio = peakW / psuW;
  const psuMargin =
    loadRatio >= 0.38 && loadRatio <= 0.72
      ? 100
      : loadRatio < 0.25 && req.profile === 'office'
        ? 78
        : loadRatio < 0.38
          ? 92
          : loadRatio <= 0.82
            ? 82
            : 50;
  const psuScore =
    req.profile === 'office' ? 0.7 * Math.min(84, psuRel) + 0.3 * psuMargin : 0.75 * psuRel + 0.25 * psuMargin;

  const vrmDelta = Number(mobo.specs.vrm_tier ?? 2) - Number(cpu.specs.required_vrm_tier ?? 2);
  const vrmBonus = vrmDelta >= 1 ? 10 : vrmDelta === 0 ? 0 : -40;
  const moboScore = Math.max(10, Math.min(100, Number(mobo.benchmarks.quality ?? 75) + vrmBonus));

  const cpuPl2 = Number(cpu.specs.pl2_tdp ?? 88);
  const coolerTdp = Number(cooler.specs.tdp_rating ?? 150);
  const noiseDba = Number(cooler.specs.noise_dba ?? 29);
  const coolQ = Number(cooler.benchmarks.cooling_quality ?? cooler.benchmarks.cooling ?? 75);
  const quietScore = Math.max(30, Math.min(100, 100 - (noiseDba - 22) * 5));
  let coolerScore = req.quiet_priority ? 0.45 * coolQ + 0.55 * quietScore : 0.7 * coolQ + 0.3 * quietScore;
  if (coolerTdp / Math.max(50, cpuPl2) < 1.25) coolerScore *= 0.65;

  const caseScore = Number(pcCase.benchmarks.case_quality ?? pcCase.benchmarks.airflow ?? 75);
  const ssdEnd = Number(ssd.benchmarks.endurance ?? 75);
  return 0.34 * psuScore + 0.24 * moboScore + 0.2 * coolerScore + 0.12 * caseScore + 0.1 * ssdEnd;
}

export function scoreUpgradability(
  cpu: ComponentItem,
  gpu: ComponentItem | null,
  mobo: ComponentItem,
  psu: ComponentItem,
  pcCase: ComponentItem
): number {
  const socketScores: Record<string, number> = { AM5: 100, LGA1851: 88, LGA1700: 42, AM4: 22 };
  const sockS = socketScores[String(mobo.specs.socket || '')] ?? 45;
  const ddr5Bonus = String(mobo.specs.ram_type || '').toUpperCase() === 'DDR5' ? 8 : 0;
  const vrmTier = Number(mobo.specs.vrm_tier ?? 2);
  const vrmBonus = vrmTier >= 4 ? 10 : vrmTier === 3 ? 5 : 0;
  const platformS = Math.min(100, sockS * 0.82 + ddr5Bonus + vrmBonus);

  const ramSlots = Number(mobo.specs.ram_slots ?? 2);
  const m2Slots = Number(mobo.specs.m2_slots ?? 1);
  const slotsS = Math.min(100, (ramSlots >= 4 ? 55 : 25) + Math.min(45, m2Slots * 18));

  const headroom = Number(psu.specs.wattage ?? 600) - computePeakPowerW(cpu, gpu);
  const psuTier = Number(psu.specs.psu_tier ?? 2);
  const psuUpg = Math.min(100, Math.max(15, (headroom / 350) * 72 + (psu.specs.has_12vhpwr ? 18 : 0) + (psuTier >= 3 ? 10 : 0)));

  const maxGpuLen = Number(pcCase.specs.max_gpu_length_mm ?? 300);
  const rads = Array.isArray(pcCase.specs.supported_radiators) ? pcCase.specs.supported_radiators : [];
  const aioRoom = rads.some((r) => Number(r) >= 360) ? 14 : rads.some((r) => Number(r) >= 240) ? 8 : 0;
  const caseUpg = Math.min(100, Math.max(25, ((maxGpuLen - 260) / 140) * 86 + aioRoom));

  return 0.4 * platformS + 0.22 * slotsS + 0.24 * psuUpg + 0.14 * caseUpg;
}

export interface TotalScores {
  s_gpu: number;
  s_cpu: number;
  s_ram: number;
  s_ssd: number;
  b_cpu: number;
  b_gpu: number;
  heart_z: number;
  corridor_gap: number;
  target_gpu: number;
  target_cpu: number;
  support_benefit: number;
  p_core: number;
  b_pen: number;
  pcie_pen: number;
  waste_pen: number;
  ratio: number;
  q_rel: number;
  q_upg: number;
  p_total: number;
  p_quiet_upg: number;
  value_score: number;
}

export function computeEffectiveBalanceGap(
  _rawCpu: number,
  rawGpu: number,
  bal: CpuGpuBalanceEval,
  req: UserRequest,
  gpu: ComponentItem | null
): { gap: number; ceilingSaturated: boolean } {
  if (!gpu || rawGpu <= 0) return { gap: 0, ceilingSaturated: false };

  // Direction 1: Weak CPU bottlenecking a strong GPU (always enforce strictly)
  if (rawGpu > bal.corridor_hi) {
    return { gap: bal.corridor_gap, ceilingSaturated: false };
  }

  // Direction 2: CPU has headroom above GPU target; a faster CPU never bottlenecks a GPU.
  // Relax / saturate penalty when GPU itself is already flagship/ceiling-tier or high-VRAM AI GPU.
  if (rawGpu < bal.corridor_lo) {
    const vramGb = Number(gpu.specs.vram_gb ?? 8);
    if (rawGpu >= 35000 || (req.profile === 'local_ai' && vramGb >= 24 && rawGpu >= 25000)) {
      return { gap: 0, ceilingSaturated: true };
    }
    if (rawGpu >= 27000) {
      if (req.profile === 'local_ai' || req.profile === 'workstation' || req.profile === 'all_round') {
        return { gap: Math.round(Math.min(18, bal.corridor_gap * 0.35) * 10) / 10, ceilingSaturated: false };
      }
      if (req.profile === 'gaming' && rawGpu >= 32000) {
        return { gap: Math.round(Math.min(16, bal.corridor_gap * 0.4) * 10) / 10, ceilingSaturated: false };
      }
    }
    if (req.profile === 'workstation' && rawGpu >= 20000) {
      return { gap: Math.round(bal.corridor_gap * 0.45 * 10) / 10, ceilingSaturated: false };
    }
  }

  return { gap: bal.corridor_gap, ceilingSaturated: false };
}

function computeTaskGpuScore(gpu: ComponentItem, sGpu: number, req: UserRequest): number {
  const vramGb = Number(gpu.specs.vram_gb ?? 8);
  const bw = Number(gpu.specs.mem_bw_gbs ?? 320);
  const vramScore = Math.max(0, Math.min(100, (Math.log2(Math.max(4, vramGb) / 4) / Math.log2(96 / 4)) * 100));
  const bwScore = Math.max(0, Math.min(100, (Math.min(1800, bw) / 1792) * 100));

  if (req.profile === 'local_ai') {
    const cudaFactor = gpu.specs.has_cuda ? 1.0 : req.prefer_cuda ? 0.72 : 0.88;
    let raw: number;
    if (req.ai_focus === 'training') {
      raw = 0.55 * vramScore + 0.15 * bwScore + 0.3 * sGpu;
    } else if (req.ai_focus === 'image_video') {
      raw = 0.4 * vramScore + 0.2 * bwScore + 0.4 * sGpu;
    } else {
      raw = 0.55 * vramScore + 0.2 * bwScore + 0.25 * sGpu;
    }
    return Math.max(1, Math.min(100, raw * cudaFactor));
  }

  if (req.profile === 'workstation') {
    return Math.max(1, Math.min(100, 0.72 * sGpu + 0.28 * vramScore));
  }

  if (req.profile === 'gaming') {
    const vramW = req.resolution === '4k' ? 0.08 : 0.04;
    const base = (1 - vramW) * sGpu + vramW * vramScore;
    if (req.ray_tracing) {
      const rt = Number(gpu.benchmarks.rt_score ?? sGpu);
      return Math.max(1, Math.min(100, 0.85 * base + 0.15 * rt));
    }
    return Math.max(1, Math.min(100, base));
  }

  return sGpu;
}

export function computeTotalScores(
  parts: Record<string, ComponentItem | null>,
  totalPrice: number,
  req: UserRequest,
  analyticsMap?: AnalyticsMap
): TotalScores {
  const cpu = parts.cpu!;
  const gpu = parts.gpu ?? null;
  const mobo = parts.mobo!;
  const ram = parts.ram!;
  const ssd = parts.ssd!;
  const psu = parts.psu!;
  const cooler = parts.cooler!;
  const pcCase = parts.case!;

  const aCpu = getItemAnalytics(cpu, analyticsMap);
  const aGpu = gpu ? getItemAnalytics(gpu, analyticsMap) : null;
  const aMobo = getItemAnalytics(mobo, analyticsMap);
  const aRam = getItemAnalytics(ram, analyticsMap);
  const aSsd = getItemAnalytics(ssd, analyticsMap);
  const aPsu = getItemAnalytics(psu, analyticsMap);
  const aCooler = getItemAnalytics(cooler, analyticsMap);
  const aCase = getItemAnalytics(pcCase, analyticsMap);

  const sCpu = aCpu.score;
  const bCpu = aCpu.benefit;
  const sGpu = aGpu ? aGpu.score : scoreGpu(null, req, cpu, analyticsMap);
  const bGpu = aGpu ? aGpu.benefit : sGpu;
  const sRam = aRam.score;
  const sSsd = aSsd.score;

  const bal = evaluateCpuGpuBalance(aCpu.raw_score, aGpu ? aGpu.raw_score : 0);
  const effBal = computeEffectiveBalanceGap(aCpu.raw_score, aGpu ? aGpu.raw_score : 0, bal, req, gpu);
  const heartZ = aGpu
    ? computeHeatmapCellZ(aCpu, aGpu, analyticsMap?.heatmapNormBounds).z
    : Math.round(bCpu * 10) / 10;
  const heartZNorm = Math.max(0, Math.min(100, heartZ));

  const supportBenefit =
    (aMobo.benefit + aRam.benefit + aSsd.benefit + aPsu.benefit + aCooler.benefit + aCase.benefit) / 6;
  const supportScore =
    (aMobo.score + aRam.score + aSsd.score + aPsu.score + aCooler.score + aCase.score) / 6;

  const taskGpu = gpu ? computeTaskGpuScore(gpu, sGpu, req) : sGpu;
  const ramGb = Number(ram.specs.gb ?? 16);
  const ramCapScore = Math.max(0, Math.min(100, 0.45 * sRam + 0.55 * (Math.log2(Math.max(16, ramGb) / 16) / Math.log2(128 / 16)) * 100));
  const pCore = !aGpu
    ? 0.72 * sCpu + 0.28 * sRam
    : req.profile === 'local_ai'
      ? 0.64 * taskGpu + 0.26 * sCpu + 0.1 * ramCapScore
      : req.profile === 'workstation'
        ? 0.48 * taskGpu + 0.42 * sCpu + 0.1 * ramCapScore
        : 0.55 * taskGpu + 0.45 * sCpu;
  const bPen = aGpu ? Math.min(28, effBal.gap * 0.75) : 0;

  const qRel = scoreReliability(cpu, gpu, mobo, ssd, psu, cooler, pcCase, req);
  const qUpg = scoreUpgradability(cpu, gpu, mobo, psu, pcCase);

  const pcPrice = [cpu, gpu, mobo, ram, ssd, psu, cooler, pcCase].reduce((s, p) => s + (p ? p.price : 0), 0);
  const overheadShare = (mobo.price + cooler.price + pcCase.price) / Math.max(1, pcPrice || totalPrice);
  const overheadCap = req.profile === 'office' ? 0.36 : 0.3;
  const wastePen = Math.max(0, (overheadShare - overheadCap) * 45);

  let pciePen = 0;
  if (gpu) {
    const effPcie = Math.min(Number(cpu.specs.pcie_gen ?? 4), Number(mobo.specs.pcie_gen ?? 4));
    if (effPcie < 4 && Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4) {
      pciePen = 6.5;
    }
  }

  const effPcPrice = pcPrice || totalPrice || 1;
  const ramShare = ram.price / effPcPrice;
  const ramCap = req.profile === 'local_ai' || req.profile === 'workstation' ? 0.28 : 0.22;
  const ramWastePen = Math.max(0, (ramShare - ramCap) * 55);

  const effectiveCore = Math.max(5, pCore - bPen - pciePen);
  const ramBonusCap = req.profile === 'local_ai' || req.profile === 'workstation' ? 2.2 : 1.2;
  const maxRamBonusShare = req.profile === 'local_ai' || req.profile === 'workstation' ? 0.52 : 0.32;
  const maxPerfRamBonus =
    effectiveCore >= 55 && ramShare <= maxRamBonusShare && ramGb >= 64
      ? Math.min(ramBonusCap, ((ramGb - 32) / 32) * 0.5)
      : 0;
  const pTotal = Math.max(1, Math.min(100, 0.74 * effectiveCore + 0.16 * supportScore + 0.1 * qRel + maxPerfRamBonus - wastePen * 0.4));
  const valueScore = aGpu
    ? Math.max(1, Math.min(100, 0.54 * heartZNorm + 0.26 * supportBenefit + 0.2 * effectiveCore - Math.min(12, wastePen * 0.25 + ramWastePen * 0.45)))
    : Math.max(1, Math.min(100, 0.45 * bCpu + 0.4 * supportBenefit + 0.15 * effectiveCore - Math.min(10, ramWastePen * 0.35)));
  const pQuietUpg = Math.max(
    1,
    Math.min(100, 0.42 * effectiveCore + 0.34 * qUpg + 0.14 * qRel + 0.1 * supportBenefit - wastePen * 0.15 - ramWastePen * 0.3)
  );

  return {
    s_gpu: sGpu,
    s_cpu: sCpu,
    s_ram: sRam,
    s_ssd: sSsd,
    b_cpu: bCpu,
    b_gpu: bGpu,
    heart_z: heartZ,
    corridor_gap: aGpu ? effBal.gap : 0,
    target_gpu: bal.target_gpu,
    target_cpu: bal.target_cpu,
    support_benefit: Math.round(supportBenefit * 10) / 10,
    p_core: pCore,
    b_pen: bPen,
    pcie_pen: pciePen,
    waste_pen: wastePen,
    ratio: aGpu ? bal.ratio : 0,
    q_rel: qRel,
    q_upg: qUpg,
    p_total: pTotal,
    p_quiet_upg: pQuietUpg,
    value_score: valueScore,
  };
}

export function estimateRealWorldPerformance(
  parts: Record<string, ComponentItem | null>,
  req: UserRequest,
  pCore: number
): string {
  const gpu = parts.gpu ?? null;
  const cpu = parts.cpu;
  const ram = parts.ram;

  if (req.profile === 'gaming') {
    if (!gpu) return 'Только базовые киберспортивные игры на низких настройках (встроенная графика)';
    const g = Number(gpu.benchmarks[`gaming_${req.resolution}`] ?? 50);
    const fpsLow = Math.max(25, Math.round(g * 1.15 - 10));
    const fpsHigh = Math.max(35, Math.round(g * 1.55));
    const desc =
      g >= 85 ? 'Ультра 120+ FPS' : g >= 68 ? 'Ультра 75–110 FPS' : g >= 50 ? 'Высокие–Ультра 60–85 FPS' : 'Средне-высокие 45–65 FPS';
    const rl = req.resolution === '4k' ? '4K' : req.resolution;
    return `${rl}: ориентировочно ~${fpsLow}–${fpsHigh} FPS в современных AAA (${desc})`;
  }
  if (req.profile === 'local_ai') {
    if (!gpu) return 'Только CPU-инференс небольших квантованных моделей (медленно)';
    const vram = Number(gpu.specs.vram_gb ?? 8);
    const bw = Number(gpu.specs.mem_bw_gbs ?? 300);
    const ramGb = ram ? Number(ram.specs.gb ?? 32) : 32;
    const stack = gpu.specs.has_cuda ? 'CUDA / llama.cpp / vLLM / ComfyUI' : 'ROCm / Vulkan (часть нод ComfyUI требует донастройки)';
    const ecoEff = gpu.specs.has_cuda ? 0.74 : 0.58;
    if (vram >= 80) return `До 70B Q8 / 120B+ Q4 полностью в VRAM (~${Math.max(24, Math.trunc((bw * ecoEff) / 42.5))} tok/s на 70B Q4), ${stack}, ОЗУ ${ramGb} ГБ`;
    if (vram >= 48) return `Полностью в VRAM 70B Q4 (~${Math.max(14, Math.trunc((bw * ecoEff) / 42.5))} tok/s) + SDXL / Flux без выгрузки, ${stack}, ОЗУ ${ramGb} ГБ`;
    if (vram >= 32) return `До 32B–70B (Q4/Q3) в VRAM (~${Math.max(35, Math.trunc(bw / 20))} tok/s на 32B) + Flux/SDXL на лету, ${stack}, ОЗУ ${ramGb} ГБ`;
    if (vram >= 24) return `Уверенно тянет 32B Q4 (~${Math.max(22, Math.trunc(bw / 22))} tok/s) и LoRA fine-tuning + Flux.1 Dev, ${stack}, ОЗУ ${ramGb} ГБ`;
    if (vram >= 16) return `Комфортно 14B–24B Q4 (~${Math.max(28, Math.trunc(bw / 11))} tok/s на 14B) + SDXL / Flux FP8, ${stack}, ОЗУ ${ramGb} ГБ`;
    if (vram >= 12) return `Комфортно 8B–14B Q4 (~${Math.max(20, Math.trunc(bw / 11))} tok/s) + SDXL, ${stack}, ОЗУ ${ramGb} ГБ`;
    return `Базовый уровень: модели 7B–8B Q4 в VRAM, ${stack}, ОЗУ ${ramGb} ГБ`;
  }
  const cores = cpu ? Number(cpu.specs.cores ?? 6) : 6;
  const vram = gpu ? Number(gpu.specs.vram_gb ?? 0) : 0;
  const ramGb = ram ? Number(ram.specs.gb ?? 32) : 32;
  if (req.profile === 'workstation') {
    const level = pCore >= 82 ? 'Профессиональный 4K-монтаж / Blender' : pCore >= 65 ? 'Уверенный монтаж 4K / 3D-сцены' : 'Базовый монтаж 1080p–4K и CAD';
    return `${level} (${cores} ядер CPU, ${vram} ГБ VRAM, ${ramGb} ГБ ОЗУ)`;
  }
  if (req.profile === 'all_round') {
    return `Универсальный баланс для игр 1440p, монтажа и нейросетей (${cores} ядер CPU, ${vram} ГБ VRAM, ${ramGb} ГБ ОЗУ)`;
  }
  return `Быстрая тихая работа: браузер, IDE, офисные пакеты (${cores} ядер, ${ramGb} ГБ ОЗУ, NVMe)`;
}

export function computePowerAndNoiseProfile(parts: Record<string, ComponentItem | null>): PowerProfile {
  const cpu = parts.cpu;
  const gpu = parts.gpu ?? null;
  const psu = parts.psu;
  const cooler = parts.cooler;
  const pcCase = parts.case;

  const cpuPl2 = cpu ? Number(cpu.specs.pl2_tdp ?? 65) : 65;
  const gpuTdp = gpu ? Number(gpu.specs.tdp ?? 0) : 0;
  const peakW = cpu ? computePeakPowerW(cpu, gpu) : 120;
  const idleW = 32 + (gpuTdp >= 250 ? 14 : gpu ? 8 : 0);
  const loadW = Math.round(cpuPl2 * 0.62 + gpuTdp * 0.88 + 48);
  const monthlyRub = Math.round(((loadW * 4 + idleW * 3) / 1000) * 30 * 6.5);

  const coolerDba = cooler ? Number(cooler.specs.noise_dba ?? 27) : 27;
  const coolerTdp = cooler ? Number(cooler.specs.tdp_rating ?? 180) : 180;
  const headroom = coolerTdp / Math.max(1, cpuPl2);
  const gpuNoise = !gpu ? 0 : gpuTdp >= 320 ? 2.5 : gpuTdp >= 220 ? 1.2 : 0;
  const psuW = psu ? Number(psu.specs.wattage ?? 650) : 650;
  const psuNoise = (peakW / Math.max(1, psuW)) * 100 >= 75 ? 1.8 : 0;
  const caseBonus = pcCase && Number(pcCase.specs.airflow_tier ?? 2) >= 4 ? -1.2 : 0;

  const estDba = Math.round(Math.max(20, Math.min(42, coolerDba + (headroom >= 1.7 ? 0 : 2) + gpuNoise + psuNoise + caseBonus)) * 10) / 10;
  const noiseLabel =
    estDba <= 25 ? 'Очень тихая' : estDba <= 29 ? 'Тихая' : estDba <= 33.5 ? 'Комфортная' : 'Слышная под нагрузкой';

  return { idle_w: idleW, load_w: loadW, peak_w: peakW, psu_w: psuW, monthly_rub: monthlyRub, noise_dba: estDba, noise_label: noiseLabel };
}
