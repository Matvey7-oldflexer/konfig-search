import type { BalanceDiagnostics, CompatibilityIssue, ComponentItem, UserRequest } from './types';
import { type AnalyticsMap, evaluateCpuGpuBalance, getItemAnalytics } from './methodology';
import {
  computeEffectiveBalanceGap,
  computePeakPowerW,
  estimateRealWorldPerformance,
  requiredPsuWattage,
  scoreCpu,
  type TotalScores,
} from './scoring';

export function minPsuTierFor(budget: number, gpu: ComponentItem | null): number {
  const gpuPrice = gpu ? gpu.price : 0;
  const gpuTdp = gpu ? Number(gpu.specs.tdp ?? 0) : 0;
  if (budget >= 260000 || gpuTdp >= 330 || gpuPrice >= 170000) return 5;
  if (budget >= 140000 || gpuTdp >= 220 || gpuPrice >= 75000) return 4;
  if (budget >= 65000 || gpuTdp >= 120 || gpuPrice >= 25000) return 3;
  return 2;
}

export function minRamGbFor(req: UserRequest, gpu: ComponentItem | null): number {
  if (req.spec_filters?.ram?.gb) {
    return req.min_ram_gb || 0;
  }
  let autoMin = 16;
  if (req.profile === 'local_ai') {
    const vram = gpu ? Number(gpu.specs.vram_gb ?? 12) : 12;
    autoMin = req.budget >= 360000 && vram >= 16 ? 64 : 32;
  } else if (req.profile === 'workstation') {
    autoMin = req.budget >= 310000 || (req.work_focus === 'dev' && req.budget >= 250000) ? 64 : 32;
  } else if (req.profile === 'all_round') {
    autoMin = req.budget >= 115000 ? 32 : 16;
  } else if (req.profile === 'gaming') {
    autoMin = req.budget >= 125000 ? 32 : 16;
  } else {
    autoMin = req.office_focus === 'multitask' ? 32 : req.budget >= 100000 ? 32 : 16;
  }
  return Math.max(autoMin, req.min_ram_gb || 0);
}

export function minSsdGbFor(req: UserRequest): number {
  if (req.spec_filters?.ssd?.gb) return req.min_ssd_gb || 0;
  if (req.min_ssd_gb > 0) return req.min_ssd_gb;
  if ((req.profile === 'local_ai' || req.profile === 'workstation') && req.budget >= 240000) return 2000;
  if (req.budget >= 105000) return 1000;
  return 500;
}

export function minAirflowTierFor(cpu: ComponentItem, gpu: ComponentItem | null): number {
  const heatW = Number(cpu.specs.pl2_tdp ?? 65) + (gpu ? Number(gpu.specs.tdp ?? 0) : 0);
  if (heatW >= 330) return 3;
  return 2;
}

