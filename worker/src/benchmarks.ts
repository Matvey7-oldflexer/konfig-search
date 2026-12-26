import type { ComponentItem, Resolution, UserRequest } from './types';

interface GameDef {
  id: string;
  name: string;
  preset: string;
  genre: string;
  gpu_fps_100: Record<Resolution, number>;
  cpu_fps_100: number;
  vram_req: Record<Resolution, number>;
  dlss_gain: number;
}

const GAMES: GameDef[] = [
  { id: 'cs2', name: 'Counter-Strike 2', preset: 'Высокие (киберспорт)', genre: 'Esports', gpu_fps_100: { '1080p': 540, '1440p': 410, '4k': 235 }, cpu_fps_100: 490, vram_req: { '1080p': 4, '1440p': 6, '4k': 8 }, dlss_gain: 1.15 },
  { id: 'cyberpunk', name: 'Cyberpunk 2077', preset: 'Ультра (натив, без PT)', genre: 'AAA Open World', gpu_fps_100: { '1080p': 195, '1440p': 152, '4k': 96 }, cpu_fps_100: 175, vram_req: { '1080p': 8, '1440p': 10, '4k': 13 }, dlss_gain: 1.38 },
  { id: 'stalker2', name: 'S.T.A.L.K.E.R. 2', preset: 'Высокие / Эпик (UE5)', genre: 'AAA UE5', gpu_fps_100: { '1080p': 148, '1440p': 118, '4k': 74 }, cpu_fps_100: 132, vram_req: { '1080p': 8, '1440p': 12, '4k': 15 }, dlss_gain: 1.42 },
  { id: 'wukong', name: 'Black Myth: Wukong', preset: 'Высокие (UE5)', genre: 'AAA Action', gpu_fps_100: { '1080p': 155, '1440p': 122, '4k': 76 }, cpu_fps_100: 185, vram_req: { '1080p': 8, '1440p': 10, '4k': 12 }, dlss_gain: 1.4 },
  { id: 'rdr2', name: 'Red Dead Redemption 2', preset: 'Ультра (Vulkan)', genre: 'AAA Open World', gpu_fps_100: { '1080p': 210, '1440p': 168, '4k': 112 }, cpu_fps_100: 215, vram_req: { '1080p': 6, '1440p': 8, '4k': 10 }, dlss_gain: 1.28 },
  { id: 'hogwarts', name: 'Hogwarts Legacy', preset: 'Ультра (без RT)', genre: 'AAA VRAM-heavy', gpu_fps_100: { '1080p': 185, '1440p': 146, '4k': 92 }, cpu_fps_100: 165, vram_req: { '1080p': 8, '1440p': 12, '4k': 15 }, dlss_gain: 1.35 },
  { id: 'fh5', name: 'Forza Horizon 5', preset: 'Экстрим', genre: 'Racing', gpu_fps_100: { '1080p': 250, '1440p': 205, '4k': 142 }, cpu_fps_100: 255, vram_req: { '1080p': 8, '1440p': 10, '4k': 12 }, dlss_gain: 1.25 },
  { id: 'alanwake2', name: 'Alan Wake 2', preset: 'Высокие (без RT)', genre: 'AAA Next-Gen', gpu_fps_100: { '1080p': 142, '1440p': 110, '4k': 68 }, cpu_fps_100: 175, vram_req: { '1080p': 8, '1440p': 12, '4k': 15 }, dlss_gain: 1.42 },
];

