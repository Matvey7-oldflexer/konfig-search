import { computeBuildBenchmarks } from './benchmarks';
import { hydratePcBuilderPart } from './builderCatalog';
import { workerCache } from './cache';
import { minAirflowTierFor, minPsuTierFor } from './compatibility';
import { calculateBuildDelivery, optimizeCartPlans, resolveCity } from './delivery';
import {
  type AnalyticsMap,
  computeCatalogAnalytics,
  computeHeatmapCellZ,
  evaluateCpuGpuBalance,
  getItemAnalytics,
  withAnalytics,
} from './methodology';
import { computePowerAndNoiseProfile } from './scoring';
import { parseSmartQuery } from './search';
import { extractCategorySpecFacets, matchesItemSpecFilters, type CategorySpecFacets } from './specFilters';
import {
  parseStoreFilterSet,
  type CompatibilityIssue,
  type ComponentItem,
  type ConfiguratorSlot,
  type Profile,
  type SpecFilterValue,
  type UserRequest,
} from './types';

export const CONFIGURATOR_SLOTS: ConfiguratorSlot[] = [
  'cpu',
  'mobo',
  'psu',
  'case',
  'gpu',
  'cooler',
  'ram',
  'ssd',
  'hdd',
  'monitor',
];

export const CONFIGURATOR_SLOT_SET = new Set<string>(CONFIGURATOR_SLOTS);

export const BASE_REQUIRED_SLOTS: ConfiguratorSlot[] = [
  'cpu',
  'mobo',
  'psu',
  'case',
  'cooler',
  'ram',
  'ssd',
];

export function isConfiguratorSlot(raw: string): raw is ConfiguratorSlot {
  return CONFIGURATOR_SLOT_SET.has(raw);
}

export function normalizeSocket(raw: unknown): string {
  const s = String(raw ?? '')
    .toUpperCase()
    .replace(/Ё/g, 'Е')
    .replace(/^SOCKET\s*/i, '')
    .replace(/[\s\-_]+/g, '');
  return s;
}

export function normalizeFormFactor(raw: unknown): string {
  const s = String(raw ?? '')
    .toUpperCase()
    .replace(/[\s\-_]+/g, '');
  if (!s) return '';
  if (s === 'EATX' || s === 'EXTENDEDATX' || s === 'XLATX') return 'EATX';
  if (s === 'MICROATX' || s === 'MATX' || s === 'UATX') return 'MATX';
  if (s === 'MINIITX' || s === 'ITX' || s === 'THINMINIITX') return 'MINIITX';
  if (s === 'STANDARDATX' || s === 'ATX') return 'ATX';
  if (s.includes('SSICEB')) return 'SSICEB';
  if (s.includes('SSIEEB')) return 'SSIEEB';
  return s;
}

function normalizeRamType(raw: unknown): string {
  const s = String(raw ?? '').toUpperCase().trim();
  if (s.includes('DDR5')) return 'DDR5';
  if (s.includes('DDR4')) return 'DDR4';
  if (s.includes('DDR3')) return 'DDR3';
  if (s.includes('DDR2') || s.includes('DDR-II')) return 'DDR2';
  return s;
}

export function coolerSupportsSocket(supportedRaw: unknown, cpuSocketRaw: unknown): boolean {
  const cpuSock = normalizeSocket(cpuSocketRaw);
  if (!cpuSock) return true;
  const list = Array.isArray(supportedRaw) ? supportedRaw : supportedRaw ? [supportedRaw] : [];
  if (!list.length) return true;
  const normSet = new Set(list.map(normalizeSocket).filter(Boolean));
  if (!normSet.size) return true;
  if (normSet.has(cpuSock)) return true;
  if (normSet.has('LGA115X') && /^LGA115[01256](?:V2)?$/.test(cpuSock)) return true;
  if (normSet.has('LGA1151V2') && cpuSock === 'LGA1151') return true;
  if (normSet.has('LGA1151') && cpuSock === 'LGA1151V2') return true;
  return false;
}

function inferCoolerSocketsFromName(name: string): string[] {
  const low = name.toLowerCase();
  const out: string[] = [];
  if (/\bam5\b/i.test(low)) out.push('AM5');
  if (/\bam4\b/i.test(low)) out.push('AM4');
  if (/lga\s*1851|\b1851\b/i.test(low)) out.push('LGA1851');
  if (/lga\s*1700|\b1700\b/i.test(low)) out.push('LGA1700');
  if (/lga\s*1200|\b1200\b/i.test(low)) out.push('LGA1200');
  if (/lga\s*115[x015]|115x/i.test(low)) out.push('LGA115x');
  if (/\bstr5\b|\btr4\b|\bstrx4\b/i.test(low)) out.push('STR5');
  return out;
}

/**
 * Enriches any catalog item across all 10 Configurator categories with normalized
 * socket, form-factor, iGPU, TDP/VRM, and SODIMM attributes for partial-build checks.
 */
