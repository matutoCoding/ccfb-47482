// 地表受热模型：净辐射 -> 感热/潜热/土壤热通量分配 -> 地表温差
import { SOLAR_CONSTANT, solarPosition, slopeIncidence, atmosphericTransmission } from './solar';
import { surfaceInfo } from './surfaces';
import { clamp } from './math';
import type { HeatingGrid, SiteConfig, TerrainGrid, WeatherParams } from './types';
import { SurfaceType } from './types';
import { sampleGrid } from './terrain';

/**
 * 逐格点计算受热诊断。
 * 思路（边界层能量平衡简化）：
 *   Rn = (1-α)·S↓·cos i + LW_in - LW_out
 *   Rn = H（感热，驱动热气流）+ LE（蒸发潜热）+ G（土壤导热）
 * 用感热通量 H 与近地层混合层热容量求地表-气温差，作为热泡触发能量。
 */
export function computeHeating(
  site: SiteConfig,
  terrain: TerrainGrid,
  weather: WeatherParams,
): HeatingGrid {
  const n = terrain.nx * terrain.nz;
  const netRadiation = new Float32Array(n);
  const surfaceTempAnomaly = new Float32Array(n);
  const sensibleHeat = new Float32Array(n);
  const cosIncidence = new Float32Array(n);

  const solar = solarPosition(site.lat, site.lon, weather.date, weather.hour);
  const transmission = atmosphericTransmission(weather.cloudCover, solar.cosZenith);
  const sGlobal = SOLAR_CONSTANT * transmission; // 水平面总辐射 W/m²
  const sigma = 5.67e-8;
  const tAirK = weather.tempC + 273.15;

  // 混合层近地层等效热容量（取 20m 空气柱），J/(m²·K)
  const mixingLayerDepth = 20;
  const airRho = 1.225 * Math.exp(-terrain.minElev / 9000);
  const cpAir = 1005;
  const mixCapacity = airRho * cpAir * mixingLayerDepth;

  for (let i = 0; i < n; i++) {
    const info = surfaceInfo(terrain.surface[i] as SurfaceType);
    const ci = slopeIncidence(solar, terrain.slope[i], terrain.aspect[i]);
    cosIncidence[i] = ci;

    // 短波净收入（坡面入射角修正）
    const swIn = sGlobal * ci * (1 - info.albedo);

    // 长波：地表与天空的净交换（地表温度先用气温近似，迭代一次即可）
    const lwIn = sigma * Math.pow(tAirK - 6, 4) * (1 - 0.8 * weather.cloudCover * 0.5);
    const lwOut = sigma * Math.pow(tAirK, 4) * 0.96;
    const rn = Math.max(0, swIn + lwIn - lwOut);
    netRadiation[i] = rn;

    if (rn <= 0.1) {
      // 夜间：长波冷却，感热为负（稳定层结）
      surfaceTempAnomaly[i] = -1.2;
      sensibleHeat[i] = 0;
      continue;
    }

    // 能量分配比例
    const beta = info.evaporativeFraction;          // 潜热份额
    const groundFraction = clamp(info.conductivity / (info.conductivity + 4), 0.08, 0.4);
    const leFraction = beta;
    const gFraction = groundFraction * (1 - beta);
    const hFraction = Math.max(0.05, 1 - leFraction - gFraction);

    let h = rn * hFraction;

    // 强风机械混合削弱近地层温差（感热被摊薄，但总量不变 -> 温差变小）
    const windMix = 1 / (1 + 0.12 * weather.windSpeed * weather.windSpeed);

    // 水面感热几乎全部进潜热
    if ((terrain.surface[i] as SurfaceType) === SurfaceType.Water) h *= 0.03;

    sensibleHeat[i] = h;

    // 温差：H 持续加热混合层，按近地层 2 小时有效积分折算（经验标定到 2-9K）
    const forcingHours = clamp(solar.solarTime - 7.5, 0, 2.2);
    const dT = (h * forcingHours * 3600 * windMix) / (mixCapacity * 2.6 + info.heatCapacity * 0.25);
    surfaceTempAnomaly[i] = dT;
  }

  return { netRadiation, surfaceTempAnomaly, sensibleHeat, cosIncidence };
}

/** 任意局部坐标采样感热通量 W/m² */
export function sampleSensibleHeat(grid: TerrainGrid, heating: HeatingGrid, e: number, n: number): number {
  return sampleGrid(grid, heating.sensibleHeat, e, n);
}

/** 任意局部坐标采样地表温差 K */
export function sampleAnomaly(grid: TerrainGrid, heating: HeatingGrid, e: number, n: number): number {
  return sampleGrid(grid, heating.surfaceTempAnomaly, e, n);
}

/** 当日感热通量时间曲线（用于逐小时动画/预报），峰值在当地 13-14 时 */
export function diurnalSensibleFactor(hour: number): number {
  // 正弦日照包络 6:00-19:00，午后峰值
  if (hour < 6 || hour > 19.5) return 0;
  const x = (hour - 6) / 13.5;
  return Math.pow(Math.sin(Math.PI * clamp(x, 0, 1)), 1.4) * (1 + 0.18 * Math.sin(Math.PI * (x - 0.15)));
}
