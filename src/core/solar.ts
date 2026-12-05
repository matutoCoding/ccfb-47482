// 太阳位置（NOAA 太阳算法简化版）与坡面入射计算
import { DEG2RAD, RAD2DEG, clamp } from './math';

export interface SolarPosition {
  /** 天顶角 度 */
  zenithDeg: number;
  /** 高度角 度（地平线以下为负） */
  elevationDeg: number;
  /** 方位角 度（北=0，顺时针） */
  azimuthDeg: number;
  /** 天顶角余弦，地平线以下钳为 0 */
  cosZenith: number;
  /** 是否日出之后 */
  isDay: boolean;
  /** 真太阳时 小时 0-24 */
  solarTime: number;
}

export function dayOfYear(dateISO: string): number {
  const [y, m, d] = dateISO.split('-').map(Number);
  const date = Date.UTC(y, m - 1, d);
  const yearStart = Date.UTC(y, 0, 1);
  return Math.floor((date - yearStart) / 86400000) + 1;
}

/**
 * @param hour 本地时钟时间（小数小时）
 * @param lon  东经为正
 */
export function solarPosition(lat: number, lon: number, dateISO: string, hour: number): SolarPosition {
  const doy = dayOfYear(dateISO);
  const gamma = ((2 * Math.PI) / 365) * (doy - 1 + (hour - 12) / 24);

  // 时差（分钟）
  const eqTimeMin = 229.18 * (
    0.000075
    + 0.001868 * Math.cos(gamma)
    - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma)
    - 0.040849 * Math.sin(2 * gamma)
  );

  // 太阳赤纬（弧度）
  const decl = 0.006918
    - 0.399912 * Math.cos(gamma)
    + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma)
    + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma)
    + 0.00148 * Math.sin(3 * gamma);

  // 最近的标准时区中央经线
  const tzMeridian = Math.round(lon / 15) * 15;
  const solarTime = hour + (4 * (lon - tzMeridian) + eqTimeMin) / 60;
  const ha = (solarTime - 12) * 15 * DEG2RAD; // 时角，弧度

  const latR = lat * DEG2RAD;
  const cosZenith = clamp(
    Math.sin(latR) * Math.sin(decl) + Math.cos(latR) * Math.cos(decl) * Math.cos(ha),
    -1, 1,
  );
  const zenithDeg = Math.acos(cosZenith) * RAD2DEG;
  const elevationDeg = 90 - zenithDeg;

  // 方位角（北=0 顺时针）
  const elevR = (90 - zenithDeg) * DEG2RAD;
  let azCos = (Math.sin(decl) - Math.sin(elevR) * Math.sin(latR))
    / (Math.cos(elevR) * Math.cos(latR));
  azCos = clamp(azCos, -1, 1);
  let azimuthDeg = Math.acos(azCos) * RAD2DEG;
  if (ha > 0) azimuthDeg = 360 - azimuthDeg; // 下午太阳在西

  return {
    zenithDeg,
    elevationDeg,
    azimuthDeg,
    cosZenith: Math.max(0, cosZenith),
    isDay: cosZenith > 0,
    solarTime,
  };
}

/**
 * 坡面入射角余弦：
 * cos i = cos z·cos s + sin z·sin s·cos(Az_sun - aspect)
 * @param slopeDeg  坡度
 * @param aspectDeg 坡向（坡面朝向，北=0 顺时针）
 */
export function slopeIncidence(
  solar: SolarPosition,
  slopeDeg: number,
  aspectDeg: number,
): number {
  const z = solar.zenithDeg * DEG2RAD;
  const s = slopeDeg * DEG2RAD;
  const dAz = (solar.azimuthDeg - aspectDeg) * DEG2RAD;
  return clamp(
    Math.cos(z) * Math.cos(s) + Math.sin(z) * Math.sin(s) * Math.cos(dAz),
    0, 1,
  );
}

/** 大气透射率（晴朗约 0.7-0.75，按云量折减） */
export function atmosphericTransmission(cloudCover: number, cosZenith: number): number {
  const clear = 0.72;
  // 云对直射辐射的折减（层云近似：云量 1 时仍有少量散射）
  const cloudFactor = 1 - 0.82 * clamp(cloudCover, 0, 1);
  // 低太阳高度的光程折减
  const airmass = cosZenith > 0.02 ? 1 / (cosZenith + 0.15 * (90 - Math.acos(cosZenith) * RAD2DEG + 3.9) ** -1.25) : 30;
  return clamp(clear * cloudFactor * Math.pow(0.7, airmass - 1), 0, 1);
}

/** 太阳常数 W/m² */
export const SOLAR_CONSTANT = 1361;