export function hydrateConfiguratorPart(item: ComponentItem): ComponentItem {
  const base = hydratePcBuilderPart(item);
  const specs = { ...(base.specs || {}) };
  const name = base.name || '';
  const low = `${name} ${base.raw_title || ''}`.toLowerCase().replace(/ё/g, 'е');

  if (base.category === 'cpu') {
    if (!specs.socket) {
      if (/ryzen\s*3\s*4300g/i.test(low)) specs.socket = 'AM4';
      else if (/\bepyc\s*9\d{3}/i.test(low)) specs.socket = 'SP5';
    }
    if (specs.has_igpu === undefined) {
      const noIgpu =
        /xeon|threadripper|epyc|\d{4,5}k?f\b|\b(?:7400f|7500f|8400f)\b/i.test(low) ||
        (/ryzen\s*[3579]\s*[1-5]\d{3}/i.test(low) && !/\d{4}g[e]?\b/i.test(low));
      specs.has_igpu = !noIgpu;
    }
    const baseTdp = Number(specs.tdp ?? specs.base_tdp ?? 65);
    if (specs.pl2_tdp === undefined && Number.isFinite(baseTdp) && baseTdp > 0) {
      specs.pl2_tdp = Math.round(baseTdp * (baseTdp >= 120 ? 1.45 : 1.35));
    }
    if (specs.required_vrm_tier === undefined) {
      const pl2 = Number(specs.pl2_tdp ?? baseTdp);
      specs.required_vrm_tier = pl2 >= 210 ? 4 : pl2 >= 135 ? 3 : 2;
    }
  } else if (base.category === 'mobo') {
    if (!specs.socket) {
      if (/\bonboard\b|\bmodt\b|встроенн\w*\s+процессор/i.test(low)) specs.socket = 'BGA (onboard)';
      else if (/\b(?:z790|h770|b760|h670|b660|h610|z690|w680|x13sa)\b/i.test(low)) specs.socket = 'LGA1700';
      else if (/\b(?:z890|b860|h810)\b/i.test(low)) specs.socket = 'LGA1851';
      else if (/\b(?:z590|b560|h570|h510|z490|b460|h470|h410|w480|x12sa)\b/i.test(low)) specs.socket = 'LGA1200';
      else if (/\b(?:x870e?|b850|b840|x670e?|b650e?|a620)\b/i.test(low)) specs.socket = 'AM5';
      else if (/\b(?:x570|b550|a520|x470|b450|a320)\b/i.test(low)) specs.socket = 'AM4';
      else if (/\bga-g41\b|\bg41\b/i.test(low)) specs.socket = 'LGA775';
    }
    const chipset = String(specs.chipset || '').toUpperCase();
    if (specs.vrm_tier === undefined) {
      if (/(?:X870|X670|Z890|Z790|Z690|TRX50|WRX)/i.test(`${chipset} ${name}`)) specs.vrm_tier = 4;
      else if (/(?:B850|B650E|B760|B650|B550|H770|B860|X570)/i.test(`${chipset} ${name}`)) specs.vrm_tier = 3;
      else specs.vrm_tier = 2;
    }
    if (specs.ram_slots === undefined) {
      const ff = normalizeFormFactor(specs.form_factor);
      specs.ram_slots = ff === 'MINIITX' || /(?:A620|A520|H610|H510|H810)/i.test(chipset) ? 2 : 4;
    }
    const ffNorm = normalizeFormFactor(specs.form_factor);
    if (ffNorm === 'MATX') specs.form_factor = 'mATX';
    else if (ffNorm === 'MINIITX') specs.form_factor = 'Mini-ITX';
    else if (ffNorm === 'ATX') specs.form_factor = 'ATX';
    else if (ffNorm === 'EATX') specs.form_factor = 'E-ATX';
  } else if (base.category === 'case') {
    const rawFfs = Array.isArray(specs.supported_form_factors) ? specs.supported_form_factors : [];
    if (rawFfs.length) {
      const mapped = new Set<string>();
      for (const ff of rawFfs) {
        const nf = normalizeFormFactor(ff);
        if (nf === 'ATX') mapped.add('ATX');
        else if (nf === 'MATX') mapped.add('mATX');
        else if (nf === 'MINIITX') mapped.add('Mini-ITX');
        else if (nf === 'EATX') mapped.add('E-ATX');
        else mapped.add(String(ff));
      }
      specs.supported_form_factors = [...mapped];
    }
  } else if (base.category === 'ram') {
    if (!specs.ram_type) {
      if (/ddr-?ii|ddr2/i.test(low)) specs.ram_type = 'DDR2';
      else if (/ddr5/i.test(low)) specs.ram_type = 'DDR5';
      else if (/ddr4/i.test(low)) specs.ram_type = 'DDR4';
      else if (/ddr3/i.test(low)) specs.ram_type = 'DDR3';
    }
    const ff = String(specs.form_factor || '').toUpperCase();
    if (ff === 'SO-DIMM' || /so-?dimm|для\s+ноутбук/i.test(low)) {
      specs.form_factor = 'SO-DIMM';
      specs.is_sodimm = true;
    }
    if (ff === 'RDIMM' || ff === 'LRDIMM' || /\b(?:rdimm|lrdimm|ecc\s*reg|registered)\b|серверн/i.test(low)) {
      specs.is_rdimm = true;
    }
  } else if (base.category === 'cooler') {
    const existingSocks = Array.isArray(specs.supported_sockets) ? specs.supported_sockets : [];
    if (!existingSocks.length) {
      const inferred = inferCoolerSocketsFromName(name);
      if (inferred.length) specs.supported_sockets = inferred;
    }
  }

  return { ...base, specs };
}

export function requiredPsuWattagePartial(cpu: ComponentItem | null, gpu: ComponentItem | null): number {
  const cpuPl2 = cpu ? Number(cpu.specs.pl2_tdp ?? cpu.specs.tdp ?? 95) : 120;
  const gpuTdp = gpu ? Number(gpu.specs.tdp ?? 0) : 0;
  const peak = cpuPl2 + Math.round(gpuTdp * 1.2) + 80;
  return Math.ceil((peak * 1.22) / 50) * 50;
}

export interface PartialAuditResult {
  errors: CompatibilityIssue[];
  warnings: CompatibilityIssue[];
  bySlot: Record<string, { status: 'ok' | 'warning' | 'error'; messages: string[] }>;
}

/**
 * Evaluates all applicable hardware compatibility checks for any 0..10-slot Configurator selection.
 */
