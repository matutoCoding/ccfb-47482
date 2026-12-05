// 大气模型：云底高度、绝热上升、递减率
import type { WeatherParams } from './types';
import { clamp } from './math';

export const DRY_ADIABATIC_KKM = 9.8;   // 干绝热递减率 K/km
export const DEWPOINT_LAPSE_KKM = 1.8;  // 露点随高度递减
const G = 9.80665;
const R_DRY = 287.05;

/** Magnus 公式饱和水汽压 hPa */
export function saturationVaporPressure(tempC: number): number {
  return 6.112 * Math.exp((17.67 * tempC) / (tempC + 243.5));
}

export function vaporPressure(dewpointC: number): number {
  return saturationVaporPressure(dewpointC);
}

/**
 * 云底高度（距地面 m）：温度-露点收敛法 / 干绝热法。
 * 抬升凝结高度 LCL ≈ 125·(T-Td)（Espy 方程），再做气压订正。
 */
export function cloudbaseAGL(w: WeatherParams): number {
  const spread = Math.max(0, w.tempC - w.dewpointC);
  const lcl = 125 * spread;
  // 高海拔气压订正（标准大气）
  const pRatio = w.pressureHpa / 1013.25;
  return lcl * (0.85 + 0.15 * pRatio);
}

/** 云底 MSL（场地基准海拔取参考高度，调用处传具体地面海拔更准） */
export function cloudbaseMSL(groundElevM: number, w: WeatherParams): number {
  return groundElevM + cloudbaseAGL(w);
}

/** 高度 z（MSL m）处环境气温 °C */
export function ambientTempAt(altMsl: number, groundElev: number, w: WeatherParams): number {
  return w.tempC - (w.lapseRateKkm / 1000) * (altMsl - groundElev);
}

/** 气团从地面干绝热上升到 altMsl 的温度 °C */
export function parcelTempAt(altMsl: number, groundElev: number, w: WeatherParams): number {
  return w.tempC - (DRY_ADIABATIC_KKM / 1000) * (altMsl - groundElev);
}

/**
 * 热气流可到达的最大高度：取云底与对流凝结上限的较小者，
 * 并在云量高时额外压制（夹卷 + 云遮挡）。
 */
export function thermalTopMsl(groundElev: number, w: WeatherParams): number {
  const cb = cloudbaseMSL(groundElev, w);
  // 多云时云底降低且热泡提前消散
  const suppression = 1 - 0.35 * clamp(w.cloudCover, 0, 1);
  return groundElev + (cb - groundElev) * suppression;
}

/** 标准大气压（hPa），高度 MSL m */
export function pressureAt(altMsl: number): number {
  return 1013.25 * Math.pow(1 - 2.25577e-5 * altMsl, 5.25588);
}

/** 空气密度 kg/m³ */
export function airDensity(altMsl: number, tempC: number): number {
  const p = pressureAt(altMsl) * 100;
  return p / (R_DRY * (tempC + 273.15));
}

export { G };
