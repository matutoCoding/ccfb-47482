// 地表类型物理参数表与查询
import { SurfaceType, type SurfaceInfo } from './types';

export const SURFACE_TABLE: Record<SurfaceType, SurfaceInfo> = {
  [SurfaceType.Forest]: {
    type: SurfaceType.Forest, name: '森林', albedo: 0.15,
    heatCapacity: 1.8e6, conductivity: 0.45, evaporativeFraction: 0.45,
    color: [38, 92, 44],
  },
  [SurfaceType.Cropland]: {
    type: SurfaceType.Cropland, name: '农田', albedo: 0.2,
    heatCapacity: 1.6e6, conductivity: 0.6, evaporativeFraction: 0.4,
    color: [154, 166, 74],
  },
  [SurfaceType.Grassland]: {
    type: SurfaceType.Grassland, name: '草地', albedo: 0.23,
    heatCapacity: 1.5e6, conductivity: 0.5, evaporativeFraction: 0.35,
    color: [124, 178, 86],
  },
  [SurfaceType.BareSoil]: {
    type: SurfaceType.BareSoil, name: '裸土', albedo: 0.3,
    heatCapacity: 1.2e6, conductivity: 0.35, evaporativeFraction: 0.15,
    color: [176, 138, 88],
  },
  [SurfaceType.Rock]: {
    type: SurfaceType.Rock, name: '岩石', albedo: 0.28,
    heatCapacity: 1.9e6, conductivity: 2.2, evaporativeFraction: 0.05,
    color: [142, 132, 124],
  },
  [SurfaceType.Urban]: {
    type: SurfaceType.Urban, name: '城镇', albedo: 0.18,
    heatCapacity: 2.0e6, conductivity: 1.4, evaporativeFraction: 0.1,
    color: [156, 120, 110],
  },
  [SurfaceType.Water]: {
    type: SurfaceType.Water, name: '水面', albedo: 0.08,
    heatCapacity: 4.2e6, conductivity: 0.6, evaporativeFraction: 0.95,
    color: [52, 96, 148],
  },
  [SurfaceType.Sand]: {
    type: SurfaceType.Sand, name: '沙地', albedo: 0.38,
    heatCapacity: 1.1e6, conductivity: 0.3, evaporativeFraction: 0.12,
    color: [214, 196, 138],
  },
};

export const ALL_SURFACES: SurfaceInfo[] = Object.values(SURFACE_TABLE);

export function surfaceInfo(type: SurfaceType): SurfaceInfo {
  return SURFACE_TABLE[type];
}

/** 水面/湿地不产生有组织热气流，用该系数压制 */
export function thermalEfficiency(type: SurfaceType): number {
  switch (type) {
    case SurfaceType.Water: return 0.02;
    case SurfaceType.Forest: return 0.55;
    case SurfaceType.Cropland: return 0.75;
    case SurfaceType.Grassland: return 0.85;
    case SurfaceType.Sand: return 0.9;
    case SurfaceType.Urban: return 1.0;
    case SurfaceType.BareSoil: return 1.05;
    case SurfaceType.Rock: return 1.15;
    default: return 0.8;
  }
}
