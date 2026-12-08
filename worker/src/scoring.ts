import type { ComponentItem, PowerProfile, UserRequest } from './types';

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
  gaming_1080p: { w_gpu: 0.55, w_cpu: 0.35, w_ram: 0.1, ideal_ratio: 1.0, min_ratio: 0.78, max_ratio: 1.36, max_tier_gap: 1, max_gpu_share: 0.62, min_cpu_share: 0.06, bottleneck_k: 55, reverse_k: 28 },
  gaming_1440p: { w_gpu: 0.61, w_cpu: 0.29, w_ram: 0.1, ideal_ratio: 0.92, min_ratio: 0.68, max_ratio: 1.36, max_tier_gap: 1, max_gpu_share: 0.65, min_cpu_share: 0.055, bottleneck_k: 50, reverse_k: 24 },
  gaming_4k: { w_gpu: 0.67, w_cpu: 0.24, w_ram: 0.09, ideal_ratio: 0.82, min_ratio: 0.58, max_ratio: 1.35, max_tier_gap: 2, max_gpu_share: 0.72, min_cpu_share: 0.045, bottleneck_k: 42, reverse_k: 20 },
  local_ai: { w_gpu: 0.64, w_cpu: 0.18, w_ram: 0.18, ideal_ratio: 0.88, min_ratio: 0.55, max_ratio: 1.75, max_tier_gap: 2, max_gpu_share: 0.75, min_cpu_share: 0.04, bottleneck_k: 38, reverse_k: 4 },
  workstation: { w_gpu: 0.42, w_cpu: 0.42, w_ram: 0.16, ideal_ratio: 1.02, min_ratio: 0.68, max_ratio: 1.45, max_tier_gap: 1, max_gpu_share: 0.62, min_cpu_share: 0.07, bottleneck_k: 42, reverse_k: 18 },
  office: { w_gpu: 0.14, w_cpu: 0.58, w_ram: 0.28, ideal_ratio: 1.0, min_ratio: 0.45, max_ratio: 2.5, max_tier_gap: 3, max_gpu_share: 0.45, min_cpu_share: 0.15, bottleneck_k: 10, reverse_k: 0 },
  all_round: { w_gpu: 0.49, w_cpu: 0.37, w_ram: 0.14, ideal_ratio: 0.98, min_ratio: 0.7, max_ratio: 1.45, max_tier_gap: 1, max_gpu_share: 0.62, min_cpu_share: 0.065, bottleneck_k: 44, reverse_k: 18 },
};

const VALUE_ALPHA = 0.42;

export function getProfileKey(req: UserRequest): string {
  return req.profile === 'gaming' ? `gaming_${req.resolution}` : req.profile;
}

export function getProfileCfg(req: UserRequest): ProfileCfg {
  const cfg = { ...PROFILE_CONFIG[getProfileKey(req)] };
  if (req.profile === 'gaming') {
    let cpuShift = 0;
    if (req.target_hz >= 240) cpuShift += 0.06;
    else if (req.target_hz <= 60) cpuShift -= 0.03;
    if (req.game_genre === 'esports') cpuShift += 0.05;
    else if (req.game_genre === 'aaa') cpuShift -= 0.03;
    if (cpuShift !== 0) {
      cfg.w_cpu = Math.round(Math.max(0.18, Math.min(0.46, cfg.w_cpu + cpuShift)) * 1000) / 1000;
      cfg.w_gpu = Math.round((1 - cfg.w_cpu - cfg.w_ram) * 1000) / 1000;
      cfg.ideal_ratio = Math.round(Math.max(0.76, Math.min(1.18, cfg.ideal_ratio + cpuShift * 1.4)) * 1000) / 1000;
      cfg.min_ratio = Math.round(Math.max(0.55, cfg.min_ratio + cpuShift * 0.6) * 1000) / 1000;
    }
  } else if (req.profile === 'workstation') {
    if (req.work_focus === '3d') {
      cfg.w_gpu = 0.5;
      cfg.w_cpu = 0.36;
      cfg.w_ram = 0.14;
      cfg.ideal_ratio = 0.94;
    } else if (req.work_focus === 'dev') {
      cfg.w_gpu = 0.24;
      cfg.w_cpu = 0.54;
      cfg.w_ram = 0.22;
      cfg.ideal_ratio = 1.15;
      cfg.max_ratio = 1.85;
      cfg.max_tier_gap = 2;
    }
  }
  return cfg;
}

function vramStepScore(vramGb: number): number {
  if (vramGb >= 32) return 100;
  if (vramGb >= 24) return 91;
  if (vramGb >= 16) return 74;
  if (vramGb >= 12) return 52;
  if (vramGb >= 8) return 26;
  return 8;
}

