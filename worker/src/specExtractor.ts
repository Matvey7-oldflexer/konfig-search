import type { AnyCategory, ComponentItem } from './types';

export interface SpecRow {
  label: string;
  value: string;
}

export interface SpecGroup {
  id: string;
  title: string;
  rows: SpecRow[];
}

export interface StructuredSpecSheet {
  highlights: SpecRow[];
  groups: SpecGroup[];
  total_count: number;
  has_sparse_source: boolean;
}

const COLOR_MAP: Array<[RegExp, string]> = [
  [/(?<![а-яёa-z0-9_])темно[- ]?сер[а-яё]*(?![а-яёa-z0-9_])|\bspace\s*gr[ae]y\b|\bdark\s*gr[ae]y\b/i, 'Тёмно-серый'],
  [/(?<![а-яёa-z0-9_])светло[- ]?сер[а-яё]*(?![а-яёa-z0-9_])/i, 'Светло-серый'],
  [/(?<![а-яёa-z0-9_])графит[а-яё]*(?![а-яёa-z0-9_])|\bgraphite\b/i, 'Графитовый'],
  [/(?<![а-яёa-z0-9_])серебр[а-яё]*(?![а-яёa-z0-9_])|\bsilver\b/i, 'Серебристый'],
  [/(?<![а-яёa-z0-9_])черн[а-яё]*(?![а-яёa-z0-9_])|\bblack\b|\bmidnight\b/i, 'Чёрный'],
  [/(?<![а-яёa-z0-9_])бел[а-яё]*(?![а-яёa-z0-9_])|\bwhite\b|\bstarlight\b/i, 'Белый'],
  [/(?<![а-яёa-z0-9_])сер(?:ый|ая|ое|ого)(?![а-яёa-z0-9_])|\bgr[ae]y\b/i, 'Серый'],
  [/(?<![а-яёa-z0-9_])(?:син(?:ий|яя|ее)|голуб[а-яё]*)(?![а-яёa-z0-9_])|\bblue\b/i, 'Синий'],
  [/(?<![а-яёa-z0-9_])красн[а-яё]*(?![а-яёa-z0-9_])|\bred\b/i, 'Красный'],
  [/(?<![а-яёa-z0-9_])зелен[а-яё]*(?![а-яёa-z0-9_])|\bgreen\b/i, 'Зелёный'],
  [/(?<![а-яёa-z0-9_])золот[а-яё]*(?![а-яёa-z0-9_])|\bgold\b/i, 'Золотой'],
  [/(?<![а-яёa-z0-9_])розов[а-яё]*(?![а-яёa-z0-9_])|\bpink\b/i, 'Розовый'],
  [/(?<![а-яёa-z0-9_])фиолет[а-яё]*(?![а-яёa-z0-9_])|\bpurple\b|\bviolet\b/i, 'Фиолетовый'],
  [/(?<![а-яёa-z0-9_])бежев[а-яё]*(?![а-яёa-z0-9_])|\bbeige\b/i, 'Бежевый'],
  [/(?<![а-яёa-z0-9_])оранжев[а-яё]*(?![а-яёa-z0-9_])|\borange\b/i, 'Оранжевый'],
];

const CHIPSET_SOCKET: Record<string, string> = {
  Z890: 'LGA1851', B860: 'LGA1851', H810: 'LGA1851',
  Z790: 'LGA1700', B760: 'LGA1700', H770: 'LGA1700',
  Z690: 'LGA1700', B660: 'LGA1700', H670: 'LGA1700', H610: 'LGA1700',
  Z590: 'LGA1200', B560: 'LGA1200', H570: 'LGA1200', H510: 'LGA1200',
  Z490: 'LGA1200', B460: 'LGA1200', H470: 'LGA1200', H410: 'LGA1200',
  X870E: 'AM5', X870: 'AM5', B850: 'AM5', B840: 'AM5',
  X670E: 'AM5', X670: 'AM5', B650E: 'AM5', B650: 'AM5', A620: 'AM5',
  X570: 'AM4', B550: 'AM4', A520: 'AM4', X470: 'AM4', B450: 'AM4', A320: 'AM4',
};

const BAD_PLACEHOLDERS = new Set(['intel / amd', 'встроенная графика', 'нет данных', 'unknown', 'n/a', '']);

export const CAT_LABELS: Record<string, string> = {
  cpu: 'Процессор',
  gpu: 'Видеокарта',
  mobo: 'Материнская плата',
  ram: 'Оперативная память',
  ssd: 'Накопитель SSD',
  hdd: 'Жёсткий диск HDD',
  psu: 'Блок питания',
  cooler: 'Охлаждение CPU',
  case: 'Корпус',
  monitor: 'Монитор',
  laptop: 'Ноутбук',
};
export const SPEC_CAT_LABELS = CAT_LABELS;

function cleanText(name: string, desc = '', rawTitle = ''): { full: string; low: string } {
  const parts: string[] = [];
  if (name.trim()) parts.push(name.trim());
  if (rawTitle.trim() && rawTitle.trim() !== name.trim()) parts.push(rawTitle.trim());
  if (desc.trim()) parts.push(desc.trim());
  const full = parts.join(' , ');
  return { full, low: full.toLowerCase().replace(/ё/g, 'е') };
}

function extractColor(low: string): string | null {
  for (const [pat, name] of COLOR_MAP) {
    if (pat.test(low)) return name;
  }
  return null;
}

function extractWeight(low: string): { weight_kg?: number; weight_g?: number } {
  const kgM = low.match(/(?:вес[:\s-]*)?(\d{1,2}(?:[.,]\d{1,2})?)\s*кг(?![а-яёa-z0-9_])/i);
  if (kgM) {
    const val = Number(kgM[1].replace(',', '.'));
    if (val >= 0.05 && val <= 80) return { weight_kg: Math.round(val * 100) / 100 };
  }
  const gM = low.match(/(?:вес[:\s-]*)?(\d{2,4})\s*г(?![а-яa-z0-9])/i);
  if (gM) {
    const val = Number(gM[1]);
    if (val >= 15 && val <= 9000) return { weight_g: val };
  }
  return {};
}

function extractDimensions(low: string): string | null {
  const m = low.match(/(\d{2,4})\s*[xх×]\s*(\d{2,4})\s*[xх×]\s*(\d{2,4})\s*мм/i);
  return m ? `${m[1]}×${m[2]}×${m[3]} мм` : null;
}

function extractPackage(low: string): string | null {
  if (/\boem\b/i.test(low)) return 'OEM';
  if (/\bbox\b/i.test(low)) return 'BOX';
  if (/\bretail\b/i.test(low)) return 'Retail';
  return null;
}

function extractResolution(low: string): { resolution?: string; res_tier?: string } {
  const m = low.match(/(\d{3,4})\s*[xх×]\s*(\d{3,4})/);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w >= 640 && w <= 8192 && h >= 480 && h <= 4608) {
      const tier =
        w >= 3800 ? '4K UHD' : w >= 3400 && h <= 1600 ? 'UltraWide QHD' : w >= 2500 ? '2.5K / QHD' : w >= 1900 ? 'Full HD' : 'HD';
      return { resolution: `${w}×${h}`, res_tier: tier };
    }
  }
  if (low.includes('4k') || low.includes('uhd')) return { res_tier: '4K UHD' };
  if (low.includes('qhd') || low.includes('2k')) return { res_tier: '2K QHD' };
  if (low.includes('full hd') || low.includes('fhd')) return { res_tier: 'Full HD' };
  return {};
}

function extractPorts(low: string, includeVideo = true): string[] {
  const checks: Array<[RegExp, string]> = [];
  if (includeVideo) {
    checks.push(
      [/hdmi\s*(?:x|×)?\s*(\d)/i, 'HDMI'],
      [/\bhdmi\b/i, 'HDMI'],
      [/(?:display\s*port|\bdp\b)\s*(?:x|×)?\s*(\d)?/i, 'DisplayPort'],
      [/\bdvi(?:-d|-i)?\b/i, 'DVI'],
      [/\bvga\b|\bd-sub\b/i, 'VGA (D-Sub)']
    );
  }
  checks.push(
    [/thunderbolt\s*[345]?/i, 'Thunderbolt'],
    [/usb\s*type-c|usb-c|type-c/i, 'USB Type-C'],
    [/(\d)\s*[xх×]\s*usb\s*3(?:\.\d)?|usb\s*3(?:\.\d)?\s*[xх×]\s*(\d)/i, 'USB 3.x'],
    [/\busb\s*3(?:\.\d)?\b/i, 'USB 3.x'],
    [/(\d)\s*[xх×]\s*usb\s*2\.0|usb\s*2\.0\s*[xх×]\s*(\d)/i, 'USB 2.0'],
    [/\busb\s*2\.0\b/i, 'USB 2.0'],
    [/usb\s*[xх×]\s*(\d)/i, 'USB'],
    [/\brj-?45\b|\bethernet\b|\blan\b/i, 'Ethernet (RJ-45)'],
    [/(?<![а-яёa-z0-9_])3\.5\s*мм(?![а-яёa-z0-9_])|\baudio\b|\bjack\b/i, 'Audio 3.5 мм'],
    [/(?<![а-яёa-z0-9_])компонентн[а-яё]*(?![а-яёa-z0-9_])|\bav\b/i, 'AV']
  );
  const found: string[] = [];
  const seen = new Set<string>();
  for (const [pat, label] of checks) {
    if (seen.has(label)) continue;
    const m = low.match(pat);
    if (m) {
      const cnt = m.slice(1).find((g) => g && /^\d+$/.test(g));
      found.push(cnt && Number(cnt) > 1 ? `${label} ×${cnt}` : label);
      seen.add(label);
    }
  }
  return found;
}

