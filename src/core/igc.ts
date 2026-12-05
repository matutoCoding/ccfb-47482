// IGC 航迹解析、序列化与航迹统计分析
import { haversineM, type LatLon, type SiteProjection } from './geo';
import type { IgcFix, IgcTrack } from './types';

function parseLatLonDM(raw: string, hemi: string): number {
  // 纬度 DDMMmmm / 经度 DDDMMmmm
  const degLen = raw.length === 7 ? 2 : 3;
  const deg = Number(raw.slice(0, degLen));
  const min = Number(raw.slice(degLen));
  let val = deg + min / 60000;
  if (hemi === 'S' || hemi === 'W') val = -val;
  return val;
}

function pad(v: number, len: number): string {
  return Math.round(v).toString().padStart(len, '0');
}

/** 解析 IGC 文本（容错：跳过未知记录，气压高度缺失时回退 GPS 高度） */
export function parseIGC(text: string, fileName: string): IgcTrack {
  const lines = text.split(/\r?\n/);
  let pilot = '未知飞行员';
  let glider = '未知伞具';
  let date = '1970-01-01';
  const fixes: IgcFix[] = [];
  let t0 = -1;
  let dayRollover = 0;
  let prevSec = -1;

  for (const line of lines) {
    const rec = line.trim();
    if (rec.startsWith('HFPLT') || rec.startsWith('HPPLT')) {
      pilot = rec.split(':')[1]?.trim() || pilot;
    } else if (rec.startsWith('HFGTY') || rec.startsWith('HPGTY')) {
      glider = rec.split(':')[1]?.trim() || glider;
    } else if (rec.includes('DTE')) {
      // 兼容 HFDTEDATE:DDMMYY,nn 与 HFDTE:DDMMYY 两种写法
      const m = rec.match(/(\d{2})(\d{2})(\d{2})/);
      if (m) {
        const yyyy = 2000 + Number(m[3]);
        date = `${yyyy}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      }
    } else if (rec.startsWith('B') && rec.length >= 35) {
      // B(1) 时间(6) 纬度7+半球1 经度8+半球1 有效性1 气压高5 GPS高5
      const hh = Number(rec.slice(1, 3));
      const mm = Number(rec.slice(3, 5));
      const ss = Number(rec.slice(5, 7));
      const latRaw = rec.slice(7, 14);
      const latH = rec[14];
      const lonRaw = rec.slice(15, 23);
      const lonH = rec[23];
      const press = Number(rec.slice(25, 30));
      const gps = Number(rec.slice(30, 35));
      if ([latRaw, lonRaw].some((x) => !/^\d+$/.test(x))) continue;

      const secOfDay = hh * 3600 + mm * 60 + ss;
      if (prevSec >= 0 && secOfDay < prevSec) dayRollover += 86400;
      prevSec = secOfDay;
      const tSec = secOfDay + dayRollover;
      if (t0 < 0) t0 = tSec;

      fixes.push({
        tSec: tSec - t0,
        lat: parseLatLonDM(latRaw, latH),
        lon: parseLatLonDM(lonRaw, lonH),
        altGps: Number.isFinite(gps) ? gps : press,
        altPressure: Number.isFinite(press) ? press : gps,
      });
    }
  }

  return { fileName, pilot, glider, date, fixes };
}

export interface SerializeInput {
  pilot: string;
  glider: string;
  date: string; // YYYY-MM-DD
  startSecOfDay: number;
  fixes: { tSec: number; lat: number; lon: number; altGps: number; altPressure: number }[];
}

/** 序列化为标准 IGC 文本 */
export function serializeIGC(input: SerializeInput): string {
  const [y, mo, d] = input.date.split('-');
  const lines: string[] = [
    'AXXXTHERMAL-XC-SIM',
    `HFDTEDATE:${d}${mo}${y.slice(2)},01`,
    `HFPLTPILOT:${input.pilot}`,
    `HFGTYGLIDERTYPE:${input.glider}`,
    'HFFTYFRTYPE:Paraglider',
    'HFRSIRSII:100100GPS',
  ];

  for (const f of input.fixes) {
    const sod = input.startSecOfDay + f.tSec;
    const hh = Math.floor(sod / 3600) % 24;
    const mm = Math.floor(sod / 60) % 60;
    const ss = Math.floor(sod) % 60;
    const lat = formatDM(f.lat, false);
    const lon = formatDM(f.lon, true);
    lines.push(
      `B${pad(hh, 2)}${pad(mm, 2)}${pad(ss, 2)}${lat}${lon}A${pad(f.altPressure, 5)}${pad(f.altGps, 5)}`,
    );
  }
  lines.push('G Simulated track by Thermal-XC');
  return lines.join('\r\n');
}

function formatDM(decimal: number, isLon: boolean): string {
  const hemi = decimal >= 0 ? (isLon ? 'E' : 'N') : isLon ? 'W' : 'S';
  const abs = Math.abs(decimal);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60000;
  // IGC 定宽字段：纬度 7 位（DDMMmmm），经度 8 位（DDDMMmmm）
  return `${pad(deg, isLon ? 3 : 2)}${pad(min, 5)}${hemi}`;
}

export interface ObservedThermal {
  tSec: number;
  lat: number;
  lon: number;
  e: number;
  n: number;
  baseAlt: number;
  topAlt: number;
  avgClimb: number;
}

/** 从航迹识别实际盘升气流：持续上升且平均垂直速度 > 0.55 m/s 的段落，
 *  并把同一热气流的多次进出按空间距离+时间间隔合并 */
export function detectObservedThermals(
  track: IgcTrack,
  proj: SiteProjection,
): ObservedThermal[] {
  const raw: ObservedThermal[] = [];
  const f = track.fixes;
  let i = 0;
  while (i < f.length - 1) {
    let j = i + 1;
    while (j < f.length) {
      const vs = (f[j].altGps - f[j - 1].altGps) / Math.max(1, f[j].tSec - f[j - 1].tSec);
      if (vs < -0.3) break;
      j++;
    }
    const dt = f[Math.min(j, f.length - 1)].tSec - f[i].tSec;
    const gained = f[Math.min(j, f.length - 1)].altGps - f[i].altGps;
    if (dt >= 40 && gained / dt > 0.55 && gained > 45) {
      const anchor = f[i];
      const local = proj.toLocal(anchor.lat, anchor.lon);
      const endFix = f[Math.min(j, f.length - 1)];
      raw.push({
        tSec: anchor.tSec,
        lat: anchor.lat,
        lon: anchor.lon,
        e: local.e,
        n: local.n,
        baseAlt: anchor.altGps,
        topAlt: endFix.altGps,
        avgClimb: gained / dt,
      });
      i = j;
    } else {
      i++;
    }
  }

  // 同一热气流在一次飞行中可能被多次进出：1700m 内的盘升段合并为一个实测触发点
  const merged: ObservedThermal[] = [];
  for (const o of raw) {
    const host = merged.find((m) => Math.hypot(m.e - o.e, m.n - o.n) < 1700);
    if (host) {
      host.topAlt = Math.max(host.topAlt, o.topAlt);
      host.avgClimb = (host.avgClimb + o.avgClimb) / 2;
      host.tSec = Math.min(host.tSec, o.tSec);
    } else {
      merged.push({ ...o });
    }
  }
  return merged;
}

export interface TrackStats {
  durationSec: number;
  maxAltMsl: number;
  maxGainM: number;
  distanceKm: number;
  triangleKm: number;
  thermalCount: number;
  avgClimb: number;
}

/** 航迹统计：时长、最大高度、最大爬升、航程、最大三角闭合距离 */
export function computeStats(track: IgcTrack, observed: ObservedThermal[]): TrackStats {
  const f = track.fixes;
  if (f.length === 0) {
    return { durationSec: 0, maxAltMsl: 0, maxGainM: 0, distanceKm: 0, triangleKm: 0, thermalCount: 0, avgClimb: 0 };
  }
  let dist = 0;
  for (let i = 1; i < f.length; i++) {
    dist += haversineM(f[i - 1] as LatLon, f[i] as LatLon);
  }
  let minAlt = Infinity;
  let maxAlt = -Infinity;
  for (const x of f) {
    if (x.altGps < minAlt) minAlt = x.altGps;
    if (x.altGps > maxAlt) maxAlt = x.altGps;
  }

  // 最大三角：均匀抽 12 个点暴力枚举
  const samples: LatLon[] = [];
  const K = 12;
  for (let k = 0; k < K; k++) {
    samples.push(f[Math.floor((k * (f.length - 1)) / (K - 1))] as LatLon);
  }
  let bestTri = 0;
  for (let a = 0; a < K; a++) {
    for (let b = a + 1; b < K; b++) {
      for (let c = b + 1; c < K; c++) {
        const perim = haversineM(samples[a], samples[b])
          + haversineM(samples[b], samples[c])
          + haversineM(samples[c], samples[a]);
        if (perim / 3 > bestTri) bestTri = perim / 3;
      }
    }
  }

  const avgClimb = observed.length
    ? observed.reduce((s, t) => s + t.avgClimb, 0) / observed.length
    : 0;

  return {
    durationSec: f[f.length - 1].tSec,
    maxAltMsl: maxAlt,
    maxGainM: maxAlt - minAlt,
    distanceKm: dist / 1000,
    triangleKm: bestTri / 1000,
    thermalCount: observed.length,
    avgClimb,
  };
}