export function isCpuGpuPairBalanced(
  cpu: ComponentItem,
  gpu: ComponentItem | null,
  req: UserRequest,
  analyticsMap?: AnalyticsMap
): [boolean, string[]] {
  const reasons: string[] = [];

  if (!gpu) {
    if (req.profile !== 'office') return [false, ['Для выбранного профиля требуется дискретная видеокарта']];
    if (!cpu.specs.has_igpu) return [false, ['Процессор без встроенной графики не может работать без видеокарты']];
    return [true, []];
  }

  const vram = Number(gpu.specs.vram_gb ?? 8);
  const cores = Number(cpu.specs.cores ?? 2);
  const cpuPcie = Number(cpu.specs.pcie_gen ?? 4);

  if (req.profile === 'local_ai') {
    if (req.min_vram_gb > 0 && vram < req.min_vram_gb) {
      reasons.push(`VRAM ${vram} ГБ меньше запрошенного минимума ${req.min_vram_gb} ГБ`);
    }
    if (cores < 6) reasons.push('Для локальных нейросетей нужен минимум 6-ядерный CPU');
    if (cpuPcie < 4) reasons.push('CPU с PCIe 3.0 тормозит загрузку весов моделей в VRAM');
    if (req.prefer_cuda && !gpu.specs.has_cuda && req.budget >= 75000) reasons.push('Выбран приоритет NVIDIA CUDA для нейросетей');
    if (vram < 8) reasons.push('Видеокарта с <8 ГБ VRAM непригодна для локальных нейросетей');
    else if (req.budget >= 200000 && req.min_vram_gb === 0 && vram < 16) {
      reasons.push('В бюджете от 200 000 ₽ для локальных нейросетей требуется минимум 16 ГБ VRAM');
    }
  }
  if (req.profile === 'workstation' || req.profile === 'all_round') {
    if (cores < 6) reasons.push('Для универсальной и рабочей сборки требуется минимум 6-ядерный процессор');
    if (vram < 8) reasons.push('Видеокарта с <8 ГБ VRAM недостаточна для универсальных и рабочих задач');
  }
  if (req.profile === 'gaming') {
    if (cores < 4) reasons.push('2-ядерный процессор не подходит для современных игр');
    if (vram < 8 && req.budget >= 55000) reasons.push('4 ГБ видеопамяти недостаточно для современных игр');
  }
  if (req.profile === 'office') {
    if (cores < 4) reasons.push('Для комфортной многозадачности нужен минимум 4-ядерный процессор');
    if (vram < 8) reasons.push('Устаревшая дискретная карта на 4 ГБ хуже современной встроенной графики для офисного ПК');
  }

  if (Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4 && cpuPcie < 4) {
    reasons.push(`Видеокарта ${gpu.name} использует 8 линий PCIe — на процессоре с PCIe 3.0 (${cpu.name}) будет потеря FPS`);
  }

  const sCpu = scoreCpu(cpu, req, analyticsMap);
  const rawCpu = getItemAnalytics(cpu, analyticsMap).raw_score;
  const rawGpu = getItemAnalytics(gpu, analyticsMap).raw_score;
  const bal = evaluateCpuGpuBalance(rawCpu, rawGpu);
  const effBal = computeEffectiveBalanceGap(rawCpu, rawGpu, bal, req, gpu);
  const fmt = (n: number) => Math.round(n).toLocaleString('ru-RU');

  if (sCpu < 12) {
    reasons.push(`Критически слабый CPU (${Math.round(sCpu)}/100 по PassMark) — вызовет тяжёлый ботлнек`);
  } else if (effBal.gap > 28) {
    reasons.push(
      `Выход за баланс: GPU ${fmt(rawGpu)} G3D при цели ≥ ${fmt(bal.target_gpu)} (CPU Mark ${fmt(rawCpu)} × 1,25), отклонение ${effBal.gap}%`
    );
  }

  return [reasons.length === 0, reasons];
}