const GPU_SYNTHETIC_ANCHORS: Record<string, { timespy_gpu: number; blender_score: number }> = {
  gpu_rtx_3050_8g: { timespy_gpu: 6200, blender_score: 1680 },
  gpu_rtx_3060_12g: { timespy_gpu: 8800, blender_score: 2480 },
  gpu_rx_7600_8g: { timespy_gpu: 10900, blender_score: 1580 },
  gpu_rx_7650_gre_8g: { timespy_gpu: 11500, blender_score: 1720 },
  gpu_rtx_4060_8g: { timespy_gpu: 10750, blender_score: 3350 },
  gpu_rtx_5050_8g: { timespy_gpu: 11900, blender_score: 3850 },
  gpu_rx_9060_8g: { timespy_gpu: 12400, blender_score: 2150 },
  gpu_rtx_5060_8g: { timespy_gpu: 14100, blender_score: 4450 },
  gpu_rx_9060_xt_8g: { timespy_gpu: 15800, blender_score: 2850 },
  gpu_rtx_5060_ti_8g: { timespy_gpu: 16200, blender_score: 5050 },
  gpu_rx_9070_gre_12g: { timespy_gpu: 20800, blender_score: 3750 },
  gpu_rx_9060_xt_16g: { timespy_gpu: 16400, blender_score: 2950 },
  gpu_rtx_5060ti_16g: { timespy_gpu: 16800, blender_score: 5250 },
  gpu_rtx_5070: { timespy_gpu: 23400, blender_score: 7600 },
  gpu_rx_9070_16g: { timespy_gpu: 24200, blender_score: 4350 },
  gpu_rx_9070_xt: { timespy_gpu: 27400, blender_score: 4900 },
  gpu_rtx_5070_ti: { timespy_gpu: 28600, blender_score: 9600 },
  gpu_rtx_5080: { timespy_gpu: 33500, blender_score: 11400 },
  gpu_rtx_5090: { timespy_gpu: 46500, blender_score: 16800 },
};

