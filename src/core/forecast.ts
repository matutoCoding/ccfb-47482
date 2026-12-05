// 预报流水线：场地+气象 -> 地形/受热/热气流场/可达域 的一站式计算（App 与数据脚本共用）
import { computeHeating } from './heating';
import { computeThermalField, type ThermalField } from './thermal';
import { computeReachability, type ReachabilityResult } from './glide';
import { generateTerrain } from './terrain';
import type {
  HeatingGrid, SiteConfig, TerrainGrid, WeatherParams,
} from './types';

export interface Forecast {
  site: SiteConfig;
  weather: WeatherParams;
  terrain: TerrainGrid;
  heating: HeatingGrid;
  field: ThermalField;
  reach: ReachabilityResult;
}

export interface ForecastOptions {
  glideRatio: number;
  safetyMargin: number;
}

export function buildForecast(
  site: SiteConfig,
  weather: WeatherParams,
  opts: ForecastOptions = { glideRatio: 8.5, safetyMargin: 80 },
): Forecast {
  const terrain = generateTerrain(site);
  const heating = computeHeating(site, terrain, weather);
  const field = computeThermalField(site, terrain, heating, weather);
  const reach = computeReachability(
    terrain, field, site.takeoff, opts.glideRatio, opts.safetyMargin,
  );
  return { site, weather, terrain, heating, field, reach };
}