function extractOs(low: string): string | null {
  const rules: Array<[RegExp, string | null]> = [
    [/windows\s*11\s*pro(?:fessional)?/i, 'Windows 11 Pro'],
    [/windows\s*11\s*home/i, 'Windows 11 Home'],
    [/windows\s*11/i, 'Windows 11'],
    [/windows\s*10\s*pro(?:fessional)?/i, 'Windows 10 Pro'],
    [/windows\s*10\s*home/i, 'Windows 10 Home'],
    [/windows\s*10/i, 'Windows 10'],
    [/android\s*(\d{1,2})\s*go/i, null],
    [/android\s*(\d{1,2})/i, null],
    [/google\s*tv/i, 'Google TV'],
    [/yaos|яндекс\s*тв/i, 'YaOS'],
    [/webos/i, 'webOS'],
    [/tizen/i, 'Tizen'],
    [/ipados(?:\s*\d{1,2})?/i, 'iPadOS'],
    [/macos/i, 'macOS'],
    [/\bios\b/i, 'iOS'],
    [/linux|ubuntu|astra\s*linux/i, 'Linux'],
    [/(?<![а-яёa-z0-9_])без\s*ос(?![а-яёa-z0-9_])|\bfreedos\b|\bdos\b|\bno\s*os\b/i, 'Без ОС / DOS'],
  ];
  for (const [pat, label] of rules) {
    const m = low.match(pat);
    if (m) {
      if (!label) {
        return /go/i.test(m[0]) ? `Android ${m[1]} Go` : `Android ${m[1]}`;
      }
      return label;
    }
  }
  return null;
}