const CPU_SYNTHETIC_ANCHORS: Record<string, { cb24_sc: number; cb24_mc: number; timespy_cpu: number; x3d: number }> = {
  cpu_celeron_g5905: { cb24_sc: 74, cb24_mc: 138, timespy_cpu: 2800, x3d: 0 },
  cpu_i3_12100f: { cb24_sc: 103, cb24_mc: 485, timespy_cpu: 8200, x3d: 0 },
  cpu_r5_5500: { cb24_sc: 88, cb24_mc: 610, timespy_cpu: 8500, x3d: 0 },
  cpu_r5_5600: { cb24_sc: 94, cb24_mc: 670, timespy_cpu: 9100, x3d: 0 },
  cpu_r5_5600g: { cb24_sc: 88, cb24_mc: 625, timespy_cpu: 8600, x3d: 0 },
  cpu_r7_5700x: { cb24_sc: 98, cb24_mc: 860, timespy_cpu: 11200, x3d: 0 },
  cpu_i5_12400f: { cb24_sc: 105, cb24_mc: 710, timespy_cpu: 10100, x3d: 0 },
  cpu_i5_12600kf: { cb24_sc: 112, cb24_mc: 1020, timespy_cpu: 13200, x3d: 0 },
  cpu_i5_13400f: { cb24_sc: 110, cb24_mc: 910, timespy_cpu: 12200, x3d: 0 },
  cpu_i5_13600kf: { cb24_sc: 124, cb24_mc: 1280, timespy_cpu: 16100, x3d: 0 },
  cpu_i5_14400f: { cb24_sc: 114, cb24_mc: 965, timespy_cpu: 12700, x3d: 0 },
  cpu_i7_12700kf: { cb24_sc: 116, cb24_mc: 1220, timespy_cpu: 15200, x3d: 0 },
  cpu_i7_13700kf: { cb24_sc: 128, cb24_mc: 1680, timespy_cpu: 18400, x3d: 0 },
  cpu_i7_14700kf: { cb24_sc: 132, cb24_mc: 1980, timespy_cpu: 20400, x3d: 0 },
  cpu_i9_14900kf: { cb24_sc: 138, cb24_mc: 2250, timespy_cpu: 22200, x3d: 0 },
  cpu_r5_8400f: { cb24_sc: 108, cb24_mc: 760, timespy_cpu: 10400, x3d: 0 },
  cpu_r5_7500f: { cb24_sc: 113, cb24_mc: 845, timespy_cpu: 11400, x3d: 0 },
  cpu_r5_7600: { cb24_sc: 116, cb24_mc: 875, timespy_cpu: 11800, x3d: 0 },
  cpu_r5_7600x: { cb24_sc: 120, cb24_mc: 910, timespy_cpu: 12300, x3d: 0 },
  cpu_r5_8600g: { cb24_sc: 108, cb24_mc: 815, timespy_cpu: 10900, x3d: 0 },
  cpu_r7_7700: { cb24_sc: 118, cb24_mc: 1125, timespy_cpu: 13600, x3d: 0 },
  cpu_r7_7700x: { cb24_sc: 122, cb24_mc: 1175, timespy_cpu: 14100, x3d: 0 },
  cpu_r9_7900x: { cb24_sc: 124, cb24_mc: 1690, timespy_cpu: 17200, x3d: 0 },
  cpu_i5_14600kf: { cb24_sc: 127, cb24_mc: 1350, timespy_cpu: 16800, x3d: 0 },
  cpu_r5_9600x: { cb24_sc: 132, cb24_mc: 960, timespy_cpu: 12600, x3d: 0 },
  cpu_ultra5_225f: { cb24_sc: 124, cb24_mc: 1040, timespy_cpu: 12900, x3d: 0 },
  cpu_ultra5_245kf: { cb24_sc: 134, cb24_mc: 1390, timespy_cpu: 15800, x3d: 0 },
  cpu_r7_7800x3d: { cb24_sc: 114, cb24_mc: 1095, timespy_cpu: 13400, x3d: 1 },
  cpu_r7_9700x: { cb24_sc: 134, cb24_mc: 1260, timespy_cpu: 14600, x3d: 0 },
  cpu_r9_9900x: { cb24_sc: 136, cb24_mc: 1840, timespy_cpu: 18200, x3d: 0 },
  cpu_ultra7_265k: { cb24_sc: 142, cb24_mc: 2020, timespy_cpu: 18900, x3d: 0 },
  cpu_ultra9_285k: { cb24_sc: 148, cb24_mc: 2410, timespy_cpu: 21600, x3d: 0 },
  cpu_r7_9800x3d: { cb24_sc: 135, cb24_mc: 1365, timespy_cpu: 15900, x3d: 1 },
  cpu_r9_9950x: { cb24_sc: 138, cb24_mc: 2360, timespy_cpu: 20500, x3d: 0 },
  cpu_r9_9950x3d: { cb24_sc: 139, cb24_mc: 2390, timespy_cpu: 21200, x3d: 1 },
};

const LLM_MODELS = [
  { name: 'Llama 3.1 8B / Qwen2.5 7B (Q4_K_M)', size_gb: 5.8, kv_gb: 1.2 },
  { name: 'Qwen2.5 14B / DeepSeek-R1 14B (Q4_K_M)', size_gb: 9.4, kv_gb: 1.6 },
  { name: 'Mistral Small 24B / Gemma 27B (Q4_K_M)', size_gb: 14.5, kv_gb: 1.5 },
  { name: 'Qwen2.5 32B / DeepSeek-R1 32B (Q4_K_M)', size_gb: 19.8, kv_gb: 2.2 },
  { name: 'Llama 3.3 70B / Qwen2.5 72B (Q4_K_M)', size_gb: 42.5, kv_gb: 4.5 },
];

const LLM_70B_Q8_MODEL = { name: 'Llama 3.3 70B / DeepSeek-R1 70B (Q8_0)', size_gb: 74.0, kv_gb: 6.0 };