export function auditBuild(
  parts: Record<string, ComponentItem | null>,
  req: UserRequest,
  analyticsMap?: AnalyticsMap,
  opts?: { monitorStoreFallback?: boolean }
): [CompatibilityIssue[], CompatibilityIssue[]] {
  const errors: CompatibilityIssue[] = [];
  const warnings: CompatibilityIssue[] = [];
  const { cpu, gpu, mobo, ram, ssd, psu, cooler, case: pcCase, monitor } = parts;

  if (!cpu || !mobo || !ram || !ssd || !psu || !cooler || !pcCase) {
    errors.push({ severity: 'error', code: 'MISSING_PART', title: 'Неполный комплект', detail: 'В сборке отсутствуют обязательные комплектующие.', categories: [] });
    return [errors, warnings];
  }

  const totalPrice = Object.values(parts).reduce((s, p) => s + (p ? p.price : 0), 0);
  const fmtRub = (n: number) => Math.round(n).toLocaleString('ru-RU');

  if (cpu.specs.socket !== mobo.specs.socket) {
    errors.push({ severity: 'error', code: 'SOCKET_MISMATCH', title: 'Несовместимые сокеты CPU и платы', detail: `${cpu.name} (${cpu.specs.socket}) не встанет в ${mobo.name} (${mobo.specs.socket}).`, categories: ['cpu', 'mobo'] });
  }
  if (mobo.specs.ram_type !== ram.specs.ram_type) {
    errors.push({ severity: 'error', code: 'RAM_TYPE_MISMATCH', title: 'Несовместимый тип ОЗУ', detail: `Плата поддерживает ${mobo.specs.ram_type}, а выбрана память ${ram.specs.ram_type}.`, categories: ['mobo', 'ram'] });
  }
  if (Number(ram.specs.sticks ?? 2) > Number(mobo.specs.ram_slots ?? 2)) {
    errors.push({ severity: 'error', code: 'RAM_SLOTS', title: 'Не хватает слотов ОЗУ', detail: `В комплекте ${ram.specs.sticks} планок, а на плате ${mobo.specs.ram_slots} слота.`, categories: ['mobo', 'ram'] });
  }
  if (Number(ram.specs.sticks ?? 2) < 2) {
    errors.push({ severity: 'error', code: 'SINGLE_CHANNEL_RAM', title: 'Одноканальный режим памяти (ловушка)', detail: '1 планка ОЗУ режет пропускную способность памяти вдвое и вызывает фризы. Нужен комплект из 2 планок.', categories: ['ram'] });
  }

  const supportedFfs = Array.isArray(pcCase.specs.supported_form_factors) ? pcCase.specs.supported_form_factors : [];
  if (!supportedFfs.includes(mobo.specs.form_factor)) {
    errors.push({ severity: 'error', code: 'FORM_FACTOR_MISMATCH', title: 'Плата не помещается в корпус', detail: `Плата ${mobo.specs.form_factor} не поддерживается корпусом ${pcCase.name}.`, categories: ['mobo', 'case'] });
  }

  if (gpu) {
    const gpuLen = Number(gpu.specs.length_mm ?? 250);
    const maxGpu = Number(pcCase.specs.max_gpu_length_mm ?? 300);
    if (gpuLen > maxGpu) {
      errors.push({ severity: 'error', code: 'GPU_LENGTH', title: 'Видеокарта не влезет в корпус', detail: `Длина GPU ${gpuLen} мм превышает лимит корпуса ${maxGpu} мм.`, categories: ['gpu', 'case'] });
    }
  } else if (!cpu.specs.has_igpu) {
    errors.push({ severity: 'error', code: 'NO_VIDEO_OUTPUT', title: 'Нет видеовыхода', detail: `У ${cpu.name} нет встроенной графики — без дискретной видеокарты ПК не даст изображение.`, categories: ['cpu', 'gpu'] });
  }

  const coolerSockets = Array.isArray(cooler.specs.supported_sockets) ? cooler.specs.supported_sockets : [];
  if (!coolerSockets.includes(cpu.specs.socket)) {
    errors.push({ severity: 'error', code: 'COOLER_SOCKET', title: 'Нет крепления кулера под сокет', detail: `${cooler.name} не поддерживает сокет ${cpu.specs.socket}.`, categories: ['cpu', 'cooler'] });
  }

  const rad = Number(cooler.specs.radiator_mm ?? 0);
  if (rad > 0) {
    const supRads = Array.isArray(pcCase.specs.supported_radiators) ? pcCase.specs.supported_radiators : [];
    if (!supRads.includes(rad)) {
      errors.push({ severity: 'error', code: 'RADIATOR_FIT', title: 'Радиатор СЖО не помещается в корпус', detail: `СЖО ${rad} мм не поддерживается корпусом ${pcCase.name}.`, categories: ['cooler', 'case'] });
    }
  } else if (Number(cooler.specs.height_mm ?? 150) > Number(pcCase.specs.max_cooler_height_mm ?? 160)) {
    errors.push({ severity: 'error', code: 'COOLER_HEIGHT', title: 'Кулер упрётся в стенку корпуса', detail: `Высота кулера ${cooler.specs.height_mm} мм > лимита корпуса ${pcCase.specs.max_cooler_height_mm} мм.`, categories: ['cooler', 'case'] });
  }

  if (Number(psu.specs.length_mm ?? 140) > Number(pcCase.specs.max_psu_length_mm ?? 170)) {
    errors.push({ severity: 'error', code: 'PSU_LENGTH', title: 'БП не помещается по длине', detail: `Длина БП ${psu.specs.length_mm} мм > лимита корпуса ${pcCase.specs.max_psu_length_mm} мм.`, categories: ['psu', 'case'] });
  }

  const reqVrm = Number(cpu.specs.required_vrm_tier ?? 2);
  const vrm = Number(mobo.specs.vrm_tier ?? 2);
  if (vrm < reqVrm) {
    errors.push({ severity: 'error', code: 'WEAK_VRM', title: 'Слабый VRM материнской платы под этот CPU', detail: `${cpu.name} (PL2 ${cpu.specs.pl2_tdp} Вт) требует VRM уровня ≥${reqVrm}, а у ${mobo.name} уровень ${vrm}.`, categories: ['cpu', 'mobo'] });
  }

  const cpuPl2 = Number(cpu.specs.pl2_tdp ?? 88);
  const coolerTdp = Number(cooler.specs.tdp_rating ?? 150);
  if (coolerTdp < Math.trunc(cpuPl2 * 1.2)) {
    errors.push({ severity: 'error', code: 'WEAK_COOLER', title: 'Недостаточное охлаждение процессора', detail: `${cooler.name} (${coolerTdp} Вт) не справится с пиковым теплопакетом ${cpu.name} (${cpuPl2} Вт).`, categories: ['cpu', 'cooler'] });
  }

  const minPsuW = requiredPsuWattage(cpu, gpu ?? null);
  const psuW = Number(psu.specs.wattage ?? 500);
  if (psuW < minPsuW) {
    errors.push({ severity: 'error', code: 'PSU_UNDERPOWERED', title: 'Не хватает мощности блока питания', detail: `Пиковая нагрузка системы требует БП от ${minPsuW} Вт, выбран ${psuW} Вт.`, categories: ['psu', 'gpu', 'cpu'] });
  }

  const psuTier = Number(psu.specs.psu_tier ?? 1);
  const reqPsuTier = minPsuTierFor(Math.max(req.budget, totalPrice), gpu ?? null);
  if (psuTier <= 1) {
    errors.push({ severity: 'error', code: 'PSU_TIER_F', title: 'Опасный блок питания (Tier F)', detail: `${psu.name} относится к ненадёжной категории Tier F.`, categories: ['psu'] });
  } else if (psuTier < reqPsuTier) {
    warnings.push({ severity: 'warning', code: 'PSU_LOW_TIER', title: 'Класс БП ниже уровня сборки', detail: `Рекомендуется БП уровня ≥${reqPsuTier} (Tier B/A), выбран ${psu.specs.tier_label}.`, categories: ['psu', 'gpu'] });
  }

  if (gpu && gpu.specs.needs_12vhpwr && !psu.specs.has_12vhpwr) {
    if (Number(gpu.specs.tdp ?? 0) >= 280) {
      errors.push({ severity: 'error', code: 'MISSING_12VHPWR', title: 'Нужен современный БП ATX 3.0/3.1 (12V-2x6)', detail: `Для ${gpu.name} (${gpu.specs.tdp} Вт) нужен нативный кабель 12V-2x6.`, categories: ['psu', 'gpu'] });
    } else {
      warnings.push({ severity: 'warning', code: 'ADAPTER_12VHPWR', title: 'Подключение GPU через переходник', detail: `У ${psu.name} нет нативного 12V-2x6 — потребуется переходник для ${gpu.name}.`, categories: ['psu', 'gpu'] });
    }
  }

  const reqAir = minAirflowTierFor(cpu, gpu ?? null);
  if (Number(pcCase.specs.airflow_tier ?? 1) < reqAir) {
    errors.push({ severity: 'error', code: 'POOR_AIRFLOW', title: 'Плохая продуваемость корпуса', detail: `Корпус ${pcCase.name} (глухая панель) не обеспечит охлаждение при тепловыделении ${cpuPl2 + (gpu ? Number(gpu.specs.tdp ?? 0) : 0)} Вт.`, categories: ['case', 'gpu', 'cpu'] });
  }

  const effPcie = Math.min(Number(cpu.specs.pcie_gen ?? 4), Number(mobo.specs.pcie_gen ?? 4));
  if (gpu && Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4 && effPcie < 4) {
    errors.push({ severity: 'error', code: 'PCIE_BOTTLENECK', title: 'Ограничение по линиям PCIe 3.0 x8', detail: `${gpu.name} работает по 8 линиям; связка с PCIe 3.0 обрежет пропускную способность.`, categories: ['gpu', 'cpu', 'mobo'] });
  }

  if (req.need_wifi && !mobo.specs.has_wifi) {
    warnings.push({ severity: 'warning', code: 'NO_WIFI', title: 'На плате нет встроенного Wi-Fi', detail: 'Вы указали необходимость Wi-Fi, но выбранная плата не оснащена модулем.', categories: ['mobo'] });
  }

  const reqRam = minRamGbFor(req, gpu ?? null);
  if (Number(ram.specs.gb ?? 16) < reqRam) {
    const issue: CompatibilityIssue = {
      severity: req.profile === 'local_ai' ? 'error' : 'warning',
      code: 'LOW_RAM',
      title: 'Недостаточный объём ОЗУ под задачу',
      detail: `Выбрано ${ram.specs.gb} ГБ, рекомендуется минимум ${reqRam} ГБ.`,
      categories: ['ram', 'gpu'],
    };
    if (issue.severity === 'error') errors.push(issue);
    else warnings.push(issue);
  }

  const reqSsd = minSsdGbFor(req);
  if (Number(ssd.specs.gb ?? 500) < reqSsd) {
    warnings.push({ severity: 'warning', code: 'LOW_SSD', title: 'Малый объём SSD', detail: `Выбрано ${ssd.specs.gb} ГБ, рекомендуется от ${reqSsd} ГБ.`, categories: ['ssd'] });
  }

  const [okPair, pairReasons] = isCpuGpuPairBalanced(cpu, gpu ?? null, req, analyticsMap);
  if (!okPair) {
    for (const reason of pairReasons) {
      errors.push({ severity: 'error', code: 'CPU_GPU_IMBALANCE', title: 'Дисбаланс связки CPU ↔ GPU', detail: reason, categories: ['cpu', 'gpu'] });
    }
  }

  if (!req.budget_unlimited && totalPrice > req.budget) {
    warnings.push({ severity: 'warning', code: 'OVER_BUDGET', title: 'Превышение бюджета', detail: `Итоговая сумма ${fmtRub(totalPrice)} ₽ превышает бюджет ${fmtRub(req.budget)} ₽ на ${fmtRub(totalPrice - req.budget)} ₽.`, categories: [] });
  }

  if (monitor) {
    if (opts?.monitorStoreFallback) {
      warnings.push({
        severity: 'warning',
        code: 'MONITOR_STORE_FALLBACK',
        title: 'Монитор подобран из другого магазина',
        detail: 'В выбранных магазинах нет мониторов в наличии — добавлен оптимальный вариант из другого магазина.',
        categories: ['monitor'],
      });
    }
    const diagIn = Number(monitor.specs.diagonal_in ?? 0);
    const resTier = String(monitor.specs.res_tier || '');
    const hz = Number(monitor.specs.refresh_hz ?? 0);
    if (diagIn >= 27 && resTier === 'Full HD') {
      warnings.push({
        severity: 'warning',
        code: 'MONITOR_LOW_PPI',
        title: 'Крупный пиксель (27"+ Full HD)',
        detail: 'На диагонали от 27" с разрешением Full HD заметна зернистость текста — для 27" комфортнее 2K QHD.',
        categories: ['monitor'],
      });
    }
    if (hz >= 144 && !monitor.specs.has_dp && !monitor.specs.has_hdmi) {
      warnings.push({
        severity: 'warning',
        code: 'MONITOR_PORT_LIMIT',
        title: 'Нет подтверждённого DisplayPort / HDMI',
        detail: `Монитор ${monitor.name} (${hz} Гц) не имеет подтверждённого DP/HDMI в карточке.`,
        categories: ['monitor'],
      });
    }
    if (req.profile === 'gaming' && resTier === '4K UHD' && gpu && Number(gpu.specs.vram_gb ?? 8) < 12) {
      warnings.push({
        severity: 'warning',
        code: 'MONITOR_GPU_RES_MISMATCH',
        title: '4K-монитор при видеокарте <12 ГБ VRAM',
        detail: `Для 4K-игр на ${monitor.name} рекомендуется видеокарта от 12–16 ГБ VRAM (выбрана ${gpu.name}).`,
        categories: ['monitor', 'gpu'],
      });
    }
  }

  return [errors, warnings];
}