export function auditPartialBuild(
  selectedParts: Partial<Record<ConfiguratorSlot, ComponentItem | null>>,
  analyticsMap?: AnalyticsMap
): PartialAuditResult {
  const errors: CompatibilityIssue[] = [];
  const warnings: CompatibilityIssue[] = [];
  const bySlot: Record<string, { status: 'ok' | 'warning' | 'error'; messages: string[] }> = {};

  const pushIssue = (issue: CompatibilityIssue) => {
    if (issue.severity === 'error') errors.push(issue);
    else warnings.push(issue);
    for (const cat of issue.categories) {
      const cur = bySlot[cat] ?? { status: 'ok' as const, messages: [] };
      cur.messages.push(issue.detail || issue.title);
      if (issue.severity === 'error') cur.status = 'error';
      else if (cur.status !== 'error') cur.status = 'warning';
      bySlot[cat] = cur;
    }
  };

  const cpu = selectedParts.cpu ?? null;
  const gpu = selectedParts.gpu ?? null;
  const mobo = selectedParts.mobo ?? null;
  const ram = selectedParts.ram ?? null;
  const psu = selectedParts.psu ?? null;
  const cooler = selectedParts.cooler ?? null;
  const pcCase = selectedParts.case ?? null;
  const monitor = selectedParts.monitor ?? null;

  for (const slot of CONFIGURATOR_SLOTS) {
    if (selectedParts[slot]) {
      bySlot[slot] = { status: 'ok', messages: [] };
    }
  }

  // 1. CPU <-> Motherboard socket & VRM
  if (cpu && mobo) {
    const cpuSock = normalizeSocket(cpu.specs.socket);
    const moboSock = normalizeSocket(mobo.specs.socket);
    if ((cpuSock || moboSock) && cpuSock !== moboSock) {
      pushIssue({
        severity: 'error',
        code: 'SOCKET_MISMATCH',
        title: 'Несовместимые сокеты CPU и платы',
        detail: `${cpu.name} (${cpu.specs.socket || 'нет данных'}) не подходит к ${mobo.name} (${mobo.specs.socket || 'не подтверждён сокет'}).`,
        categories: ['cpu', 'mobo'],
      });
    }
    const reqVrm = Number(cpu.specs.required_vrm_tier ?? 2);
    const vrm = Number(mobo.specs.vrm_tier ?? 2);
    if (vrm < reqVrm) {
      pushIssue({
        severity: 'warning',
        code: 'WEAK_VRM',
        title: 'Слабый VRM платы под этот CPU',
        detail: `${cpu.name} (PL2 ${cpu.specs.pl2_tdp ?? cpu.specs.tdp ?? 125} Вт) желателен с VRM уровня ≥${reqVrm}, у платы уровень ${vrm}.`,
        categories: ['cpu', 'mobo'],
      });
    }
  }

  // 2. RAM <-> Motherboard type, form factor & slots
  if (ram && mobo) {
    const moboRam = normalizeRamType(mobo.specs.ram_type);
    const ramType = normalizeRamType(ram.specs.ram_type);
    if ((moboRam || ramType) && moboRam !== ramType) {
      pushIssue({
        severity: 'error',
        code: 'RAM_TYPE_MISMATCH',
        title: 'Несовместимый тип ОЗУ',
        detail: `Материнская плата требует ${moboRam || 'не указан'}, а выбрана память ${ramType || 'не указан'}.`,
        categories: ['mobo', 'ram'],
      });
    }
    if (Number(ram.specs.sticks ?? 2) > Number(mobo.specs.ram_slots ?? 4)) {
      pushIssue({
        severity: 'error',
        code: 'RAM_SLOTS',
        title: 'Не хватает слотов ОЗУ',
        detail: `В комплекте ${ram.specs.sticks} планок, на плате ${mobo.specs.ram_slots} слотов.`,
        categories: ['mobo', 'ram'],
      });
    }
  }

  if (ram) {
    const moboFf = String(mobo?.specs.form_factor || '').toUpperCase();
    if (ram.specs.is_sodimm && !moboFf.includes('SO-DIMM')) {
      pushIssue({
        severity: 'error',
        code: 'RAM_SODIMM',
        title: 'Ноутбучная память SO-DIMM не подходит для ПК',
        detail: `${ram.name} — модуль формата SO-DIMM для ноутбуков и мини-ПК, нужен настольный DIMM.`,
        categories: mobo ? ['ram', 'mobo'] : ['ram'],
      });
    } else if (ram.specs.is_rdimm && (!cpu || !/xeon|epyc|threadripper/i.test(cpu.name))) {
      pushIssue({
        severity: 'error',
        code: 'RAM_RDIMM',
        title: 'Серверная память RDIMM / ECC Reg',
        detail: `${ram.name} требует серверный процессор (Xeon / EPYC / Threadripper) и не запустится на обычной плате.`,
        categories: mobo ? ['ram', 'mobo'] : ['ram'],
      });
    }
    if (Number(ram.specs.sticks ?? 2) < 2) {
      pushIssue({
        severity: 'warning',
        code: 'SINGLE_CHANNEL_RAM',
        title: 'Одноканальный режим памяти (1 модуль)',
        detail: 'Одна планка снижает пропускную способность ОЗУ вдвое — рекомендуем комплект из 2 модулей.',
        categories: ['ram'],
      });
    }
  }

  // 3. Motherboard <-> Case form factor
  if (mobo && pcCase) {
    const moboFf = normalizeFormFactor(mobo.specs.form_factor);
    const supRaw = Array.isArray(pcCase.specs.supported_form_factors) ? pcCase.specs.supported_form_factors : [];
    const supSet = new Set(supRaw.map(normalizeFormFactor).filter(Boolean));
    if (moboFf && supSet.size > 0 && !supSet.has(moboFf)) {
      pushIssue({
        severity: 'error',
        code: 'FORM_FACTOR_MISMATCH',
        title: 'Плата не помещается в корпус',
        detail: `Форм-фактор платы ${mobo.specs.form_factor} не поддерживается корпусом ${pcCase.name}.`,
        categories: ['mobo', 'case'],
      });
    }
  }

  // 4. GPU <-> Case length
  if (gpu && pcCase) {
    const gpuLen = Number(gpu.specs.length_mm ?? 0);
    const maxGpu = Number(pcCase.specs.max_gpu_length_mm ?? 0);
    if (gpuLen > 0 && maxGpu > 0 && gpuLen > maxGpu) {
      pushIssue({
        severity: 'error',
        code: 'GPU_LENGTH',
        title: 'Видеокарта не помещается по длине',
        detail: `Длина GPU ${gpuLen} мм превышает максимум корпуса ${maxGpu} мм.`,
        categories: ['gpu', 'case'],
      });
    }
  }

  // 5. CPU iGPU warning when GPU absent
  if (cpu && !gpu && cpu.specs.has_igpu === false) {
    pushIssue({
      severity: 'warning',
      code: 'NO_VIDEO_OUTPUT',
      title: 'Процессор без встроенной графики',
      detail: `У ${cpu.name} нет iGPU — обязательно добавьте дискретную видеокарту для вывода изображения.`,
      categories: ['cpu'],
    });
  }

  // 6. CPU <-> Cooler socket & TDP
  if (cpu && cooler) {
    const coolerSocks = Array.isArray(cooler.specs.supported_sockets) ? cooler.specs.supported_sockets : [];
    if (coolerSocks.length > 0 && cpu.specs.socket && !coolerSupportsSocket(coolerSocks, cpu.specs.socket)) {
      pushIssue({
        severity: 'error',
        code: 'COOLER_SOCKET',
        title: 'Кулер не совместим с сокетом CPU',
        detail: `${cooler.name} не имеет крепления под сокет ${cpu.specs.socket}.`,
        categories: ['cpu', 'cooler'],
      });
    }
    const cpuPl2 = Number(cpu.specs.pl2_tdp ?? cpu.specs.tdp ?? 88);
    const coolerTdp = Number(cooler.specs.tdp_rating ?? 0);
    if (coolerTdp > 0 && coolerTdp < Math.trunc(cpuPl2 * 1.15)) {
      pushIssue({
        severity: coolerTdp < cpuPl2 ? 'error' : 'warning',
        code: 'WEAK_COOLER',
        title: 'Недостаточный отвод тепла кулера',
        detail: `Кулер рассчитан на ${coolerTdp} Вт, пиковое тепловыделение ${cpu.name} — ${cpuPl2} Вт.`,
        categories: ['cpu', 'cooler'],
      });
    }
  }

  // 7. Cooler <-> Case radiator & tower height
  if (cooler && pcCase) {
    const rad = Number(cooler.specs.radiator_mm ?? 0);
    if (rad > 0) {
      const supRads = Array.isArray(pcCase.specs.supported_radiators)
        ? pcCase.specs.supported_radiators.map(Number).filter((x) => x > 0)
        : [];
      if (supRads.length > 0 && !supRads.includes(rad)) {
        pushIssue({
          severity: 'error',
          code: 'RADIATOR_FIT',
          title: 'Радиатор СЖО не помещается в корпус',
          detail: `Радиатор ${rad} мм не поддерживается корпусом ${pcCase.name}.`,
          categories: ['cooler', 'case'],
        });
      }
    } else {
      const h = Number(cooler.specs.height_mm ?? 0);
      const maxH = Number(pcCase.specs.max_cooler_height_mm ?? 0);
      if (h > 0 && maxH > 0 && h > maxH) {
        pushIssue({
          severity: 'error',
          code: 'COOLER_HEIGHT',
          title: 'Кулер слишком высокий для корпуса',
          detail: `Высота кулера ${h} мм превышает ограничение корпуса ${maxH} мм.`,
          categories: ['cooler', 'case'],
        });
      }
    }
  }

  // 8. PSU checks (length, tier, wattage, 12VHPWR)
  if (psu && pcCase) {
    const pLen = Number(psu.specs.length_mm ?? 0);
    const maxP = Number(pcCase.specs.max_psu_length_mm ?? 0);
    if (pLen > 0 && maxP > 0 && pLen > maxP) {
      pushIssue({
        severity: 'error',
        code: 'PSU_LENGTH',
        title: 'БП не помещается в отсек корпуса',
        detail: `Длина БП ${pLen} мм превышает лимит корпуса ${maxP} мм.`,
        categories: ['psu', 'case'],
      });
    }
  }

  if (psu) {
    const psuTier = Number(psu.specs.psu_tier ?? 2);
    if (psuTier <= 1) {
      pushIssue({
        severity: 'error',
        code: 'PSU_TIER_F',
        title: 'Ненадёжный блок питания (Tier F)',
        detail: `${psu.name} относится к бюджетной/ненадёжной группе Tier F.`,
        categories: ['psu'],
      });
    } else if (gpu) {
      const reqTier = minPsuTierFor((cpu?.price || 0) + gpu.price + 40000, gpu);
      if (psuTier < reqTier) {
        pushIssue({
          severity: 'warning',
          code: 'PSU_LOW_TIER',
          title: 'Класс БП ниже уровня видеокарты',
          detail: `Под ${gpu.name} рекомендуем БП уровня ≥${reqTier} (Tier B/A), выбран ${psu.specs.tier_label || 'ниже уровнем'}.`,
          categories: ['psu', 'gpu'],
        });
      }
    }

    if (cpu || gpu) {
      const minW = requiredPsuWattagePartial(cpu, gpu);
      const psuW = Number(psu.specs.wattage ?? 0);
      if (psuW > 0 && psuW < minW) {
        pushIssue({
          severity: 'error',
          code: 'PSU_UNDERPOWERED',
          title: 'Не хватает мощности БП',
          detail: `Под выбранные CPU/GPU требуется БП от ${minW} Вт, выбран ${psuW} Вт.`,
          categories: gpu && cpu ? ['psu', 'gpu', 'cpu'] : gpu ? ['psu', 'gpu'] : ['psu', 'cpu'],
        });
      }
    }

    if (gpu && gpu.specs.needs_12vhpwr && !psu.specs.has_12vhpwr) {
      const gpuTdp = Number(gpu.specs.tdp ?? 0);
      pushIssue({
        severity: gpuTdp >= 350 ? 'error' : 'warning',
        code: gpuTdp >= 350 ? 'MISSING_12VHPWR' : 'ADAPTER_12VHPWR',
        title: gpuTdp >= 350 ? 'Требуется БП ATX 3.0/3.1 (12V-2x6)' : 'Питание GPU через переходник',
        detail: `Для ${gpu.name} (${gpuTdp || 250} Вт) желателен нативный кабель 12V-2x6.`,
        categories: ['psu', 'gpu'],
      });
    }
  }

  // 9. Airflow & PCIe bottleneck
  if (cpu && pcCase) {
    const reqAir = minAirflowTierFor(cpu, gpu);
    if (Number(pcCase.specs.airflow_tier ?? 3) < reqAir) {
      pushIssue({
        severity: 'warning',
        code: 'POOR_AIRFLOW',
        title: 'Сдержанная продуваемость корпуса',
        detail: `При суммарном тепловыделении CPU+GPU желателен корпус с сетчатым фронтом.`,
        categories: ['case', 'cpu'],
      });
    }
  }

  if (gpu && (cpu || mobo)) {
    const cpuPcie = cpu ? Number(cpu.specs.pcie_gen ?? 4) : 4;
    const moboPcie = mobo ? Number(mobo.specs.pcie_gen ?? 4) : 4;
    const effPcie = Math.min(cpuPcie, moboPcie);
    if (Number(gpu.specs.pcie_lanes ?? 16) === 8 && Number(gpu.specs.pcie_gen ?? 4) >= 4 && effPcie < 4) {
      pushIssue({
        severity: 'warning',
        code: 'PCIE_BOTTLENECK',
        title: 'Ограничение шины PCIe 3.0 x8',
        detail: `${gpu.name} использует 8 линий PCIe — на платформе PCIe 3.0 возможна потеря части FPS.`,
        categories: ['gpu', ...(cpuPcie < 4 ? ['cpu'] : []), ...(moboPcie < 4 ? ['mobo'] : [])],
      });
    }
  }

  // 10. CPU <-> GPU PassMark corridor balance warning
  if (cpu && gpu) {
    const rawCpu = getItemAnalytics(cpu, analyticsMap).raw_score;
    const rawGpu = getItemAnalytics(gpu, analyticsMap).raw_score;
    const bal = evaluateCpuGpuBalance(rawCpu, rawGpu);
    if (rawGpu > bal.corridor_hi && bal.corridor_gap > 28) {
      pushIssue({
        severity: 'warning',
        code: 'CPU_GPU_IMBALANCE',
        title: 'Процессор может ограничивать видеокарту',
        detail: `CPU Mark ${Math.round(rawCpu).toLocaleString('ru-RU')} уступает уровню GPU ${Math.round(rawGpu).toLocaleString('ru-RU')} (отклонение ${bal.corridor_gap}%).`,
        categories: ['cpu', 'gpu'],
      });
    }
  }

  // 11. Monitor checks
  if (monitor) {
    const diagIn = Number(monitor.specs.diagonal_in ?? 0);
    const resTier = String(monitor.specs.res_tier || '');
    if (diagIn >= 27 && resTier === 'Full HD') {
      pushIssue({
        severity: 'warning',
        code: 'MONITOR_LOW_PPI',
        title: 'Крупный пиксель (27"+ Full HD)',
        detail: 'На диагонали от 27" в Full HD шрифты менее чёткие — комфортнее 2K QHD.',
        categories: ['monitor'],
      });
    }
    if (resTier === '4K UHD' && gpu && Number(gpu.specs.vram_gb ?? 8) < 12) {
      pushIssue({
        severity: 'warning',
        code: 'MONITOR_GPU_RES_MISMATCH',
        title: '4K-монитор и видеокарта <12 ГБ VRAM',
        detail: `Для 4K-игр на ${monitor.name} желательна видеокарта от 12–16 ГБ VRAM.`,
        categories: ['monitor', 'gpu'],
      });
    }
  }

  return { errors, warnings, bySlot };
}