export function scoreGpu(gpu: ComponentItem | null, req: UserRequest, cpu?: ComponentItem | null): number {
  if (!gpu) {
    if (cpu && cpu.specs.has_igpu) {
      const igpu = Number(cpu.specs.igpu_score ?? 25);
      return req.profile === 'office' ? Math.min(100, 86 + igpu * 0.25) : Math.max(5, igpu * 0.4);
    }
    return 1;
  }
  const b = gpu.benchmarks;
  const s = gpu.specs;
  const vram = Number(s.vram_gb ?? 8);

  if (req.profile === 'gaming') {
    let base = Number(b[`gaming_${req.resolution}`] ?? b.gaming_1440p ?? 50);
    if (req.ray_tracing) {
      const rt = Number(b.rt_score ?? base * 0.7);
      base = 0.7 * base + 0.3 * rt;
    }
    if (req.resolution === '1080p' && vram < 8) base *= 0.68;
    else if (req.resolution === '1440p') {
      if (vram < 8) base *= 0.6;
      else if (vram < 12) base *= 0.9;
    } else if (req.resolution === '4k') {
      if (vram < 12) base *= 0.75;
      else if (vram < 16) base *= 0.92;
    }
    return Math.max(5, Math.min(100, base));
  }

  if (req.profile === 'local_ai') {
    const vScore = vramStepScore(vram);
    const bw = Number(s.mem_bw_gbs ?? 250);
    const bwScore = Math.min(100, Math.max(10, (Math.log2(Math.max(bw, 128) / 128) / Math.log2(1792 / 128)) * 100));
    const tflops = Number(b.ai_tflops ?? 40);
    let raw =
      req.ai_focus === 'image_video'
        ? 0.44 * vScore + 0.24 * bwScore + 0.32 * tflops
        : req.ai_focus === 'training'
          ? 0.62 * vScore + 0.2 * bwScore + 0.18 * tflops
          : 0.56 * vScore + 0.29 * bwScore + 0.15 * tflops;
    if (!s.has_cuda) raw *= req.prefer_cuda ? 0.54 : 0.84;
    return Math.max(5, Math.min(100, raw));
  }

  if (req.profile === 'workstation') {
    const render = Number(b.render_score ?? 50);
    const vramBonus = Math.min(12, Math.max(0, (vram - 8) * 0.75));
    const cudaMult = s.has_cuda ? 1 : req.work_focus === '3d' ? 0.78 : 0.88;
    return Math.max(5, Math.min(100, (render + vramBonus) * cudaMult));
  }

  if (req.profile === 'all_round') {
    const g1440 = Number(b.gaming_1440p ?? 50);
    const render = Number(b.render_score ?? 50);
    const vramBonus = Math.min(8, Math.max(0, (vram - 8) * 0.55));
    const cudaBonus = s.has_cuda ? 3 : 0;
    return Math.max(5, Math.min(100, 0.55 * g1440 + 0.35 * render + vramBonus + cudaBonus));
  }

  if (vram < 8) return 62;
  return Math.min(98, 82 + Number(b.gaming_1080p ?? 30) * 0.14);
}

export function scoreCpu(cpu: ComponentItem, req: UserRequest): number {
  const b = cpu.benchmarks;
  const s = cpu.specs;
  const ipc = Number(b.gaming_ipc ?? 50);
  const mc = Number(b.multicore ?? 50);
  const memBw = Number(b.ai_mem_bw ?? s.mem_bw_score ?? 65);
  const pcieBonus = Number(s.pcie_gen ?? 4) >= 4 ? 100 : 55;
  const isX3d = cpu.name.toLowerCase().includes('x3d');

  if (req.profile === 'gaming') {
    const x3dBonus = isX3d && (req.target_hz >= 240 || req.game_genre === 'esports') ? 4.5 : isX3d ? 2 : 0;
    if (req.resolution === '1080p') return Math.max(5, Math.min(100, 0.82 * ipc + 0.18 * mc + x3dBonus));
    if (req.resolution === '1440p') return Math.max(5, Math.min(100, 0.76 * ipc + 0.24 * mc + x3dBonus));
    return Math.max(5, Math.min(100, 0.7 * ipc + 0.3 * mc + x3dBonus * 0.5));
  }
  if (req.profile === 'local_ai') {
    let raw = 0.48 * mc + 0.32 * memBw + 0.2 * pcieBonus;
    if (raw > 78) raw = 78 + (raw - 78) * 0.45;
    return Math.max(5, Math.min(100, raw));
  }
  if (req.profile === 'workstation') {
    if (req.work_focus === 'dev') return Math.max(5, Math.min(100, 0.36 * ipc + 0.64 * mc));
    if (req.work_focus === 'video') {
      const qs = cpu.brand === 'Intel' && s.has_igpu ? 3 : 0;
      return Math.max(5, Math.min(100, 0.32 * ipc + 0.68 * mc + qs));
    }
    return Math.max(5, Math.min(100, 0.28 * ipc + 0.72 * mc));
  }
  if (req.profile === 'all_round') return Math.max(5, Math.min(100, 0.52 * ipc + 0.48 * mc));
  let raw = req.office_focus === 'multitask' ? 0.52 * ipc + 0.48 * mc : 0.6 * ipc + 0.4 * mc;
  if (raw > 80 && req.office_focus !== 'multitask') raw = 80 + (raw - 80) * 0.4;
  return Math.max(5, Math.min(100, raw));
}