export function buildDiagnosticsAndExplanations(
  parts: Record<string, ComponentItem | null>,
  scores: TotalScores,
  req: UserRequest,
  analyticsMap?: AnalyticsMap,
  opts?: { monitorStoreFallback?: boolean }
): [BalanceDiagnostics, string[], Record<string, string>] {
  const cpu = parts.cpu!;
  const gpu = parts.gpu ?? null;
  const mobo = parts.mobo!;
  const ram = parts.ram!;
  const ssd = parts.ssd!;
  const psu = parts.psu!;
  const cooler = parts.cooler!;
  const pcCase = parts.case!;
  const monitor = parts.monitor ?? null;

  const [errors, warnings] = auditBuild(parts, req, analyticsMap, opts);
  const totalPrice = Object.values(parts).reduce((s, p) => s + (p ? p.price : 0), 0);
  const ratio = scores.ratio;
  const ideal = 0.8;
  const aCpu = getItemAnalytics(cpu, analyticsMap);
  const aGpu = gpu ? getItemAnalytics(gpu, analyticsMap) : null;
  const bal = aGpu ? evaluateCpuGpuBalance(aCpu.raw_score, aGpu.raw_score) : null;
  const effBal = aGpu ? computeEffectiveBalanceGap(aCpu.raw_score, aGpu.raw_score, bal!, req, gpu) : null;
  const cpuGpuStatus = !gpu
    ? 'Встроенная графика (iGPU)'
    : effBal!.ceilingSaturated
      ? 'Флагманская связка без ботлнека'
      : bal!.status;

  const peakW = computePeakPowerW(cpu, gpu);
  const psuW = Number(psu.specs.wattage ?? 600);
  const psuLoadPct = Math.round((peakW / Math.max(1, psuW)) * 1000) / 10;

  const vrmDelta = Number(mobo.specs.vrm_tier ?? 2) - Number(cpu.specs.required_vrm_tier ?? 2);
  const vrmStatus =
    vrmDelta >= 1
      ? `Запас VRM отличный (уровень ${mobo.specs.vrm_tier} при требуемом ${cpu.specs.required_vrm_tier})`
      : vrmDelta === 0
        ? `Точное соответствие VRM (уровень ${mobo.specs.vrm_tier})`
        : 'Недостаточный VRM!';

  const cpuPl2 = Number(cpu.specs.pl2_tdp ?? 88);
  const coolerTdp = Number(cooler.specs.tdp_rating ?? 150);
  const coolerMargin = Math.round((coolerTdp / Math.max(1, cpuPl2)) * 10) / 10;
  const coolerStatus = `Кулер ${coolerTdp} Вт на CPU ${cpuPl2} Вт (запас ${coolerMargin}×, ${cooler.specs.noise_dba} дБА)`;

  const effPcie = Math.min(Number(cpu.specs.pcie_gen ?? 4), Number(mobo.specs.pcie_gen ?? 4));
  const pcieStatus = effPcie >= 4 ? `PCIe ${effPcie}.0, без потерь пропускной способности` : 'PCIe 3.0 (ограничение для современных x8 GPU)';
  const ramStatus = `${ram.specs.gb} ГБ (${ram.specs.sticks} планки, ${ram.specs.ram_type}-${ram.specs.mhz} CL${ram.specs.cl})`;
  const airTier = Number(pcCase.specs.airflow_tier ?? 1);
  const airflowStatus =
    airTier >= 3
      ? `Mesh-продув, ${pcCase.specs.fans_included} вент.`
      : airTier === 2
        ? `Базовый продув, ${pcCase.specs.fans_included} вент.`
        : 'Глухая панель (риск перегрева!)';

  const gpuLen = gpu ? Number(gpu.specs.length_mm ?? 0) : 0;
  const maxGpu = Number(pcCase.specs.max_gpu_length_mm ?? 350);
  const clearanceStatus = gpu
    ? `GPU ${gpuLen} мм / корпус до ${maxGpu} мм (запас ${maxGpu - gpuLen} мм)`
    : `Запас под будущую GPU до ${maxGpu} мм`;

  const ratioPenalty = !gpu ? 0 : Math.min(45, scores.corridor_gap * 1.1);

  let balanceIndex = 100 - ratioPenalty - errors.length * 22 - warnings.length * 6;
  if (scores.q_rel < 70) balanceIndex -= (70 - scores.q_rel) * 0.35;
  balanceIndex = Math.round(Math.max(10, Math.min(100, balanceIndex)) * 10) / 10;

  const perfEst = estimateRealWorldPerformance(parts, req, scores.p_core);
  const diagnostics: BalanceDiagnostics = {
    balance_index: balanceIndex,
    cpu_gpu_ratio: Math.round(ratio * 100) / 100,
    ideal_cpu_gpu_ratio: Math.round(ideal * 100) / 100,
    cpu_gpu_status: cpuGpuStatus,
    gpu_budget_share_pct: Math.round(((gpu ? gpu.price : 0) / Math.max(1, totalPrice)) * 1000) / 10,
    cpu_budget_share_pct: Math.round((cpu.price / Math.max(1, totalPrice)) * 1000) / 10,
    peak_power_w: peakW,
    psu_wattage_w: psuW,
    psu_load_pct: psuLoadPct,
    psu_tier_label: String(psu.specs.tier_label || ''),
    vrm_status: vrmStatus,
    cooler_status: coolerStatus,
    pcie_status: pcieStatus,
    ram_status: ramStatus,
    airflow_status: airflowStatus,
    clearance_status: clearanceStatus,
    performance_estimate: perfEst,
    target_gpu_score: scores.target_gpu,
    target_cpu_score: scores.target_cpu,
    heatmap_z: scores.heart_z,
    corridor_gap: scores.corridor_gap,
    warnings,
    errors,
  };

  const explanations = [
    `Связка ${cpu.name} (${aCpu.score}/100, PassMark ${Math.round(aCpu.raw_score).toLocaleString('ru-RU')}) + ${gpu ? `${gpu.name} (${aGpu!.score}/100, PassMark ${Math.round(aGpu!.raw_score).toLocaleString('ru-RU')})` : 'встроенная графика'} — ${cpuGpuStatus.toLowerCase()} (Z=${scores.heart_z}).`,
    `Питание и термопакет согласованы: пиковая нагрузка ~${peakW} Вт на БП ${psuW} Вт (${psuLoadPct}%, ${psu.specs.tier_label}), кулер с запасом ${coolerMargin}×.`,
    perfEst,
  ];

  const partReasons: Record<string, string> = {
    cpu: effBal?.ceilingSaturated
      ? `PassMark ${Math.round(aCpu.raw_score).toLocaleString('ru-RU')} (балл ${aCpu.score}/100, выгода ${aCpu.benefit}/100) — флагманский CPU без ботлнека для топовой GPU.`
      : `PassMark ${Math.round(aCpu.raw_score).toLocaleString('ru-RU')} (балл ${aCpu.score}/100, выгода ${aCpu.benefit}/100) — целевой G3D Mark видеокарты ≥ ${Math.round(scores.target_gpu).toLocaleString('ru-RU')}.`,
    gpu: gpu
      ? `PassMark ${Math.round(aGpu!.raw_score).toLocaleString('ru-RU')} (балл ${aGpu!.score}/100, выгода ${aGpu!.benefit}/100) — оптимальный CPU Mark ≤ ${Math.round(scores.target_cpu).toLocaleString('ru-RU')}.`
      : 'Используется встроенная графика CPU — не переплачиваем за лишнюю дискретную карту.',
    mobo: `Сокет ${mobo.specs.socket}, ${mobo.specs.ram_type}, VRM ур. ${mobo.specs.vrm_tier} (${mobo.specs.has_wifi ? 'с Wi-Fi' : 'без Wi-Fi'}) — стабильно держит ${cpu.name}.`,
    ram: `Двухканал ${ram.specs.gb} ГБ (${ram.specs.ram_type}-${ram.specs.mhz} CL${ram.specs.cl}) — без просадок по пропускной способности.`,
    ssd: `NVMe PCIe ${ssd.specs.pcie_gen}.0 на ${ssd.specs.gb} ГБ (${ssd.specs.read_mbs} МБ/с, ресурс ${ssd.specs.tbw} TBW).`,
    psu: `${psuW} Вт (${psu.specs.tier_label}), нагрузка ${psuLoadPct}% — тихая работа и защита от скачков питания.`,
    cooler: `Рассеивает до ${coolerTdp} Вт при ${cooler.specs.noise_dba} дБА — комфортный запас для ${cpu.name}.`,
    case: `Вмещает GPU до ${maxGpu} мм и кулер до ${pcCase.specs.max_cooler_height_mm} мм, ${airflowStatus}.`,
  };

  if (monitor) {
    const monParts = [
      monitor.specs.diagonal_in ? `${monitor.specs.diagonal_in}"` : null,
      monitor.specs.resolution || monitor.specs.res_tier || null,
      monitor.specs.panel_type ? String(monitor.specs.panel_type) : null,
      monitor.specs.refresh_hz ? `${monitor.specs.refresh_hz} Гц` : null,
      monitor.specs.has_dp ? 'DisplayPort' : null,
      monitor.specs.has_usbc ? 'USB-C' : null,
    ].filter(Boolean);
    partReasons.monitor = `Экран ${monParts.join(', ') || monitor.name} — согласован с профилем и бюджетом сборки.`;
    explanations.push(`Монитор в комплекте: ${monitor.name} (${monParts.slice(0, 4).join(', ')}).`);
  }

  return [diagnostics, explanations, partReasons];
}

export function checkSwapCandidate(
  baseParts: Record<string, ComponentItem | null>,
  category: string,
  candidate: ComponentItem | null,
  req: UserRequest,
  analyticsMap?: AnalyticsMap
): { compatible: boolean; status: 'ok' | 'warning' | 'error'; reason: string; detail: string } {
  const trial = { ...baseParts, [category]: candidate };
  const [errors, warnings] = auditBuild(trial, req, analyticsMap);
  const relErrors = errors.filter((e) => !e.categories.length || e.categories.includes(category));
  const relWarnings = warnings.filter((w) => !w.categories.length || w.categories.includes(category));

  if (relErrors.length) return { compatible: false, status: 'error', reason: relErrors[0].title, detail: relErrors[0].detail };
  if (relWarnings.length) return { compatible: true, status: 'warning', reason: relWarnings[0].title, detail: relWarnings[0].detail };
  return { compatible: true, status: 'ok', reason: 'Полностью совместимо', detail: '' };
}