function getCachedCategoryAnalytics(
  category: ConfiguratorSlot,
  hydratedItems: ComponentItem[],
  storeFilter: string
): AnalyticsMap {
  const key = `cfg_analytics:${category}:${storeFilter}`;
  const hit = workerCache.get(key) as AnalyticsMap | undefined;
  if (hit && hit.size >= Math.min(hydratedItems.length, 5)) return hit;
  const map = computeCatalogAnalytics({ [category]: hydratedItems });
  workerCache.set(key, map, 15 * 60_000);
  return map;
}

function getActiveConstraintPills(
  category: ConfiguratorSlot,
  selected: Partial<Record<ConfiguratorSlot, ComponentItem | null>>
): string[] {
  const pills: string[] = [];
  if (category === 'cpu') {
    if (selected.mobo?.specs.socket) pills.push(`Сокет ${selected.mobo.specs.socket}`);
    if (selected.cooler && Array.isArray(selected.cooler.specs.supported_sockets) && selected.cooler.specs.supported_sockets.length) {
      pills.push(`Крепление кулера (${selected.cooler.name.split(' ')[0]})`);
    }
  } else if (category === 'mobo') {
    if (selected.cpu?.specs.socket) pills.push(`Сокет ${selected.cpu.specs.socket}`);
    if (selected.ram?.specs.ram_type) pills.push(`ОЗУ ${selected.ram.specs.ram_type}`);
    if (selected.case && Array.isArray(selected.case.specs.supported_form_factors)) {
      pills.push(`Корпус: ${selected.case.specs.supported_form_factors.slice(0, 3).join('/')}`);
    }
  } else if (category === 'ram') {
    if (selected.mobo?.specs.ram_type) pills.push(`Тип ${selected.mobo.specs.ram_type}`);
    if (selected.mobo?.specs.ram_slots) pills.push(`≤ ${selected.mobo.specs.ram_slots} планок`);
  } else if (category === 'cooler') {
    if (selected.cpu?.specs.socket) pills.push(`Сокет ${selected.cpu.specs.socket}`);
    if (selected.case?.specs.max_cooler_height_mm) pills.push(`Высота ≤ ${selected.case.specs.max_cooler_height_mm} мм`);
  } else if (category === 'gpu') {
    if (selected.case?.specs.max_gpu_length_mm) pills.push(`Длина ≤ ${selected.case.specs.max_gpu_length_mm} мм`);
    if (selected.psu?.specs.wattage) pills.push(`БП ${selected.psu.specs.wattage} Вт`);
  } else if (category === 'case') {
    if (selected.mobo?.specs.form_factor) pills.push(`Плата ${selected.mobo.specs.form_factor}`);
    if (selected.gpu?.specs.length_mm) pills.push(`GPU от ${selected.gpu.specs.length_mm} мм`);
    if (selected.cooler && Number(selected.cooler.specs.radiator_mm ?? 0) > 0) {
      pills.push(`СЖО ${selected.cooler.specs.radiator_mm} мм`);
    } else if (selected.cooler?.specs.height_mm) {
      pills.push(`Кулер от ${selected.cooler.specs.height_mm} мм`);
    }
  } else if (category === 'psu') {
    if (selected.cpu || selected.gpu) {
      pills.push(`От ${requiredPsuWattagePartial(selected.cpu ?? null, selected.gpu ?? null)} Вт`);
    }
    if (selected.gpu?.specs.needs_12vhpwr && Number(selected.gpu.specs.tdp ?? 0) >= 350) {
      pills.push('Разъём 12V-2x6');
    }
  }
  return pills;
}