function extractLaptopSpecs(full: string, low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const diagM = full.match(/(\d{2}(?:[.,]\d)?)\s*(?:"|'|дюйм)/i);
  if (diagM) {
    const d = Number(diagM[1].replace(',', '.'));
    if (d >= 10.5 && d <= 19.0) s.diagonal_in = Math.round(d * 10) / 10;
  }
  Object.assign(s, extractResolution(low));
  if (/\boled\b|\bamoled\b/i.test(low)) s.panel_type = 'OLED';
  else if (/mini[- ]?led/i.test(low)) s.panel_type = 'Mini-LED';
  else if (/\bips\b|\bwva\b/i.test(low)) s.panel_type = 'IPS';
  else if (/\bva\b/i.test(low)) s.panel_type = 'VA';
  else if (/\btn\b/i.test(low)) s.panel_type = 'TN';

  const hzM = low.match(/(60|90|120|144|165|240|300|360)\s*(?:гц|hz)/);
  if (hzM) s.refresh_hz = Number(hzM[1]);

  const cpuPats = [
    /(?:apple\s+)?m[1-5]\s*(?:pro|max|ultra)?\b/i,
    /(?:intel\s+)?core\s+ultra\s+[579][-\s]*\d{3}[a-z]{0,2}\b/i,
    /(?:intel\s+)?core\s+i[3579][-\s]*\d{4,5}[a-z]{0,2}\b/i,
    /(?:intel\s+)?core\s+[357][-\s]*\d{3}[a-z]{0,2}\b/i,
    /(?:intel\s+)?(?:celeron|pentium)\s+[a-z]?\d{3,4}[a-z]?\b/i,
    /(?:intel\s+)?processor\s+n\d{2,4}\b/i,
    /\bintel\s+n\d{2,4}\b/i,
    /(?:amd\s+)?ryzen\s+ai\s+[579]\s*(?:hx\s*)?\d{3}[a-z]{0,2}\b/i,
    /(?:amd\s+)?ryzen\s+[3579][-\s]*\d{4}[a-z]{0,2}\b/i,
    /(?:amd\s+)?athlon\s+(?:gold|silver)?\s*\d{4}[a-z]{0,2}\b/i,
    /snapdragon\s+x\s*(?:elite|plus)?\b/i,
  ];
  for (const pat of cpuPats) {
    const m = full.match(pat);
    if (m) {
      s.cpu_model = m[0].replace(/\s+/g, ' ').trim();
      break;
    }
  }

  const clkM = low.match(/(\d(?:\.\d{1,2})?)\s*(?:ghz|ггц)\s*[-–]\s*(\d(?:\.\d{1,2})?)\s*(?:ghz|ггц)/);
  if (clkM) s.cpu_clock = `${clkM[1]}–${clkM[2]} ГГц`;
  else {
    const clk1 = low.match(/(\d(?:\.\d{1,2})?)\s*(?:ghz|ггц)/);
    if (clk1) s.cpu_clock = `${clk1[1]} ГГц`;
  }

  const slashM = low.match(/(?:^|[\s,(])(\d{1,2})\s*\/\s*(\d{3,4})\s*(?:гб|gb)(?![а-яёa-z0-9_])/);
  if (slashM) {
    s.ram_gb = Number(slashM[1]);
    s.ssd_gb = Number(slashM[2]);
  }
  const mbM = low.match(/(\d{4,5})\s*(?:mb|мб)(?![а-яёa-z0-9_])/);
  if (mbM) {
    const gb = Math.round(Number(mbM[1]) / 1024);
    if ([4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128].includes(gb)) s.ram_gb = gb;
  }
  if (!s.ram_gb) {
    const rm = low.match(/(\d{1,3})\s*(?:гб|gb)\s*(?:lp)?ddr|(?<![а-яёa-z0-9_])(?:озу|ram)[:\s]*(\d{1,3})\s*(?:гб|gb)(?![а-яёa-z0-9_])/);
    if (rm) {
      const v = Number(rm[1] || rm[2]);
      if (v >= 4 && v <= 128) s.ram_gb = v;
    } else {
      const r2 = low.match(/(?:^|[,\s/])(4|8|12|16|24|32|48|64)\s*(?:гб|gb)\s*(?:$|[,/\s])/);
      if (r2) {
        const after = low.slice((r2.index || 0) + r2[0].length, (r2.index || 0) + r2[0].length + 12);
        if (!after.includes('ssd') && !after.includes('vram')) s.ram_gb = Number(r2[1]);
      }
    }
  }
  const rtM = low.match(/\b(lpddr5x|lpddr5|lpddr4x|lpddr4|ddr5|ddr4)\b/);
  if (rtM) s.ram_type = rtM[1].toUpperCase();

  if (!s.ssd_gb) {
    const tbM = low.match(/(\d(?:\.\d)?)\s*(?:тб|tb)\s*(?:ssd|nvme|pcie)?|(?:ssd|накопитель)[:\s]*(\d(?:\.\d)?)\s*(?:тб|tb)/);
    const gbM = low.match(/(\d{2,4})\s*(?:гб|gb)\s*(?:ssd|nvme|emmc|ufs)|(?:ssd|накопитель)[:\s]*(\d{2,4})\s*(?:гб|gb)/);
    if (tbM) s.ssd_gb = Math.round(Number(tbM[1] || tbM[2]) * 1000);
    else if (gbM) s.ssd_gb = Number(gbM[1] || gbM[2]);
  }

  const dgpuPats: Array<[RegExp, string | null, number]> = [
    [/(?:geforce\s+)?rtx\s*5090/i, 'NVIDIA GeForce RTX 5090 Laptop', 16],
    [/(?:geforce\s+)?rtx\s*5080/i, 'NVIDIA GeForce RTX 5080 Laptop', 16],
    [/(?:geforce\s+)?rtx\s*5070\s*ti/i, 'NVIDIA GeForce RTX 5070 Ti Laptop', 12],
    [/(?:geforce\s+)?rtx\s*5070/i, 'NVIDIA GeForce RTX 5070 Laptop', 8],
    [/(?:geforce\s+)?rtx\s*5060/i, 'NVIDIA GeForce RTX 5060 Laptop', 8],
    [/(?:geforce\s+)?rtx\s*5050/i, 'NVIDIA GeForce RTX 5050 Laptop', 8],
    [/(?:geforce\s+)?rtx\s*4090/i, 'NVIDIA GeForce RTX 4090 Laptop', 16],
    [/(?:geforce\s+)?rtx\s*4080/i, 'NVIDIA GeForce RTX 4080 Laptop', 12],
    [/(?:geforce\s+)?rtx\s*4070/i, 'NVIDIA GeForce RTX 4070 Laptop', 8],
    [/(?:geforce\s+)?rtx\s*4060/i, 'NVIDIA GeForce RTX 4060 Laptop', 8],
    [/(?:geforce\s+)?rtx\s*4050/i, 'NVIDIA GeForce RTX 4050 Laptop', 6],
    [/(?:geforce\s+)?rtx\s*3050/i, 'NVIDIA GeForce RTX 3050 Laptop', 4],
    [/(?:geforce\s+)?rtx\s*2050/i, 'NVIDIA GeForce RTX 2050 Laptop', 4],
    [/(?:geforce\s+)?gtx\s*1650/i, 'NVIDIA GeForce GTX 1650', 4],
    [/radeon\s+rx\s*\d{4}[a-z]*/i, null, 8],
  ];
  let dgpuFound = false;
  for (const [pat, label, defVram] of dgpuPats) {
    const m = full.match(pat);
    if (m) {
      s.gpu_model = label || m[0].replace(/\s+/g, ' ').trim();
      s.has_dgpu = true;
      const vm = low.match(/(\d{1,2})\s*(?:гб|gb)\s*(?:gddr|vram)/);
      s.vram_gb = vm ? Number(vm[1]) : defVram;
      dgpuFound = true;
      break;
    }
  }
  if (!dgpuFound) {
    const igpuPats: Array<[RegExp, string | null]> = [
      [/intel\s+arc\s+graphics|intel\s+arc/i, 'Intel Arc Graphics (встроенная)'],
      [/intel\s+iris\s*xe/i, 'Intel Iris Xe Graphics (встроенная)'],
      [/intel\s+uhd\s*graphics|uhd\s*graphics/i, 'Intel UHD Graphics (встроенная)'],
      [/intel\s+graphics/i, 'Intel Graphics (встроенная)'],
      [/amd\s+radeon\s+\d{3}m/i, null],
      [/amd\s+radeon\s+graphics|radeon\s+graphics/i, 'AMD Radeon Graphics (встроенная)'],
    ];
    for (const [pat, label] of igpuPats) {
      const m = full.match(pat);
      if (m) {
        s.gpu_model = label || `${m[0].replace(/\s+/g, ' ').trim()} (встроенная)`;
        s.has_dgpu = false;
        break;
      }
    }
  }

  const osName = extractOs(low);
  if (osName) s.os = osName;
  const whM = low.match(/(\d{2,3}(?:[.,]\d)?)\s*(?:вт[\u00b7*]ч|wh)/);
  if (whM) s.battery_wh = Number(whM[1].replace(',', '.'));
  const ports = extractPorts(low, true);
  if (ports.length) s.ports = ports.join(', ');
  Object.assign(s, extractWeight(low));
  const col = extractColor(low);
  if (col) s.color = col;
  return s;
}

function extractGpuSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  if (/(rtx|gtx|geforce|nvidia|quadro|gt\s)/i.test(low)) {
    s.vendor = 'NVIDIA';
    s.has_cuda = true;
  } else if (/(radeon|rx\s|amd)/i.test(low)) {
    s.vendor = 'AMD';
    s.has_cuda = false;
  } else if (low.includes('arc') || low.includes('intel')) {
    s.vendor = 'Intel';
    s.has_cuda = false;
  }

  const mbM = low.match(/(?:объем\s*памяти|память)[:\s-]*(\d{4,5})\s*(?:мб|mb)/);
  if (mbM) {
    s.vram_gb = Math.max(1, Math.round(Number(mbM[1]) / 1024));
  } else {
    const vm = low.match(/(\d{1,3})\s*(?:gb|гб)(?![а-яёa-z0-9_])/);
    if (vm && [1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64, 72, 80, 96, 128].includes(Number(vm[1]))) {
      s.vram_gb = Number(vm[1]);
    }
  }

  const vtM = low.match(/\b(gddr7|gddr6x|gddr6|gddr5x|gddr5|gddr3|ddr4|ddr3)\b/);
  if (vtM) s.vram_type = vtM[1].toUpperCase();
  const busM = low.match(/(\d{2,3})\s*(?:бит|bit)/);
  if (busM && [64, 96, 128, 160, 192, 256, 320, 384, 512].includes(Number(busM[1]))) s.bus_width_bit = Number(busM[1]);
  const coreM = low.match(/(?:ядро|gpu|частота\s*процессора)[^\d]{1,12}(\d{3,4})\s*(?:мгц|mhz)/);
  if (coreM) s.core_clock_mhz = Number(coreM[1]);
  const memClk = low.match(/(?:gddr\d+x?|ddr\d|памяти)[^\d]{1,12}(\d{4,5})\s*(?:мгц|mhz)/);
  if (memClk) s.mem_clock_mhz = Number(memClk[1]);
  const pcieM = low.match(/pci[- ]?e(?:xpress)?\s*(\d)(?:\.0)?/);
  if (pcieM) s.pcie_gen = Number(pcieM[1]);
  const lenM = low.match(/длина[:\s-]*(\d{3})\s*мм/);
  if (lenM) s.length_mm = Number(lenM[1]);
  const tdpM = low.match(/(?:tdp|энергопотребл[а-яё]*)[^\d]{0,10}(\d{2,3})\s*вт(?![а-яёa-z0-9_])/);
  if (tdpM) s.tdp = Number(tdpM[1]);
  const psuM = low.match(/(?:рек[а-яё]*\s*бп|блок\s*питания)[^\d]{0,15}(\d{3,4})\s*вт(?![а-яёa-z0-9_])/);
  if (psuM) s.recommended_psu_w = Number(psuM[1]);
  const ports = extractPorts(low, true);
  if (ports.length) s.outputs = ports.join(', ');

  const feats: string[] = [];
  const dxM = low.match(/directx\s*(\d{1,2}(?:\.\d)?)/);
  if (dxM) feats.push(`DirectX ${dxM[1]}`);
  const glM = low.match(/opengl\s*(\d(?:\.\d)?)/);
  if (glM) feats.push(`OpenGL ${glM[1]}`);
  if (/\bhdcp\b/.test(low)) feats.push('HDCP');
  if (feats.length) s.features = feats.join(', ');

  const pkg = extractPackage(low);
  if (pkg) s.package_type = pkg;
  return s;
}

function extractCpuSpecs(full: string, low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const skM = low.match(/(?:socket\s*|lga\s*)(\d{3,4})\b|\b(am5|am4|am3\+?|fm2\+?|str5|strx4|tr4)\b/);
  if (skM) {
    if (skM[2]) s.socket = skM[2].toUpperCase();
    else {
      const n = skM[1];
      s.socket = ['1150', '1151', '1155', '1200', '1700', '1851', '2011', '2066'].includes(n) ? `LGA${n}` : `Socket ${n}`;
    }
  }
  const cm = low.match(/(\d{1,2})\s*[-]?\s*(?:ядерн|ядер|ядра|cores?)/);
  if (cm) s.cores = Number(cm[1]);
  const tm = low.match(/(\d{1,3})\s*(?:поток|threads?)/);
  if (tm) s.threads = Number(tm[1]);

  const baseMhz = low.match(/(?:^|[,\s])(\d{4})\s*(?:мгц|mhz)/);
  const turboMhz = low.match(/turbo[:\s-]*(\d{4})\s*(?:мгц|mhz)/);
  if (baseMhz) s.base_clock_ghz = Math.round((Number(baseMhz[1]) / 1000) * 100) / 100;
  else {
    const bGhz = low.match(/(\d(?:\.\d{1,2})?)\s*(?:ггц|ghz)/);
    if (bGhz) s.base_clock_ghz = Number(bGhz[1]);
  }
  if (turboMhz) s.boost_clock_ghz = Math.round((Number(turboMhz[1]) / 1000) * 100) / 100;

  const l2M = low.match(/l2[^\d]{1,8}(\d{3,6})\s*(кб|kb|мб|mb)/);
  if (l2M) {
    const val = Number(l2M[1]);
    const u = l2M[2];
    if ((u === 'кб' || u === 'kb') && val >= 1024) s.l2_cache = `${Math.round((val / 1024) * 10) / 10} МБ`;
    else s.l2_cache = `${val} ${u.toUpperCase()}`;
  }
  const l3M = low.match(/l3[^\d]{1,8}(\d{2,6})\s*(кб|kb|мб|mb)/);
  if (l3M) {
    const val = Number(l3M[1]);
    const u = l3M[2];
    if ((u === 'кб' || u === 'kb') && val >= 1024) s.l3_cache = `${Math.round((val / 1024) * 10) / 10} МБ`;
    else s.l3_cache = `${val} МБ`;
  }
  const nmM = low.match(/\b(\d{1,2})\s*нм(?![а-яёa-z0-9_])/);
  if (nmM) s.process_nm = Number(nmM[1]);
  const tdpM = low.match(/(?:tdp[:\s-]*)?(\d{2,3})\s*вт(?![а-яёa-z0-9_])/);
  if (tdpM && Number(tdpM[1]) >= 10 && Number(tdpM[1]) <= 350) s.tdp = Number(tdpM[1]);

  const archM = full.match(/\b(zen\s*[2-5]|arrow\s*lake|raptor\s*lake|alder\s*lake|rocket\s*lake|comet\s*lake|skylake(?:-sp)?|cascade\s*lake|ice\s*lake|sapphire\s*rapids|emerald\s*rapids|vermeer|raphael|granite\s*ridge|phoenix|cezanne|matisse)\b/i);
  if (archM) s.architecture = archM[0].trim();

  const pkg = extractPackage(low);
  if (pkg) s.package_type = pkg;
  return s;
}

function extractMoboSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const chM = low.match(/\b([abxhz]\d{3}e?)(?:m|i)?(?:[-/\s]|$)/);
  if (chM) {
    const chip = chM[1].toUpperCase();
    if (CHIPSET_SOCKET[chip]) {
      s.chipset = chip;
      s.socket = CHIPSET_SOCKET[chip];
    }
    if (new RegExp(`\\b${chip.toLowerCase()}m(?:\\b|-)`, 'i').test(low)) s.form_factor = 'mATX';
  }
  for (const sk of ['LGA1851', 'LGA1700', 'LGA1200', 'LGA1151', 'AM5', 'AM4']) {
    if (low.includes(sk.toLowerCase()) || low.includes(sk.toLowerCase().replace('lga', 'socket '))) {
      s.socket = sk;
      break;
    }
  }
  if (/mini-?itx|\bitx\b/.test(low)) s.form_factor = 'Mini-ITX';
  else if (/micro-?atx|\bmatx\b|\bm-atx\b/.test(low)) s.form_factor = 'mATX';
  else if (/e-?atx/.test(low)) s.form_factor = 'E-ATX';
  else if (/\batx\b/.test(low) && !s.form_factor) s.form_factor = 'ATX';

  if (/ddr5|\bd5[a-z]?\b/.test(low)) s.ram_type = 'DDR5';
  else if (/ddr4|\bd4[a-z]?\b/.test(low)) s.ram_type = 'DDR4';
  else if (low.includes('ddr3')) s.ram_type = 'DDR3';

  const rsM = low.match(/(\d)\s*(?:x|×)?\s*(?:слот[а-яё]*\s*)?(?:ddr|dimm)/);
  if (rsM && [2, 4, 8].includes(Number(rsM[1]))) s.ram_slots = Number(rsM[1]);
  const m2M = low.match(/(\d)\s*[xх×]?\s*m\.2/);
  if (m2M && Number(m2M[1]) >= 1 && Number(m2M[1]) <= 6) s.m2_slots = Number(m2M[1]);
  const sataM = low.match(/(\d{1,2})\s*[xх×]?\s*sata/);
  if (sataM) s.sata_ports = Number(sataM[1]);
  if (low.includes('wi-fi') || low.includes('wifi')) s.has_wifi = true;
  if (low.includes('2.5') && /(lan|gbit|гбит|ethernet)/.test(low)) s.lan_speed = '2.5 Гбит/с';
  else if (low.includes('1000') && /(мбит|lan)/.test(low)) s.lan_speed = '1 Гбит/с';
  const pcieM = low.match(/pci[- ]?e\s*(\d)\.0/);
  if (pcieM) s.pcie_gen = Number(pcieM[1]);
  return s;
}

function extractRamSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  if (low.includes('ddr5') || low.includes('ddr-v')) s.ram_type = 'DDR5';
  else if (low.includes('ddr4') || low.includes('ddr-iv')) s.ram_type = 'DDR4';
  else if (low.includes('ddr3') || low.includes('ddr-iii') || low.includes('pc3-')) s.ram_type = 'DDR3';

  if (low.includes('so-dimm') || low.includes('sodimm') || low.includes('ноутбук')) s.form_factor = 'SO-DIMM';
  else if (low.includes('dimm')) s.form_factor = 'DIMM';

  const kitM = low.match(/(\d)\s*[xх×]\s*(\d{1,3})\s*(?:гб|gb)/);
  if (kitM) {
    s.sticks = Number(kitM[1]);
    s.gb = Number(kitM[1]) * Number(kitM[2]);
  } else {
    const gm = low.match(/(\d{1,3})\s*(?:гб|gb)(?![а-яёa-z0-9_])/);
    if (gm && [2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128].includes(Number(gm[1]))) {
      s.gb = Number(gm[1]);
      s.sticks = 1;
    }
  }
  const mhzM = low.match(/(\d{4})\s*(?:мгц|mhz)/);
  if (mhzM && Number(mhzM[1]) >= 800 && Number(mhzM[1]) <= 10000) s.mhz = Number(mhzM[1]);
  const bwM = low.match(/(\d{4,5})\s*(?:мб\/с|mb\/s)/);
  if (bwM) {
    const bw = Number(bwM[1]);
    s.bandwidth_mbs = bw;
    if (!s.mhz && bw >= 6400) s.mhz = Math.round(bw / 8);
  }
  const timM = low.match(/(cl\s*\d{1,2}(?:-\d{1,2}){2,3})/);
  if (timM) s.timings = timM[1].toUpperCase().replace(/\s+/g, '');
  const clM = low.match(/cl\s*[-]?\s*(\d{1,2})\b/);
  if (clM) s.cl = Number(clM[1]);
  const vM = low.match(/(\d(?:\.\d{1,2})?)\s*в(?![а-яёa-z0-9_])/);
  if (vM && Number(vM[1]) >= 1.0 && Number(vM[1]) <= 1.65) s.voltage_v = Number(vM[1]);
  if (low.includes('rgb') || low.includes('подсветк')) s.backlight = true;
  return s;
}

function extractSsdSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const tbM = low.match(/(\d(?:\.\d)?)\s*(?:тб|tb)(?![а-яёa-z0-9_])/);
  const gbM = low.match(/\b(\d{2,4})\s*(?:гб|gb)(?![а-яёa-z0-9_])/);
  if (tbM) s.gb = Math.round(Number(tbM[1]) * 1000);
  else if (gbM) s.gb = Number(gbM[1]);

  if (/m\.2|2280|2242|2230/.test(low)) {
    const ffM = low.match(/22(?:30|42|60|80|110)/);
    s.form_factor = ffM ? `M.2 ${ffM[0]}` : 'M.2';
  } else if (/2[.,]5["'′]?/.test(low)) {
    s.form_factor = '2.5"';
  } else if (low.includes('внешн') || low.includes('portable')) {
    s.form_factor = 'Внешний';
  }

  if (low.includes('sata')) {
    s.interface = /(sata-iii|sata iii|sata 3|sata3)/.test(low) ? 'SATA-III' : 'SATA';
  } else if (/(pcie 5|pci-e 5|gen5|5\.0)/.test(low)) {
    s.interface = 'NVMe PCIe 5.0';
    s.pcie_gen = 5;
  } else if (/(pcie 4|pci-e 4|gen4|4\.0)/.test(low)) {
    s.interface = 'NVMe PCIe 4.0';
    s.pcie_gen = 4;
  } else if (/(nvme|pcie|pci-e)/.test(low)) {
    s.interface = 'NVMe PCIe 3.0';
    s.pcie_gen = 3;
  }

  const rM = low.match(/чтени[а-яё]*[:\s-]*(\d{3,5})\s*(?:мб\/с|мб\/сек|mb\/s)/);
  if (rM) s.read_mbs = Number(rM[1]);
  const wM = low.match(/запис[а-яё]*[:\s-]*(\d{3,5})\s*(?:мб\/с|мб\/сек|mb\/s)/);
  if (wM) s.write_mbs = Number(wM[1]);
  const tbwM = low.match(/(\d{2,4})\s*tbw|tbw[:\s-]*(\d{2,4})/);
  if (tbwM) s.tbw = Number(tbwM[1] || tbwM[2]);
  const nandM = low.match(/\b(3d\s*tlc|3d\s*qlc|3d\s*nand|tlc|qlc|mlc|slc)\b/);
  if (nandM) s.nand_type = nandM[1].toUpperCase();
  if (low.includes('dram') && !low.includes('без dram')) s.has_dram = true;
  return s;
}

function extractHddSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const tbM = low.match(/(\d{1,2})\s*(?:тб|tb)(?![а-яёa-z0-9_])/);
  const gbM = low.match(/(\d{3,5})\s*(?:гб|gb)(?![а-яёa-z0-9_])/);
  if (tbM) s.gb = Number(tbM[1]) * 1000;
  else if (gbM) s.gb = Number(gbM[1]);
  if (low.includes('3.5')) s.form_factor = '3.5"';
  else if (low.includes('2.5')) s.form_factor = '2.5"';
  if (low.includes('sata')) s.interface = /(sata-iii|sata iii|sata3)/.test(low) ? 'SATA-III' : 'SATA';
  else if (/\bsas\b/.test(low)) s.interface = 'SAS';
  const rpmM = low.match(/(5400|5640|5900|7200|10000)\s*(?:об\/мин|rpm)/);
  if (rpmM) s.rpm = Number(rpmM[1]);
  const cacheM = low.match(/(?:кэш|буфер)[^\d]{1,6}(\d{1,4})\s*(?:мб|mb)/);
  if (cacheM) s.cache_mb = Number(cacheM[1]);
  const pkg = extractPackage(low);
  if (pkg) s.package_type = pkg;
  return s;
}

function extractPsuSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const wM = low.match(/(?:мощность\s*)?(\d{3,4})\s*(?:w|вт)(?![а-яёa-z0-9_])/);
  if (wM && Number(wM[1]) >= 200 && Number(wM[1]) <= 2500) s.wattage = Number(wM[1]);
  if (low.includes('titanium')) s.efficiency = '80+ Titanium';
  else if (low.includes('platinum')) s.efficiency = '80+ Platinum';
  else if (low.includes('gold')) s.efficiency = '80+ Gold';
  else if (low.includes('silver')) s.efficiency = '80+ Silver';
  else if (low.includes('bronze')) s.efficiency = '80+ Bronze';
  else if (/80\+|80\s*plus/.test(low)) s.efficiency = '80+ Standard';
  const atxM = low.match(/(atx\s*12v\s*[\d.]+|atx\s*3\.[01]|sfx-?l?)/);
  if (atxM) s.atx_standard = atxM[1].toUpperCase().replace(/\s+/g, ' ');
  const fanM = low.match(/вентилятор[^\d]{0,8}(\d{2,3})\s*мм/);
  if (fanM) s.fan_mm = Number(fanM[1]);
  if (/(12vhpwr|12v-2x6|pcie 5|atx 3)/.test(low)) s.has_12vhpwr = true;
  if (low.includes('модул') || low.includes('modular')) s.modular = true;
  if (low.includes('apfc') || low.includes('активный pfc')) s.pfc = 'Активный PFC';
  const pkg = extractPackage(low);
  if (pkg) s.package_type = pkg;
  return s;
}

function extractCoolerSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const radM = low.match(/(?:сжо|водян|жидкост|aio|радиатор)[^\d]{0,16}(120|240|280|360|420)/);
  if (radM) s.radiator_mm = Number(radM[1]);
  else if (/(сжо|водян|aio|liquid)/.test(low)) {
    for (const r of [420, 360, 280, 240, 120]) {
      if (low.includes(String(r))) { s.radiator_mm = r; break; }
    }
  }
  const tdpM = low.match(/(?:tdp|рассеив[а-яё]*)[^\d]{0,10}(\d{2,3})\s*(?:вт|w)(?![а-яёa-z0-9_])/);
  if (tdpM) s.tdp_rating = Number(tdpM[1]);
  const hM = low.match(/высота[:\s-]*(\d{2,3})\s*мм/);
  if (hM) s.height_mm = Number(hM[1]);
  const rpmM = low.match(/(\d{3,4}\s*[-–]\s*\d{3,4})\s*об\/мин/);
  if (rpmM) s.fan_rpm = `${rpmM[1].replace(/\s+/g, '')} об/мин`;
  const fanM = low.match(/(\d\s*[xх×]\s*\d{2,3})\s*мм|вентилятор[^\d]{0,8}(\d{2,3})\s*мм/);
  if (fanM) s.fan_size_mm = `${(fanM[1] || fanM[2]).replace(/\s+/g, '')} мм`;
  const dbaM = low.match(/(\d{2}(?:[.,]\d)?)\s*(?:дб|db)/);
  if (dbaM) s.noise_dba = Number(dbaM[1].replace(',', '.'));

  const socks: string[] = [];
  for (const [pat, lbl] of [
    [/am5/, 'AM5'], [/am4/, 'AM4'], [/1851/, 'LGA1851'], [/1700/, 'LGA1700'], [/1200/, 'LGA1200'], [/115[x0156]/, 'LGA115x'],
  ] as Array<[RegExp, string]>) {
    if (pat.test(low)) socks.push(lbl);
  }
  if (socks.length) s.supported_sockets = socks;
  if (low.includes('жк дисплей') || low.includes('lcd') || low.includes('digital')) s.has_lcd = true;
  if (low.includes('argb') || low.includes('разноцветная подсветка')) s.backlight = 'ARGB';
  else if (low.includes('rgb') || low.includes('подсветк')) s.backlight = 'RGB';
  return s;
}

function extractCaseSpecs(low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const ctM = low.match(/\b(full[- ]?tower|mid[- ]?tower|midi[- ]?tower|mini[- ]?tower|micro[- ]?tower|slim|desktop)\b/);
  if (ctM) s.case_type = ctM[1].replace(/\b\w/g, (c) => c.toUpperCase());
  const ffs: string[] = [];
  for (const [pat, lbl] of [[/e-?atx/, 'E-ATX'], [/\batx\b/, 'ATX'], [/m-?atx|micro-?atx/, 'mATX'], [/mini-?itx|\bitx\b/, 'Mini-ITX']] as Array<[RegExp, string]>) {
    if (pat.test(low)) ffs.push(lbl);
  }
  if (ffs.length) s.supported_form_factors = ffs;
  const gpuM = low.match(/(?:видеокарт[а-яё]*|gpu)[^\d]{0,20}(\d{3})\s*мм/);
  if (gpuM) s.max_gpu_length_mm = Number(gpuM[1]);
  const coolM = low.match(/(?:кулер[а-яё]*|охлажд[а-яё]*)[^\d]{0,20}(\d{3})\s*мм/);
  if (coolM) s.max_cooler_height_mm = Number(coolM[1]);
  if (low.includes('вентиляторы в комплекте: нет') || low.includes('без вентилятор')) s.fans_included = 0;
  else {
    const fm = low.match(/(\d)\s*[xх×]\s*(?:120|140)\s*мм|(\d)\s*вентилятор/);
    if (fm) s.fans_included = Number(fm[1] || fm[2]);
  }
  if (low.includes('блок питания: нет') || low.includes('без бп')) s.psu_included = 'Без БП';
  else {
    const bpM = low.match(/бп\s*(\d{3,4})\s*вт/);
    if (bpM) s.psu_included = `Встроенный ${bpM[1]} Вт`;
  }
  const dims = extractDimensions(low);
  if (dims) s.dimensions_mm = dims;
  const ports = extractPorts(low, false);
  if (ports.length) s.front_ports = ports.join(', ');
  if (low.includes('стекло') || low.includes('tempered glass')) s.side_panel = 'Закалённое стекло';
  Object.assign(s, extractWeight(low));
  const col = extractColor(low);
  if (col) s.color = col;
  return s;
}