export function scoreRam(ram: ComponentItem, req: UserRequest, gpu?: ComponentItem | null): number {
  const gb = Number(ram.specs.gb ?? 16);
  const sticks = Number(ram.specs.sticks ?? 2);
  const speedNorm = 72 + (Number(ram.benchmarks.speed_score ?? 75) / 100) * 28;
  const chMult = sticks >= 2 ? 1 : 0.55;

  if (req.profile === 'local_ai') {
    const vram = gpu ? Number(gpu.specs.vram_gb ?? 12) : 12;
    const targetGb = Math.max(32, vram * 2);
    const cap = gb >= 96 ? 100 : gb >= 64 ? (targetGb <= 64 ? 96 : 90) : gb >= 32 ? (targetGb <= 32 ? 84 : 66) : 35;
    return Math.max(5, Math.min(100, (0.76 * cap + 0.24 * speedNorm) * chMult));
  }
  if (req.profile === 'workstation') {
    const cap = gb >= 64 ? 99 : gb >= 32 ? 88 : 52;
    return Math.max(5, Math.min(100, (0.74 * cap + 0.26 * speedNorm) * chMult));
  }
  if (req.profile === 'gaming') {
    const cap = gb >= 64 ? 96 : gb >= 32 ? 94 : gb >= 16 ? 72 : 30;
    return Math.max(5, Math.min(100, (0.68 * cap + 0.32 * speedNorm) * chMult));
  }
  const cap = gb >= 32 ? 98 : gb >= 16 ? 78 : 40;
  return Math.max(5, Math.min(100, (0.78 * cap + 0.22 * speedNorm) * chMult));
}

export function scoreSsd(ssd: ComponentItem, req: UserRequest): number {
  const gb = Number(ssd.specs.gb ?? 1000);
  const base = Number(ssd.benchmarks.ssd_score ?? 75);
  if (req.profile === 'local_ai' || req.profile === 'workstation') {
    const bonus = gb >= 4000 ? 6 : gb >= 2000 ? 4 : gb >= 1000 ? 0 : -25;
    return Math.max(10, Math.min(100, base + bonus));
  }
  if (req.profile === 'office') return Math.min(96, base + (gb >= 500 ? 12 : -15));
  return Math.max(10, Math.min(100, base));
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
  const coolQ = Number(cooler.benchmarks.cooling_quality ?? 75);
  const quietScore = Math.max(30, Math.min(100, 100 - (noiseDba - 22) * 5));
  let coolerScore = req.quiet_priority ? 0.45 * coolQ + 0.55 * quietScore : 0.7 * coolQ + 0.3 * quietScore;
  if (coolerTdp / Math.max(50, cpuPl2) < 1.25) coolerScore *= 0.65;

  const caseScore = Number(pcCase.benchmarks.case_quality ?? 75);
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
  const socketScores: Record<string, number> = { AM5: 100, LGA1851: 86, LGA1700: 54, AM4: 34 };
  const sockS = socketScores[String(mobo.specs.socket || '')] ?? 50;
  const ramSlots = Number(mobo.specs.ram_slots ?? 2);
  const m2Slots = Number(mobo.specs.m2_slots ?? 1);
  const slotsS = Math.min(100, (ramSlots >= 4 ? 55 : 25) + Math.min(45, m2Slots * 18));
  const headroom = Number(psu.specs.wattage ?? 600) - computePeakPowerW(cpu, gpu);
  const psuUpg = Math.min(100, Math.max(20, (headroom / 320) * 80 + (psu.specs.has_12vhpwr ? 20 : 0)));
  const caseUpg = Math.min(100, Math.max(30, ((Number(pcCase.specs.max_gpu_length_mm ?? 300) - 260) / 140) * 100));
  return 0.42 * sockS + 0.22 * slotsS + 0.22 * psuUpg + 0.14 * caseUpg;
}