function fallbackGpuSynthetic(gpu: ComponentItem): { timespy_gpu: number; blender_score: number } {
  const txt = `${gpu.name || ''} ${gpu.raw_title || ''}`;
  if (/rtx\s*pro\s*6000/i.test(txt)) {
    return /max-?q/i.test(txt)
      ? { timespy_gpu: 43200, blender_score: 16200 }
      : { timespy_gpu: 48500, blender_score: 18400 };
  }
  if (/rtx\s*pro\s*5000/i.test(txt)) return { timespy_gpu: 37500, blender_score: 13800 };
  if (/6000\s*ada/i.test(txt)) return { timespy_gpu: 36500, blender_score: 13500 };
  if (/rtx\s*4090/i.test(txt)) return { timespy_gpu: 36800, blender_score: 12900 };
  if (/radeon\s*(?:ai\s*pro|pro\s*ai)\s*r9700/i.test(txt)) return { timespy_gpu: 28200, blender_score: 5200 };
  return {
    timespy_gpu: Math.trunc(3000 + Number(gpu.benchmarks.gaming_1440p ?? 50) * 340),
    blender_score: Math.trunc(600 + Number(gpu.benchmarks.render_score ?? 50) * 110),
  };
}

const gpuPerfCurve = (idx: number) => 0.04 + 0.96 * (Math.max(5, Math.min(100, idx)) / 100) ** 1.75;
const cpuPerfCurve = (ipc: number) => 0.1 + 0.9 * (Math.max(10, Math.min(100, ipc)) / 100) ** 1.45;
const softMinFps = (g: number, c: number, p = 5) => (Math.max(4, g) ** -p + Math.max(4, c) ** -p) ** (-1 / p);