export interface ConfiguratorCandidatesParams {
  category: ConfiguratorSlot;
  store_filter?: string;
  q?: string;
  sort?: 'benefit_desc' | 'score_desc' | 'price_asc' | 'price_desc';
  only_compatible?: boolean;
  spec_filters?: Record<string, SpecFilterValue>;
  min_price?: number;
  max_price?: number;
  limit?: number;
  offset?: number;
}

export function queryConfiguratorCandidates(
  allCategoryItems: ComponentItem[],
  selectedOtherParts: Partial<Record<ConfiguratorSlot, ComponentItem | null>>,
  params: ConfiguratorCandidatesParams
) {
  const category = params.category;
  const storeFilter = params.store_filter || 'all';
  const allowedStores = parseStoreFilterSet(storeFilter);
  const sortMode = params.sort || 'benefit_desc';
  const onlyCompat = params.only_compatible !== false;
  const limit = Math.max(1, Math.min(60, Number(params.limit || 24)));
  const offset = Math.max(0, Number(params.offset || 0));

  // Hydrate all category items and compute category-wide normalized score/benefit
  const hydratedAll = allCategoryItems
    .filter((it) => !it.is_trap && it.in_stock && it.price > 0)
    .map(hydrateConfiguratorPart);

  const hydratedSelected: Partial<Record<ConfiguratorSlot, ComponentItem | null>> = {};
  for (const [k, v] of Object.entries(selectedOtherParts)) {
    if (v && k !== category) hydratedSelected[k as ConfiguratorSlot] = hydrateConfiguratorPart(v);
  }

  const analyticsMap = getCachedCategoryAnalytics(category, hydratedAll, 'all');

  // Evaluate compatibility of each candidate against active selections
  type EvaluatedCand = {
    item: ComponentItem;
    compatStatus: 'compatible' | 'warning' | 'incompatible';
    compatReason: string;
    warnings: string[];
    storeFilteredItem: ComponentItem;
  };

  const storeCounts: Record<string, number> = {};
  const evaluatedAll: EvaluatedCand[] = [];
  let compatibleCount = 0;
  let incompatibleCount = 0;

  for (const rawItem of hydratedAll) {
    const item = withAnalytics(rawItem, analyticsMap);
    const partial = { ...hydratedSelected, [category]: item };
    const audit = auditPartialBuild(partial, analyticsMap);
    const myErrors = audit.errors.filter((e) => e.categories.includes(category) || e.categories.length === 0);
    const myWarnings = audit.warnings.filter((w) => w.categories.includes(category));
    const compatStatus: 'compatible' | 'warning' | 'incompatible' = myErrors.length
      ? 'incompatible'
      : myWarnings.length
        ? 'warning'
        : 'compatible';

    if (compatStatus === 'incompatible') incompatibleCount += 1;
    else compatibleCount += 1;

    // Count store coverage on compatible pool (or all pool if only_compatible=false)
    if (!onlyCompat || compatStatus !== 'incompatible') {
      const seenStores = new Set<string>();
      for (const o of item.offers) {
        if (o.in_stock && o.price > 0 && o.store_id) seenStores.add(o.store_id.toLowerCase());
      }
      if (!seenStores.size && item.store_id) seenStores.add(item.store_id.toLowerCase());
      for (const sid of seenStores) {
        storeCounts[sid] = (storeCounts[sid] || 0) + 1;
      }
    }

    let storeFilteredItem = item;
    if (allowedStores) {
      const matchedOffers = item.offers.filter(
        (o) => allowedStores.has(o.store_id.toLowerCase()) && o.in_stock && o.price > 0
      );
      if (!matchedOffers.length) continue;
      const best = matchedOffers[0];
      storeFilteredItem = {
        ...item,
        price: best.price,
        store: best.store_name,
        store_id: best.store_id,
        url: best.url || item.url,
        offers: matchedOffers,
      };
    }

    evaluatedAll.push({
      item,
      compatStatus,
      compatReason: myErrors[0]?.detail || myWarnings[0]?.detail || '',
      warnings: myWarnings.map((w) => w.title),
      storeFilteredItem,
    });
  }

  const compatPool = evaluatedAll
    .filter((c) => (!onlyCompat || c.compatStatus !== 'incompatible'))
    .map((c) => c.storeFilteredItem);

  const facets: CategorySpecFacets = extractCategorySpecFacets(category, compatPool);
  let minBound = Infinity;
  let maxBound = 0;
  for (const it of compatPool) {
    if (it.price < minBound) minBound = it.price;
    if (it.price > maxBound) maxBound = it.price;
  }

  // Apply search, price bounds, and dynamic spec filters
  const parsedQ = params.q && params.q.trim() ? parseSmartQuery(params.q) : null;
  const effMinPrice = Math.max(0, Number(params.min_price || 0), Number(parsedQ?.min_price || 0));
  const effMaxPrice = Number(params.max_price || 0) || Number(parsedQ?.max_price || 0) || 0;
  const qTokens = parsedQ?.tokens || [];

  const filtered = evaluatedAll.filter((c) => {
    if (onlyCompat && c.compatStatus === 'incompatible') return false;
    const it = c.storeFilteredItem;
    if (effMinPrice > 0 && it.price < effMinPrice) return false;
    if (effMaxPrice > 0 && it.price > effMaxPrice) return false;
    if (params.spec_filters && !matchesItemSpecFilters(it, params.spec_filters)) return false;
    if (qTokens.length > 0) {
      const hay = `${it.name} ${it.brand} ${it.mpn} ${Object.values(it.specs || {}).map((v) => (Array.isArray(v) ? v.join(' ') : String(v ?? ''))).join(' ')}`
        .toLowerCase()
        .replace(/ё/g, 'е');
      for (const altGroup of qTokens) {
        if (!altGroup.some((tok) => hay.includes(tok))) return false;
      }
    }
    return true;
  });

  const compatRank = (s: 'compatible' | 'warning' | 'incompatible') => (s === 'compatible' ? 0 : s === 'warning' ? 1 : 2);
  filtered.sort((a, b) => {
    const cr = compatRank(a.compatStatus) - compatRank(b.compatStatus);
    if (cr !== 0) return cr;
    const anA = a.item.analytics!;
    const anB = b.item.analytics!;
    if (sortMode === 'price_asc') return a.storeFilteredItem.price - b.storeFilteredItem.price || anB.benefit - anA.benefit;
    if (sortMode === 'price_desc') return b.storeFilteredItem.price - a.storeFilteredItem.price || anB.score - anA.score;
    if (sortMode === 'score_desc') return anB.score - anA.score || anB.benefit - anA.benefit || a.storeFilteredItem.price - b.storeFilteredItem.price;
    return anB.benefit - anA.benefit || anB.score - anA.score || a.storeFilteredItem.price - b.storeFilteredItem.price;
  });

  const page = filtered.slice(offset, offset + limit);

  return {
    category,
    counts: {
      total: hydratedAll.length,
      compatible: compatibleCount,
      incompatible: incompatibleCount,
      filtered: filtered.length,
    },
    active_constraints: getActiveConstraintPills(category, hydratedSelected),
    store_counts: storeCounts,
    price_bounds: {
      min: Number.isFinite(minBound) ? Math.floor(minBound / 100) * 100 : 0,
      max: maxBound > 0 ? Math.ceil(maxBound / 100) * 100 : 0,
    },
    facets,
    items: page.map((c) => ({
      ...c.storeFilteredItem,
      compatibility: {
        status: c.compatStatus,
        reason: c.compatReason,
        warnings: c.warnings,
      },
    })),
  };
}