export interface TotalScores {
  s_gpu: number;
  s_cpu: number;
  s_ram: number;
  s_ssd: number;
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

export function computeTotalScores(
  parts: Record<string, ComponentItem | null>,
  totalPrice: number,
  req: UserRequest
): TotalScores {
  const cpu = parts.cpu!;
  const gpu = parts.gpu ?? null;
  const mobo = parts.mobo!;
  const ram = parts.ram!;
  const ssd = parts.ssd!;
  const psu = parts.psu!;
  const cooler = parts.cooler!;
  const pcCase = parts.case!;

  const sGpu = scoreGpu(gpu, req, cpu);
  const sCpu = scoreCpu(cpu, req);
  const sRam = scoreRam(ram, req, gpu);
  const sSsd = scoreSsd(ssd, req);

  const cfg = getProfileCfg(req);
  const pCore = 1 / (cfg.w_gpu / Math.max(5, sGpu) + cfg.w_cpu / Math.max(5, sCpu) + cfg.w_ram / Math.max(5, sRam));
  const ratio = sCpu / Math.max(5, sGpu);
  let bPen = 0;
  if (ratio < cfg.ideal_ratio - 0.08) {
    const gap = cfg.ideal_ratio - 0.08 - ratio;
    bPen = cfg.bottleneck_k * gap * gap;
  } else if (ratio > cfg.ideal_ratio + 0.22 && req.profile !== 'office') {
    const gap = ratio - (cfg.ideal_ratio + 0.22);
    bPen = cfg.reverse_k * gap * gap;
  }
  bPen = Math.min(35, bPen);

  const qRel = scoreReliability(cpu, gpu, mobo, ssd, psu, cooler, pcCase, req);
  const qUpg = scoreUpgradability(cpu, gpu, mobo, psu, pcCase);

  const overheadShare = (mobo.price + cooler.price + pcCase.price) / Math.max(1, totalPrice);
  const overheadCap = req.profile === 'office' ? 0.36 : 0.3;
  const wastePen = Math.max(0, (overheadShare - overheadCap) * 45);

  let pciePen = 0;
  if (gpu) {
    const effPcie = Math.min(Number(cpu.specs.pcie_gen ?? 4), Number(mobo.specs.pcie_gen ?? 4));
    if (effPcie < 4 && Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4) {
      pciePen = 6.5;
    }
  }

  const effectiveCore = Math.max(5, pCore - bPen - pciePen);
  const pTotal = Math.max(1, Math.min(100, 0.78 * effectiveCore + 0.08 * sSsd + 0.14 * qRel - wastePen));
  const pQuietUpg = Math.max(
    1,
    Math.min(100, 0.62 * effectiveCore + 0.06 * sSsd + 0.18 * qRel + 0.14 * qUpg - wastePen * 0.5)
  );
  const priceRatio = Math.max(0.45, totalPrice / Math.max(30000, req.budget));
  const valueScore = pTotal / priceRatio ** VALUE_ALPHA;

  return {
    s_gpu: sGpu,
    s_cpu: sCpu,
    s_ram: sRam,
    s_ssd: sSsd,
    p_core: pCore,
    b_pen: bPen,
    pcie_pen: pciePen,
    waste_pen: wastePen,
    ratio,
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
    if (vram >= 32) return `До 32B–70B (Q4/Q3) в VRAM (~${Math.max(35, Math.trunc(bw / 20))} tok/s на 32B) + Flux/SDXL на лету · ${stack} · ОЗУ ${ramGb} ГБ`;
    if (vram >= 24) return `Уверенно тянет 32B Q4 (~${Math.max(22, Math.trunc(bw / 22))} tok/s) и LoRA fine-tuning + Flux.1 Dev · ${stack} · ОЗУ ${ramGb} ГБ`;
    if (vram >= 16) return `Комфортно 14B–24B Q4 (~${Math.max(28, Math.trunc(bw / 11))} tok/s на 14B) + SDXL / Flux FP8 · ${stack} · ОЗУ ${ramGb} ГБ`;
    if (vram >= 12) return `Комфортно 8B–14B Q4 (~${Math.max(20, Math.trunc(bw / 11))} tok/s) + SDXL · ${stack} · ОЗУ ${ramGb} ГБ`;
    return `Базовый уровень: модели 7B–8B Q4 в VRAM · ${stack} · ОЗУ ${ramGb} ГБ`;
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