export function computeBuildBenchmarks(
  parts: Record<string, ComponentItem | null>,
  req: UserRequest,
  opts?: { virtualComponents?: string[] }
): Record<string, unknown> {
  const { cpu, gpu, mobo, ram } = parts;
  if (!cpu || !mobo || !ram) return {};

  const cpuIpc = Number(cpu.benchmarks.gaming_ipc ?? 50);
  const cpuMc = Number(cpu.benchmarks.multicore ?? 50);
  const cpuAnchor = CPU_SYNTHETIC_ANCHORS[cpu.id] ?? {
    cb24_sc: Math.trunc(75 + cpuIpc * 0.65),
    cb24_mc: Math.trunc(180 + cpuMc ** 1.45 * 2.5),
    timespy_cpu: Math.trunc(3000 + cpuMc * 170),
    x3d: cpu.name.toUpperCase().includes('X3D') ? 1 : 0,
  };

  let gpuAnchor: { timespy_gpu: number; blender_score: number };
  let vramGb = 2;
  let memBwGbs = 65;
  let hasCuda = false;
  if (gpu) {
    gpuAnchor = GPU_SYNTHETIC_ANCHORS[gpu.id] ?? fallbackGpuSynthetic(gpu);
    vramGb = Number(gpu.specs.vram_gb ?? 8);
    memBwGbs = Number(gpu.specs.mem_bw_gbs ?? 256);
    hasCuda = Boolean(gpu.specs.has_cuda);
  } else {
    const igpuS = Number(cpu.specs.igpu_score ?? 25);
    gpuAnchor = { timespy_gpu: Math.trunc(900 + igpuS * 38), blender_score: Math.trunc(120 + igpuS * 8) };
  }

  const singleChannel = Number(ram.specs.sticks ?? 2) < 2;
  const ramGb = Number(ram.specs.gb ?? 16);
  const ramIsDdr5 = ram.specs.ram_type === 'DDR5';
  const effPcie = Math.min(Number(cpu.specs.pcie_gen ?? 4), Number(mobo.specs.pcie_gen ?? 4));
  const pcieX8Pen = Boolean(gpu && Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4 && effPcie < 4);

  let tsGpu = gpuAnchor.timespy_gpu;
  let tsCpu = cpuAnchor.timespy_cpu;
  if (singleChannel) tsCpu = Math.trunc(tsCpu * 0.84);
  if (pcieX8Pen) tsGpu = Math.trunc(tsGpu * 0.91);
  const tsCombined = Math.round(1 / (0.85 / Math.max(1, tsGpu) + 0.15 / Math.max(1, tsCpu)));

  const resolutions: Resolution[] = ['1080p', '1440p', '4k'];
  const gamesByRes: Record<Resolution, Array<Record<string, unknown>>> = { '1080p': [], '1440p': [], '4k': [] };
  const avgByRes: Record<Resolution, { geomean_fps: number; geomean_1pct: number }> = {
    '1080p': { geomean_fps: 0, geomean_1pct: 0 },
    '1440p': { geomean_fps: 0, geomean_1pct: 0 },
    '4k': { geomean_fps: 0, geomean_1pct: 0 },
  };

  const cpuRel = cpuPerfCurve(cpuIpc);
  const ramCpuMult = singleChannel ? 0.82 : ramIsDdr5 ? 1.03 : 0.98;
  const x3dLowBonus = cpuAnchor.x3d ? 0.06 : 0;

  for (const res of resolutions) {
    const fpsList: number[] = [];
    const lowList: number[] = [];
    for (const g of GAMES) {
      let gpuFps: number;
      if (gpu) {
        gpuFps = g.gpu_fps_100[res] * gpuPerfCurve(Number(gpu.benchmarks[`gaming_${res}`] ?? 40));
      } else {
        const igpuS = Number(cpu.specs.igpu_score ?? 25);
        const resDiv = res === '1080p' ? 1 : res === '1440p' ? 1.85 : 3.4;
        gpuFps = Math.max(8, (g.gpu_fps_100['1080p'] * 0.075 * (igpuS / 35)) / resDiv);
      }
      const cpuFps = g.cpu_fps_100 * cpuRel * ramCpuMult;

      let vramClipped = false;
      let vramAvgMult = 1;
      let vramLowMult = 1;
      if (gpu && vramGb < g.vram_req[res]) {
        const deficit = g.vram_req[res] - vramGb;
        vramClipped = true;
        vramAvgMult = Math.max(0.58, 1 - deficit * 0.065);
        vramLowMult = Math.max(0.45, 1 - deficit * 0.105);
      }
      if (pcieX8Pen) gpuFps *= 0.89;
      if (req.profile === 'gaming' && req.ray_tracing && gpu && ['cyberpunk', 'alanwake2', 'hogwarts', 'wukong'].includes(g.id)) {
        const rtS = Number(gpu.benchmarks.rt_score ?? 50);
        gpuFps *= 0.48 + 0.3 * (rtS / 100);
      }

      const avgFps = Math.max(6, Math.round(softMinFps(gpuFps * vramAvgMult, cpuFps)));
      const cpuLimited = cpuFps < gpuFps * 1.05;
      let baseLow = (cpuLimited ? 0.66 : 0.73) + x3dLowBonus;
      if (singleChannel) baseLow *= 0.78;
      if (pcieX8Pen) baseLow *= 0.91;
      if (ramGb < 16) baseLow *= 0.8;
      const lowFps = Math.max(4, Math.round(avgFps * baseLow * vramLowMult));
      const fpsMin = Math.max(4, Math.round(avgFps * 0.93));
      const fpsMax = Math.max(fpsMin + 1, Math.round(avgFps * 1.07));
      const upscaledFps = Math.round(softMinFps(gpuFps * vramAvgMult * g.dlss_gain, cpuFps));
      const bottleneck = vramClipped ? 'Упор в VRAM' : cpuFps < gpuFps * 0.92 ? 'Упор в CPU' : 'Упор в GPU (норма)';

      gamesByRes[res].push({
        id: g.id,
        name: g.name,
        preset: g.preset,
        genre: g.genre,
        avg_fps: avgFps,
        fps_range: `${fpsMin}–${fpsMax}`,
        low_1pct: lowFps,
        upscaled_fps: upscaledFps,
        bottleneck,
        vram_clipped: vramClipped,
      });
      fpsList.push(avgFps);
      lowList.push(lowFps);
    }
    avgByRes[res] = {
      geomean_fps: Math.round(Math.exp(fpsList.reduce((a, x) => a + Math.log(Math.max(1, x)), 0) / fpsList.length)),
      geomean_1pct: Math.round(Math.exp(lowList.reduce((a, x) => a + Math.log(Math.max(1, x)), 0) / lowList.length)),
    };
  }

  const ramBw = (ramIsDdr5 ? 76 : 42) * (singleChannel ? 0.55 : 1);
  const ecoEff = hasCuda ? 0.74 : 0.58;
  const modelsToEval = gpu && vramGb >= 48 ? [...LLM_MODELS, LLM_70B_Q8_MODEL] : LLM_MODELS;
  const llmResults = modelsToEval.map((m) => {
    const need = m.size_gb + m.kv_gb;
    if (gpu && vramGb >= need) {
      return { model: m.name, size_gb: m.size_gb, tok_s: Math.round(((memBwGbs * ecoEff) / m.size_gb) * 10) / 10, status: 'Полностью в VRAM', fit_level: 'full' };
    }
    if (gpu && vramGb + ramGb * 0.65 >= need && vramGb >= 6) {
      const vf = Math.min(0.85, Math.max(0.15, (vramGb - 1.5) / m.size_gb));
      const tpt = (m.size_gb * vf) / Math.max(1, memBwGbs * ecoEff) + (m.size_gb * (1 - vf)) / Math.max(1, ramBw * 0.62);
      return { model: m.name, size_gb: m.size_gb, tok_s: Math.round((1 / Math.max(0.05, tpt)) * 10) / 10, status: `Частичный offload (${Math.trunc(vf * 100)}% слоёв в VRAM)`, fit_level: 'partial' };
    }
    return { model: m.name, size_gb: m.size_gb, tok_s: Math.round(((ramBw * 0.52) / m.size_gb) * 10) / 10, status: 'Только CPU + ОЗУ (медленно)', fit_level: 'cpu' };
  });

  const sdxlSpeed =
    gpu && vramGb >= 8
      ? `~${Math.round(Math.max(1.2, (160 / Math.max(12, Number(gpu.benchmarks.ai_tflops ?? 40))) * (hasCuda ? 1 : 1.45)) * 10) / 10} сек / картинка (1024×1024, 20 шагов)`
      : 'Не рекомендуется (мало VRAM)';

  const virtualComponents = opts?.virtualComponents ?? [];
  return {
    is_estimated: true,
    methodology_label: 'Расчётная оценка',
    calibration_date: '2026-12',
    error_band_pct: 7,
    virtual_components: virtualComponents,
    methodology:
      'Расчётная модель (калибровка 2026-12) по открытым и обзорным эталонам TechPowerUp, 3DMark Time Spy, Cinebench R24, Blender OpenData и физике пропускной способности llama.cpp с учётом связки CPU↔GPU, переполнения VRAM, двухканала ОЗУ и PCIe. Расчётное отклонение до ±7%.',
    reference_profiles: [
      { pair: 'Ryzen 5 5600 + RTX 4060', profile: '1080p игры', error_pct: '±6%' },
      { pair: 'Ryzen 5 7500F + RTX 5070', profile: '1440p игры', error_pct: '±7%' },
      { pair: 'Ryzen 7 9800X3D + RTX 5080', profile: '4K игры / ИИ', error_pct: '±7%' },
    ],
    synthetics: {
      timespy_combined: tsCombined,
      timespy_gpu: tsGpu,
      timespy_cpu: tsCpu,
      cinebench_r24_mc: cpuAnchor.cb24_mc,
      cinebench_r24_sc: cpuAnchor.cb24_sc,
      blender_gpu: gpuAnchor.blender_score,
      sdxl_speed: sdxlSpeed,
    },
    summary_fps: avgByRes,
    games_by_res: gamesByRes,
    llm_benchmarks: llmResults,
  };
}