function getEffectiveOffer(item: ComponentItem, preferredStoreId?: string) {
  if (!preferredStoreId || !item.offers?.length) return null;
  return item.offers.find((o) => o.store_id.toLowerCase() === preferredStoreId.toLowerCase() && o.in_stock) || null;
}

/**
 * Evaluates a partial or complete manual Configurator build, returning live progress,
 * multi-store pricing, delivery, CPU-GPU balance, wattage/PSU headroom, and FPS/LLM preview.
 */
export function evaluateConfiguratorBuild(
  rawSelected: Partial<Record<ConfiguratorSlot, ComponentItem | null>>,
  opts: {
    city?: string;
    profile?: Profile;
    selected_offers?: Record<string, string>;
  } = {}
) {
  const selectedParts: Partial<Record<ConfiguratorSlot, ComponentItem | null>> = {};
  const cityMeta = resolveCity(opts.city || 'kamensk');
  const selectedOffers = opts.selected_offers || {};

  let totalPrice = 0;
  let multiStoreSavings = 0;
  let totalSelected = 0;
  const storesMap = new Map<string, { store_id: string; store_name: string; count: number; subtotal: number }>();

  for (const slot of CONFIGURATOR_SLOTS) {
    const raw = rawSelected[slot];
    if (!raw) {
      selectedParts[slot] = null;
      continue;
    }
    const slotAnalytics = workerCache.get(`cfg_analytics:${slot}:all`) as AnalyticsMap | undefined;
    let item = withAnalytics(hydrateConfiguratorPart(raw), slotAnalytics);
    const override = getEffectiveOffer(item, selectedOffers[slot]);
    if (override) {
      item = {
        ...item,
        price: override.price,
        store_id: override.store_id,
        store: override.store_name,
        url: override.url || item.url,
        raw_title: override.raw_title || item.raw_title,
      };
    }
    selectedParts[slot] = item;
    totalSelected += 1;
    totalPrice += item.price;

    if (item.offers.length >= 2) {
      const maxP = Math.max(...item.offers.map((o) => o.price));
      multiStoreSavings += Math.max(0, maxP - item.price);
    }
    const sid = item.store_id || 'unknown';
    const cur = storesMap.get(sid) ?? { store_id: sid, store_name: item.store, count: 0, subtotal: 0 };
    cur.count += 1;
    cur.subtotal += item.price;
    storesMap.set(sid, cur);
  }

  const audit = auditPartialBuild(selectedParts);
  const cpu = selectedParts.cpu ?? null;
  const gpu = selectedParts.gpu ?? null;
  const needsGpu = Boolean(cpu && cpu.specs.has_igpu === false);
  const requiredSlots: ConfiguratorSlot[] = needsGpu ? [...BASE_REQUIRED_SLOTS, 'gpu'] : [...BASE_REQUIRED_SLOTS];
  const missingRequired = requiredSlots.filter((s) => !selectedParts[s]);
  const requiredFilled = requiredSlots.length - missingRequired.length;

  const deliveryItems = CONFIGURATOR_SLOTS.filter((s) => Boolean(selectedParts[s])).map((s) => {
    const p = selectedParts[s]!;
    return { store_id: p.store_id, store_name: p.store, category: p.category, specs: p.specs };
  });
  const delivery = deliveryItems.length ? calculateBuildDelivery(deliveryItems, cityMeta) : null;

  const planInputs = CONFIGURATOR_SLOTS.filter((s) => Boolean(selectedParts[s])).map((s) => ({
    key: s,
    part: selectedParts[s]!,
  }));
  const cartPlans = planInputs.length ? optimizeCartPlans(planInputs, cityMeta) : [];

  const peakPowerW = cpu || gpu
    ? (cpu ? Number(cpu.specs.pl2_tdp ?? cpu.specs.tdp ?? 95) : 100) +
      (gpu ? Math.round(Number(gpu.specs.tdp ?? 0) * 1.2) : 0) +
      80
    : 0;
  const recommendedPsuW = cpu || gpu ? requiredPsuWattagePartial(cpu, gpu) : 0;
  const psuW = selectedParts.psu ? Number(selectedParts.psu.specs.wattage ?? 0) : 0;
  const powerProfile = totalSelected > 0 ? computePowerAndNoiseProfile(selectedParts as Record<string, ComponentItem | null>) : null;

  let balance: {
    score: number;
    ratio: number;
    status: string;
    corridor_gap: number;
    z_index: number;
    in_corridor: boolean;
  } | null = null;

  if (cpu && gpu) {
    const aCpu = getItemAnalytics(cpu);
    const aGpu = getItemAnalytics(gpu);
    const bal = evaluateCpuGpuBalance(aCpu.raw_score, aGpu.raw_score);
    const zIndex = computeHeatmapCellZ(aCpu, aGpu).z;
    const score = Math.max(20, Math.min(100, Math.round(100 - bal.corridor_gap * 1.15)));
    balance = {
      score,
      ratio: bal.ratio,
      status: bal.status,
      corridor_gap: bal.corridor_gap,
      z_index: zIndex,
      in_corridor: bal.in_corridor,
    };
  }

  let benchmarks: Record<string, unknown> | null = null;
  let benchmarksEstimated = false;
  if (cpu && (gpu || cpu.specs.has_igpu)) {
    const virtualMobo: ComponentItem = selectedParts.mobo ?? ({
      id: '_v_mobo',
      vertical: 'pc_parts',
      category: 'mobo',
      name: 'Virtual PCIe 4.0',
      brand: 'KONFIG',
      mpn: '',
      price: 0,
      in_stock: true,
      tier: 3,
      specs: { pcie_gen: 4, ram_type: 'DDR5' },
      benchmarks: {},
      description: '',
      url: '',
      store: '',
      store_id: '',
      raw_title: '',
      image_url: '',
      verified_at: 0,
      offers: [],
      is_trap: false,
    });
    const virtualRam: ComponentItem = selectedParts.ram ?? ({
      id: '_v_ram',
      vertical: 'pc_parts',
      category: 'ram',
      name: 'Virtual 32GB DDR5',
      brand: 'KONFIG',
      mpn: '',
      price: 0,
      in_stock: true,
      tier: 3,
      specs: { gb: 32, sticks: 2, ram_type: 'DDR5', mhz: 6000 },
      benchmarks: {},
      description: '',
      url: '',
      store: '',
      store_id: '',
      raw_title: '',
      image_url: '',
      verified_at: 0,
      offers: [],
      is_trap: false,
    });
    const virtualComponents = [!selectedParts.mobo ? 'mobo' : '', !selectedParts.ram ? 'ram' : ''].filter(Boolean);
    benchmarksEstimated = virtualComponents.length > 0;
    const dummyReq: UserRequest = {
      budget: Math.max(60000, totalPrice || 160000),
      budget_unlimited: false,
      profile: opts.profile || (gpu && Number(gpu.specs.vram_gb ?? 8) >= 24 ? 'local_ai' : 'gaming'),
      resolution: '1440p',
      city: cityMeta.id,
      store_filter: 'all',
      target_hz: 144,
      game_genre: 'mixed',
      ai_focus: 'llm',
      work_focus: 'video',
      office_focus: 'compact',
      prefer_cuda: true,
      ray_tracing: false,
      min_vram_gb: 0,
      min_ram_gb: 0,
      min_ssd_gb: 0,
      cpu_brand: 'any',
      gpu_brand: 'any',
      ram_type_pref: 'any',
      form_factor_pref: 'any',
      cooler_pref: 'any',
      need_wifi: false,
      quiet_priority: false,
      include_delivery: false,
      include_monitor: Boolean(selectedParts.monitor),
      spec_filters: {},
      pinned_ids: {},
    };
    benchmarks = computeBuildBenchmarks(
      {
        cpu,
        gpu,
        mobo: virtualMobo,
        ram: virtualRam,
      },
      dummyReq,
      { virtualComponents }
    );
  }

  return {
    parts: selectedParts,
    by_slot: audit.bySlot,
    errors: audit.errors,
    warnings: audit.warnings,
    progress: {
      required_filled: requiredFilled,
      required_total: requiredSlots.length,
      required_slots: requiredSlots,
      missing_required: missingRequired,
      total_selected: totalSelected,
      needs_gpu: needsGpu,
      complete: missingRequired.length === 0 && audit.errors.length === 0,
    },
    pricing: {
      total_price: totalPrice,
      delivery_cost: delivery?.total_cost ?? 0,
      grand_total: totalPrice + (delivery?.total_cost ?? 0),
      multi_store_savings: multiStoreSavings,
      stores_used: [...storesMap.values()].sort((a, b) => b.subtotal - a.subtotal),
      stores_count: storesMap.size,
      delivery,
      cart_plans: cartPlans,
    },
    telemetry: {
      peak_power_w: peakPowerW,
      recommended_psu_w: recommendedPsuW,
      psu_wattage: psuW,
      psu_headroom_w: psuW > 0 && peakPowerW > 0 ? psuW - peakPowerW : null,
      noise_dba: powerProfile?.noise_dba ?? null,
      noise_label: powerProfile?.noise_label ?? '',
      balance,
    },
    benchmarks,
    benchmarks_estimated: benchmarksEstimated,
    virtual_components: benchmarksEstimated
      ? [!selectedParts.mobo ? 'mobo' : '', !selectedParts.ram ? 'ram' : ''].filter(Boolean)
      : [],
  };
}
