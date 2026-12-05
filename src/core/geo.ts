// 地理坐标 <-> 场地局部东/北米坐标（等距圆柱投影，场地尺度内误差可忽略）

const METERS_PER_DEG_LAT = 111132.92;

export interface LatLon {
  lat: number;
  lon: number;
}

export interface LocalXY {
  e: number;
  n: number;
}

export class SiteProjection {
  readonly metersPerDegLon: number;

  constructor(
    readonly lat0: number,
    readonly lon0: number,
  ) {
    this.metersPerDegLon = 111412.84 * Math.cos((lat0 * Math.PI) / 180)
      - 93.5 * Math.cos((3 * lat0 * Math.PI) / 180);
  }

  toLocal(lat: number, lon: number): LocalXY {
    return {
      e: (lon - this.lon0) * this.metersPerDegLon,
      n: (lat - this.lat0) * METERS_PER_DEG_LAT,
    };
  }

  toLatLon(e: number, n: number): LatLon {
    return {
      lat: this.lat0 + n / METERS_PER_DEG_LAT,
      lon: this.lon0 + e / this.metersPerDegLon,
    };
  }
}

/** Haversine 球面距离 m（用于 IGC 实际航迹统计） */
export function haversineM(a: LatLon, b: LatLon): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 方位角（北=0，顺时针），从 a 指向 b，度 */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2)
    - Math.sin(la1) * Math.cos(la2) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180) / Math.PI + 360 % 360;
}