function extractMonitorSpecs(full: string, low: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  const diags = [...full.matchAll(/(\d{2}(?:[.,]\d)?)\s*(?:"|'|дюйм)/gi)]
    .map((m) => Number(m[1].replace(',', '.')))
    .filter((d) => d >= 13 && d <= 57);
  if (diags.length) {
    const dec = diags.find((d) => d % 1 !== 0);
    s.diagonal_in = Math.round((dec ?? diags[0]) * 10) / 10;
  }
  Object.assign(s, extractResolution(low));
  if (/\boled\b|\bqd-oled\b|\bwoled\b/.test(low)) s.panel_type = 'OLED';
  else if (/\bips\b|\bpls\b|\bahva\b/.test(low)) s.panel_type = 'IPS';
  else if (/\bva\b|\bmva\b|\bpva\b/.test(low)) s.panel_type = 'VA';
  else if (/\btn\b/.test(low)) s.panel_type = 'TN';
  const hzM = low.match(/(\d{2,3})\s*(?:гц|hz)/);
  if (hzM && Number(hzM[1]) >= 50 && Number(hzM[1]) <= 540) s.refresh_hz = Number(hzM[1]);
  const msM = low.match(/(\d+(?:[.,]\d+)?)\s*(?:мс|ms)/);
  if (msM) s.response_ms = Number(msM[1].replace(',', '.'));
  const nitM = low.match(/(\d{3,4})\s*кд/);
  if (nitM) s.brightness_nits = Number(nitM[1]);
  const cM = low.match(/(\d{3,6}\s*:\s*1)/);
  if (cM) s.contrast = cM[1].replace(/\s+/g, '');
  const angM = full.match(/(\d{3}°\s*\/\s*\d{3}°)/);
  if (angM) s.viewing_angles = angM[1].replace(/\s+/g, '');
  if (low.includes('displayport') || /\bdp\b/.test(low)) s.has_dp = true;
  if (low.includes('hdmi')) s.has_hdmi = true;
  if (low.includes('type-c') || low.includes('usb-c')) s.has_usbc = true;
  if (low.includes('freesync') || low.includes('g-sync') || low.includes('adaptive')) s.has_sync = true;
  if (low.includes('изогнут') || low.includes('curved')) s.curved = true;
  const ports = extractPorts(low, true);
  if (ports.length) s.ports = ports.join(', ');
  const col = extractColor(low);
  if (col) s.color = col;
  return s;
}

export function extractRichSpecs(
  category: AnyCategory | string,
  name: string,
  desc = '',
  rawTitle = '',
  existingSpecs: Record<string, unknown> | null = null,
  isCanonical = false
): Record<string, unknown> {
  const { full, low } = cleanText(name, desc, rawTitle);
  const cat = String(category || '').toLowerCase();

  let parsed: Record<string, unknown> = {};
  if (cat === 'laptop') parsed = extractLaptopSpecs(full, low);
  else if (cat === 'gpu') parsed = extractGpuSpecs(low);
  else if (cat === 'cpu') parsed = extractCpuSpecs(full, low);
  else if (cat === 'mobo') parsed = extractMoboSpecs(low);
  else if (cat === 'ram') parsed = extractRamSpecs(low);
  else if (cat === 'ssd') parsed = extractSsdSpecs(low);
  else if (cat === 'hdd') parsed = extractHddSpecs(low);
  else if (cat === 'psu') parsed = extractPsuSpecs(low);
  else if (cat === 'cooler') parsed = extractCoolerSpecs(low);
  else if (cat === 'case') parsed = extractCaseSpecs(low);
  else if (cat === 'monitor') parsed = extractMonitorSpecs(full, low);

  let out: Record<string, unknown>;
  if (isCanonical && existingSpecs) {
    out = { ...parsed };
    for (const [k, v] of Object.entries(existingSpecs)) {
      if (v !== undefined && v !== null && v !== '') out[k] = v;
    }
  } else {
    out = { ...parsed };
  }

  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(out)) {
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'string' && BAD_PLACEHOLDERS.has(v.trim().toLowerCase())) continue;
    if (k === 'vram_gb' && (v === 0 || (cat === 'laptop' && !out.has_dgpu))) continue;
    if (k === 'igpu_score' && !out.has_igpu) continue;
    cleaned[k] = v;
  }
  return cleaned;
}

type GroupId = 'perf' | 'display' | 'memory' | 'io' | 'power' | 'media' | 'general';

const GROUP_META: Array<{ id: GroupId; title: string }> = [
  { id: 'perf', title: 'Производительность и платформа' },
  { id: 'display', title: 'Экран и графика' },
  { id: 'memory', title: 'Память и накопители' },
  { id: 'io', title: 'Интерфейсы и связь' },
  { id: 'power', title: 'Питание, охлаждение и корпус' },
  { id: 'media', title: 'Камеры и звук' },
  { id: 'general', title: 'Общее' },
];

interface FieldDef {
  label: string;
  group: GroupId;
  fmt?: (v: unknown, cat: string, s: Record<string, unknown>) => string;
}

const yn = (v: unknown) => (v ? 'Да' : 'Нет');

const FIELD_DEFS: Record<string, FieldDef> = {
  soc: { label: 'Процессор (SoC)', group: 'perf' },
  cpu_model: { label: 'Процессор', group: 'perf' },
  cpu_clock: { label: 'Частота CPU', group: 'perf' },
  architecture: { label: 'Архитектура', group: 'perf' },
  socket: { label: 'Сокет', group: 'perf' },
  chipset: { label: 'Чипсет', group: 'perf' },
  cores: { label: 'Ядер', group: 'perf' },
  threads: { label: 'Потоков', group: 'perf' },
  base_clock_ghz: { label: 'Базовая частота', group: 'perf', fmt: (v) => `${v} ГГц` },
  boost_clock_ghz: { label: 'Турбо частота', group: 'perf', fmt: (v) => `${v} ГГц` },
  l2_cache: { label: 'Кэш L2', group: 'perf' },
  l3_cache: { label: 'Кэш L3', group: 'perf' },
  process_nm: { label: 'Техпроцесс', group: 'perf', fmt: (v) => `${v} нм` },
  pcie_gen: { label: 'Версия PCIe', group: 'perf', fmt: (v) => `PCIe ${v}.0` },
  pcie_lanes: { label: 'Линии PCIe', group: 'perf', fmt: (v) => `×${v}` },
  required_vrm_tier: { label: 'Требуемый VRM платы', group: 'perf', fmt: (v) => `${v} / 5` },
  vrm_tier: { label: 'Питание VRM', group: 'perf', fmt: (v) => `${v} / 5` },
  os: { label: 'Операционная система', group: 'perf' },

  diagonal_in: { label: 'Диагональ экрана', group: 'display', fmt: (v) => `${v}"` },
  resolution: { label: 'Разрешение', group: 'display' },
  res_tier: { label: 'Класс разрешения', group: 'display' },
  panel_type: { label: 'Тип матрицы', group: 'display' },
  refresh_hz: { label: 'Частота обновления', group: 'display', fmt: (v) => `${v} Гц` },
  response_ms: { label: 'Время отклика', group: 'display', fmt: (v) => `${v} мс` },
  brightness_nits: { label: 'Яркость', group: 'display', fmt: (v) => `${v} кд/м²` },
  contrast: { label: 'Контрастность', group: 'display' },
  viewing_angles: { label: 'Углы обзора', group: 'display' },
  curved: { label: 'Изогнутый экран', group: 'display', fmt: yn },
  has_sync: { label: 'Adaptive Sync', group: 'display', fmt: yn },
  gpu_model: { label: 'Графика', group: 'display' },
  vendor: { label: 'Производитель GPU', group: 'display' },
  has_dgpu: { label: 'Дискретная видеокарта', group: 'display', fmt: yn },
  vram_gb: { label: 'Видеопамять (VRAM)', group: 'display', fmt: (v) => `${v} ГБ` },
  vram_type: { label: 'Тип видеопамяти', group: 'display' },
  bus_width_bit: { label: 'Шина памяти', group: 'display', fmt: (v) => `${v} бит` },
  core_clock_mhz: { label: 'Частота ядра GPU', group: 'display', fmt: (v) => `${v} МГц` },
  mem_clock_mhz: { label: 'Частота памяти GPU', group: 'display', fmt: (v) => `${v} МГц` },
  mem_bw_gbs: { label: 'Пропускная способность GPU', group: 'display', fmt: (v) => `${v} ГБ/с` },
  has_cuda: { label: 'Поддержка CUDA', group: 'display', fmt: yn },
  has_igpu: { label: 'Встроенная графика', group: 'display', fmt: yn },
  features: { label: 'Технологии и API', group: 'display' },
  smart_tv: { label: 'Smart TV', group: 'display', fmt: yn },

  ram_gb: { label: 'Оперативная память', group: 'memory', fmt: (v) => `${v} ГБ` },
  ram_type: { label: 'Тип памяти', group: 'memory' },
  gb: {
    label: 'Объём',
    group: 'memory',
    fmt: (v, cat) => (cat !== 'ram' && Number(v) >= 1000 ? `${Math.round((Number(v) / 1000) * 10) / 10} ТБ` : `${v} ГБ`),
  },
  sticks: { label: 'Модулей в комплекте', group: 'memory', fmt: (v) => `${v} шт.` },
  mhz: { label: 'Частота ОЗУ', group: 'memory', fmt: (v) => `${v} МГц` },
  bandwidth_mbs: { label: 'Пропускная способность', group: 'memory', fmt: (v) => `${Number(v).toLocaleString('ru-RU')} МБ/с` },
  timings: { label: 'Схема таймингов', group: 'memory' },
  cl: { label: 'CAS Latency', group: 'memory', fmt: (v) => `CL${v}` },
  voltage_v: { label: 'Напряжение питания', group: 'memory', fmt: (v) => `${v} В` },
  ram_slots: { label: 'Слоты ОЗУ', group: 'memory', fmt: (v) => `${v} шт.` },
  max_ram_gb: { label: 'Макс. объём ОЗУ', group: 'memory', fmt: (v) => `${v} ГБ` },
  ssd_gb: {
    label: 'Накопитель',
    group: 'memory',
    fmt: (v) => (Number(v) >= 1000 ? `${Math.round((Number(v) / 1000) * 10) / 10} ТБ` : `${v} ГБ`),
  },
  interface: { label: 'Интерфейс', group: 'memory' },
  read_mbs: { label: 'Скорость чтения', group: 'memory', fmt: (v) => `${Number(v).toLocaleString('ru-RU')} МБ/с` },
  write_mbs: { label: 'Скорость записи', group: 'memory', fmt: (v) => `${Number(v).toLocaleString('ru-RU')} МБ/с` },
  tbw: { label: 'Ресурс записи (TBW)', group: 'memory', fmt: (v) => `${v} ТБ` },
  nand_type: { label: 'Тип памяти NAND', group: 'memory' },
  has_dram: { label: 'DRAM-буфер', group: 'memory', fmt: yn },
  m2_slots: { label: 'Слоты M.2', group: 'memory', fmt: (v) => `${v} шт.` },
  sata_ports: { label: 'Порты SATA', group: 'memory', fmt: (v) => `${v} шт.` },
  rpm: { label: 'Скорость шпинделя', group: 'memory', fmt: (v) => `${v} об/мин` },
  cache_mb: { label: 'Кэш-память HDD', group: 'memory', fmt: (v) => `${v} МБ` },

  outputs: { label: 'Видеовыходы', group: 'io' },
  ports: { label: 'Разъёмы и порты', group: 'io' },
  front_ports: { label: 'Порты на панели', group: 'io' },
  wireless_tech: { label: 'Беспроводные интерфейсы', group: 'io' },
  connection: { label: 'Подключение', group: 'io' },
  wireless: { label: 'Беспроводное подключение', group: 'io', fmt: yn },
  has_wifi: { label: 'Встроенный Wi-Fi', group: 'io', fmt: yn },
  lan_speed: { label: 'Сетевой адаптер (LAN)', group: 'io' },
  has_5g: { label: 'Поддержка 5G', group: 'io', fmt: yn },
  has_lte: { label: 'Поддержка LTE / 4G', group: 'io', fmt: yn },
  has_nfc: { label: 'NFC', group: 'io', fmt: yn },
  sim: { label: 'SIM-карты', group: 'io' },
  has_dp: { label: 'DisplayPort', group: 'io', fmt: yn },
  has_hdmi: { label: 'HDMI', group: 'io', fmt: yn },
  has_usbc: { label: 'USB Type-C', group: 'io', fmt: yn },
  dpi: { label: 'Чувствительность сенсора', group: 'io', fmt: (v) => `${v} DPI` },
  sensor_type: { label: 'Тип сенсора', group: 'io' },
  switch_type: { label: 'Тип переключателей', group: 'io' },
  numpad: { label: 'Цифровой блок (NumPad)', group: 'io', fmt: yn },
  is_gaming: { label: 'Игровая модель', group: 'io', fmt: yn },

  tdp: { label: 'Энергопотребление (TDP)', group: 'power', fmt: (v) => `${v} Вт` },
  base_tdp: { label: 'Базовый TDP', group: 'power', fmt: (v) => `${v} Вт` },
  pl2_tdp: { label: 'Пиковый TDP (PL2)', group: 'power', fmt: (v) => `${v} Вт` },
  recommended_psu_w: { label: 'Рекомендуемый БП', group: 'power', fmt: (v) => `от ${v} Вт` },
  wattage: { label: 'Мощность БП', group: 'power', fmt: (v) => `${v} Вт` },
  efficiency: { label: 'Сертификат КПД', group: 'power' },
  tier_label: { label: 'Класс элементной базы', group: 'power' },
  atx_standard: { label: 'Стандарт питания', group: 'power' },
  pfc: { label: 'Коррекция мощности', group: 'power' },
  modular: { label: 'Модульные кабели', group: 'power', fmt: yn },
  has_12vhpwr: { label: 'Разъём 12VHPWR', group: 'power', fmt: yn },
  needs_12vhpwr: { label: 'Требует 12VHPWR', group: 'power', fmt: yn },
  pcie_8pin: { label: 'Разъёмы PCIe 8-pin', group: 'power', fmt: (v) => `${v} шт.` },
  fan_mm: { label: 'Вентилятор БП', group: 'power', fmt: (v) => `${v} мм` },
  battery_mah: { label: 'Ёмкость аккумулятора', group: 'power', fmt: (v) => `${v} мАч` },
  battery_wh: { label: 'Ёмкость батареи', group: 'power', fmt: (v) => `${v} Втч` },
  battery_hours: { label: 'Автономность', group: 'power' },
  radiator_mm: { label: 'Тип / радиатор кулера', group: 'power', fmt: (v) => (Number(v) > 0 ? `СЖО ${v} мм` : 'Воздушный') },
  tdp_rating: { label: 'Рассеиваемый TDP', group: 'power', fmt: (v) => `${v} Вт` },
  noise_dba: { label: 'Уровень шума', group: 'power', fmt: (v) => `${v} дБА` },
  fan_size_mm: { label: 'Вентилятор(ы)', group: 'power' },
  fan_rpm: { label: 'Обороты вентилятора', group: 'power' },
  height_mm: { label: 'Высота кулера', group: 'power', fmt: (v) => `${v} мм` },
  length_mm: { label: 'Длина', group: 'power', fmt: (v) => `${v} мм` },
  supported_sockets: { label: 'Совместимые сокеты', group: 'power', fmt: (v) => (Array.isArray(v) ? v.join(', ') : String(v)) },
  case_type: { label: 'Типоразмер корпуса', group: 'power' },
  form_factor: { label: 'Форм-фактор', group: 'power' },
  supported_form_factors: { label: 'Поддержка плат', group: 'power', fmt: (v) => (Array.isArray(v) ? v.join(', ') : String(v)) },
  supported_radiators: { label: 'Радиаторы СЖО', group: 'power', fmt: (v) => (Array.isArray(v) && v.length ? v.map((x) => `${x} мм`).join(', ') : '—') },
  max_gpu_length_mm: { label: 'Макс. длина видеокарты', group: 'power', fmt: (v) => `${v} мм` },
  max_cooler_height_mm: { label: 'Макс. высота кулера', group: 'power', fmt: (v) => `${v} мм` },
  max_psu_length_mm: { label: 'Макс. длина БП', group: 'power', fmt: (v) => `${v} мм` },
  fans_included: { label: 'Вентиляторы в комплекте', group: 'power', fmt: (v) => `${v} шт.` },
  airflow_tier: { label: 'Продуваемость шасси', group: 'power', fmt: (v) => `${v} / 4` },
  psu_included: { label: 'Блок питания в комплекте', group: 'power' },
  side_panel: { label: 'Боковая стенка', group: 'power' },
  dimensions_mm: { label: 'Габариты', group: 'power' },

  camera_main: { label: 'Основная камера', group: 'media' },
  camera_mp: { label: 'Основная камера', group: 'media', fmt: (v) => `${v} МП` },
  camera_front: { label: 'Фронтальная камера', group: 'media' },
  sensor_mp: { label: 'Матрица камеры', group: 'media' },
  fps: { label: 'Частота кадров', group: 'media', fmt: (v) => `${v} FPS` },
  focus: { label: 'Фокусировка', group: 'media' },
  audio_w: { label: 'Мощность звука', group: 'media', fmt: (v) => `${v} Вт` },
  has_mic: { label: 'Микрофон', group: 'media', fmt: yn },
  has_anc: { label: 'Шумоподавление (ANC)', group: 'media', fmt: yn },
  freq_range: { label: 'Частотный диапазон', group: 'media' },
  impedance_ohm: { label: 'Сопротивление', group: 'media', fmt: (v) => `${v} Ом` },
  mic_type: { label: 'Тип микрофона', group: 'media' },
  pattern: { label: 'Направленность', group: 'media' },

  color: { label: 'Цвет', group: 'general' },
  weight_kg: { label: 'Вес', group: 'general', fmt: (v) => `${v} кг` },
  weight_g: { label: 'Вес', group: 'general', fmt: (v) => `${v} г` },
  package_type: { label: 'Комплектация / поставка', group: 'general' },
  backlight: { label: 'Подсветка', group: 'general', fmt: (v) => (typeof v === 'string' ? v : yn(v)) },
  has_lcd: { label: 'Встроенный дисплей', group: 'general', fmt: yn },
};

export const HIGHLIGHT_PRIORITY: Record<string, string[]> = {
  laptop: ['cpu_model', 'ram_gb', 'ssd_gb', 'gpu_model', 'diagonal_in', 'os'],
  gpu: ['vram_gb', 'vram_type', 'bus_width_bit', 'tdp', 'length_mm', 'outputs'],
  cpu: ['socket', 'cores', 'threads', 'base_clock_ghz', 'boost_clock_ghz', 'tdp'],
  mobo: ['socket', 'chipset', 'form_factor', 'ram_type', 'm2_slots', 'has_wifi'],
  ram: ['ram_type', 'gb', 'mhz', 'timings', 'cl', 'form_factor'],
  ssd: ['gb', 'interface', 'form_factor', 'read_mbs', 'write_mbs', 'nand_type'],
  hdd: ['gb', 'form_factor', 'rpm', 'interface', 'cache_mb'],
  psu: ['wattage', 'efficiency', 'atx_standard', 'has_12vhpwr', 'modular'],
  cooler: ['radiator_mm', 'tdp_rating', 'height_mm', 'noise_dba', 'supported_sockets'],
  case: ['case_type', 'supported_form_factors', 'max_gpu_length_mm', 'max_cooler_height_mm', 'fans_included'],
  monitor: ['diagonal_in', 'resolution', 'panel_type', 'refresh_hz', 'response_ms', 'brightness_nits'],
};
export const SPEC_HIGHLIGHT_PRIORITY = HIGHLIGHT_PRIORITY;

export const SPEC_UNITS: Record<string, string> = {
  base_clock_ghz: 'ГГц',
  boost_clock_ghz: 'ГГц',
  process_nm: 'нм',
  diagonal_in: '"',
  refresh_hz: 'Гц',
  response_ms: 'мс',
  brightness_nits: 'кд/м²',
  vram_gb: 'ГБ',
  bus_width_bit: 'бит',
  core_clock_mhz: 'МГц',
  mem_clock_mhz: 'МГц',
  mem_bw_gbs: 'ГБ/с',
  ram_gb: 'ГБ',
  gb: 'ГБ',
  sticks: 'шт.',
  mhz: 'МГц',
  cl: 'CL',
  ram_slots: 'шт.',
  max_ram_gb: 'ГБ',
  read_mbs: 'МБ/с',
  write_mbs: 'МБ/с',
  tbw: 'ТБ',
  m2_slots: 'шт.',
  sata_ports: 'шт.',
  tdp: 'Вт',
  base_tdp: 'Вт',
  pl2_tdp: 'Вт',
  recommended_psu_w: 'Вт',
  wattage: 'Вт',
  pcie_8pin: 'шт.',
  fan_mm: 'мм',
  tdp_rating: 'Вт',
  noise_dba: 'дБА',
  height_mm: 'мм',
  length_mm: 'мм',
  max_gpu_length_mm: 'мм',
  max_cooler_height_mm: 'мм',
  max_psu_length_mm: 'мм',
  fans_included: 'шт.',
  weight_kg: 'кг',
  vrm_tier: '/ 5',
  required_vrm_tier: '/ 5',
  psu_tier: '/ 5',
  airflow_tier: '/ 4',
  voltage_v: 'В',
  bandwidth_mbs: 'МБ/с',
};

export function getSpecFieldMeta(
  key: string
): { label: string; unit?: string; fmt?: (v: unknown, cat: string, s: Record<string, unknown>) => string } | null {
  const def = FIELD_DEFS[key];
  const unit = SPEC_UNITS[key];
  if (!def && !unit) return null;
  return {
    label: def?.label || key.replace(/_/g, ' '),
    ...(unit ? { unit } : {}),
    ...(def?.fmt ? { fmt: def.fmt } : {}),
  };
}

/**
 * Returns true for canonical PC models and `_dns_` items imported with structured
 * attributes from `dnsight.db` so `buildStructuredSpecs` preserves verified DB specs.
 */
export function isCanonicalItemId(id: string): boolean {
  return !/_(?:cd|kns|rg|28|ol)_/i.test(id || '');
}

export function buildStructuredSpecs(
  item: ComponentItem,
  bestRawTitle = ''
): { specs: Record<string, unknown>; spec_sheet: StructuredSpecSheet } {
  const hasDnsStructuredSpecs =
    item.store_id === 'dns' || (item.offers || []).some((o) => o.store_id === 'dns');
  const canonical = isCanonicalItemId(item.id) || hasDnsStructuredSpecs;
  const specs = extractRichSpecs(
    item.category,
    item.name,
    item.description || '',
    bestRawTitle || item.raw_title || '',
    item.specs || {},
    canonical
  );

  const buckets = new Map<GroupId, SpecRow[]>();
  for (const g of GROUP_META) buckets.set(g.id, []);
  const seenLabels = new Set<string>();
  const rowByKey = new Map<string, SpecRow>();

  const pushRow = (group: GroupId, label: string, value: string, key?: string) => {
    if (!value || BAD_PLACEHOLDERS.has(value.trim().toLowerCase())) return;
    if (seenLabels.has(label)) return;
    seenLabels.add(label);
    const row = { label, value };
    buckets.get(group)?.push(row);
    if (key) rowByKey.set(key, row);
  };

  pushRow('general', 'Категория', CAT_LABELS[item.category] || item.category);
  if (item.brand) pushRow('general', 'Бренд', item.brand);
  if (
    item.mpn &&
    item.mpn !== item.id &&
    !item.mpn.startsWith('CD-') &&
    !item.mpn.startsWith('KNS-') &&
    !item.mpn.startsWith('DNS-')
  ) {
    pushRow('general', 'Артикул', item.mpn);
  }

  const bm = (item.benchmarks || {}) as Record<string, unknown>;
  const effRaw = Number(bm.passmark_score || bm.raw_score || 0);
  if (item.category === 'cpu' && effRaw > 0) {
    pushRow('perf', 'PassMark CPU Mark', Math.round(effRaw).toLocaleString('ru-RU'), '_passmark');
  } else if (item.category === 'gpu' && effRaw > 0) {
    pushRow('display', 'PassMark G3D Mark', Math.round(effRaw).toLocaleString('ru-RU'), '_passmark');
  }

  // Avoid duplicate camera_main + camera_mp rows
  const skipKeys = new Set<string>(['igpu_score', 'mem_bw_score']);
  if (specs.camera_main) skipKeys.add('camera_mp');
  if (specs.height_mm === 0 && Number(specs.radiator_mm || 0) > 0) skipKeys.add('height_mm');

  for (const [k, rawVal] of Object.entries(specs)) {
    if (skipKeys.has(k) || rawVal === undefined || rawVal === null || rawVal === '') continue;
    const def = FIELD_DEFS[k];
    if (def) {
      const formatted = def.fmt ? def.fmt(rawVal, item.category, specs) : String(rawVal);
      pushRow(def.group, def.label, formatted, k);
    } else {
      const fallbackVal = typeof rawVal === 'boolean' ? yn(rawVal) : Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal);
      pushRow('general', k.replace(/_/g, ' '), fallbackVal, k);
    }
  }

  if (item.category === 'ram') {
    const gb = Number(specs.gb || 0);
    const sticks = Math.max(1, Number(specs.sticks || 1));
    if (gb > 0) pushRow('memory', 'Объём 1 модуля', `${Math.round((gb / sticks) * 10) / 10} ГБ`, '_per_stick');
    if (Number(specs.cl || 0) > 0 && Number(specs.mhz || 0) > 0) {
      const ns = ((2000 * Number(specs.cl)) / Number(specs.mhz)).toFixed(1);
      pushRow('memory', 'Реальная латентность', `${ns} нс`, '_ns');
    }
  }

  const groups: SpecGroup[] = [];
  let totalCount = 0;
  for (const g of GROUP_META) {
    const rows = buckets.get(g.id) || [];
    if (rows.length) {
      groups.push({ id: g.id, title: g.title, rows });
      totalCount += rows.length;
    }
  }

  const hlKeys = HIGHLIGHT_PRIORITY[item.category] || [];
  const highlights: SpecRow[] = [];
  if (rowByKey.has('_passmark')) highlights.push(rowByKey.get('_passmark')!);
  for (const k of hlKeys) {
    if (highlights.length >= 6) break;
    const r = rowByKey.get(k);
    if (r && !highlights.some((h) => h.label === r.label)) highlights.push(r);
  }
  if (highlights.length < 4) {
    for (const g of groups) {
      if (g.id === 'general') continue;
      for (const r of g.rows) {
        if (highlights.length >= 6) break;
        if (!highlights.some((h) => h.label === r.label)) highlights.push(r);
      }
    }
  }

  const techCount = groups.filter((g) => g.id !== 'general').reduce((acc, g) => acc + g.rows.length, 0);
  return {
    specs,
    spec_sheet: {
      highlights: highlights.slice(0, 6),
      groups,
      total_count: totalCount,
      has_sparse_source: techCount < 4,
    },
  };
}
