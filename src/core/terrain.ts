// 确定性地形与地表生成：fBm 起伏 + 定向山脊 + 河谷 + 地表斑块
import { ValueNoise2D, mulberry32, clamp, DEG2RAD } from './math';
import { SurfaceType, type SiteConfig, type TerrainGrid } from './types';
import { thermalEfficiency } from './surfaces';

/**
 * 生成地形网格。
 * 坐标系：场地中心为 (0,0)，e 向东、n 向北，范围 ±sizeKm/2。
 * 网格数组行优先索引 iz*nx+ix。
 */
export function generateTerrain(site: SiteConfig): TerrainGrid {
  const { nx, nz, sizeKm, seed } = site;
  const dx = (sizeKm * 1000) / (nx - 1);
  const elev = new Float32Array(nx * nz);
  const surface = new Uint8Array(nx * nz);
  const slope = new Float32Array(nx * nz);
  const aspect = new Float32Array(nx * nz);

  const noise = new ValueNoise2D(seed);
  const surfNoise = new ValueNoise2D(seed ^ 0x9e3779b9);
  const detailNoise = new ValueNoise2D(seed ^ 0x51ed270b);
  const half = (sizeKm * 1000) / 2;

  const t = site.terrain;
  const ridgeRad = t.ridgeAngleDeg * DEG2RAD;
  // 脊线法向（垂直山脊走向）
  const nxR = Math.cos(ridgeRad);
  const nzR = Math.sin(ridgeRad);

  // 先算海拔
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const e = ix * dx - half;
      const n = iz * dx - half;

      // 大尺度 fBm 基底
      const base = noise.fbm(e / 3200 + 11.3, n / 3200 - 7.1, 4);
      let h = t.baseElev + (base - 0.5) * 2 * t.relief * 0.55;

      // 定向山脊：沿法向投影做正弦+噪声调制
      const proj = e * nxR + n * nzR;
      const ridgeWarp = (noise.fbm(e / 2600, n / 2600, 2) - 0.5) * 900;
      const phase = (proj + ridgeWarp) / 2400;
      const ridge = Math.pow(0.5 + 0.5 * Math.sin(phase * Math.PI * 2), 2.2);
      h += ridge * t.relief * 0.9 * (t.ridgeCount / 3);

      // 河谷：低频噪声找低洼线，下切
      const valley = surfNoise.fbm(e / 5000 + 31, n / 5000 + 17, 2);
      const valleyMask = Math.pow(clamp(1 - Math.abs(valley - 0.5) * 3.2, 0, 1), 2);
      h -= valleyMask * t.valleyDepth;

      // 高频细节
      h += (detailNoise.fbm(e / 700, n / 700, 3) - 0.5) * t.relief * 0.12;

      elev[iz * nx + ix] = h;
    }
  }

  // 坡度 / 坡向（中心差分）
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const ixl = Math.max(0, ix - 1);
      const ixr = Math.min(nx - 1, ix + 1);
      const izu = Math.max(0, iz - 1);
      const izd = Math.min(nz - 1, iz + 1);
      const dzdx = (elev[iz * nx + ixr] - elev[iz * nx + ixl]) / ((ixr - ixl) * dx || dx);
      const dzdn = (elev[izd * nx + ix] - elev[izu * nx + ix]) / ((izd - izu) * dx || dx);
      const s = Math.atan(Math.sqrt(dzdx * dzdx + dzdn * dzdn));
      slope[iz * nx + ix] = (s * 180) / Math.PI;
      // 坡向：坡面朝向（下坡方向），北=0 顺时针
      const asp = (Math.atan2(dzdx, -dzdn) * 180) / Math.PI;
      aspect[iz * nx + ix] = (asp + 360) % 360;

      const h = elev[iz * nx + ix];
      if (h < minElev) minElev = h;
      if (h > maxElev) maxElev = h;
    }
  }

  // 地表类型：噪声基底 + 海拔/坡度规则 + 斑块覆盖
  const rng = mulberry32(seed ^ 0x27d4eb2f);
  const patches = site.surfaces;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const e = ix * dx - half;
      const n = iz * dx - half;
      const idx = iz * nx + ix;
      const h = elev[idx];
      const s = slope[idx];
      const v = surfNoise.fbm(e / 1800 + 5, n / 1800 - 9, 3);

      let type: SurfaceType;
      if (h < minElev + 18 && v < 0.42) {
        type = SurfaceType.Water; // 低洼汇水
      } else if (s > 28 || h > maxElev - t.relief * 0.35) {
        type = SurfaceType.Rock; // 陡坡/高海拔裸岩
      } else if (v < 0.3) type = SurfaceType.Cropland;
      else if (v < 0.52) type = SurfaceType.Grassland;
      else if (v < 0.72) type = SurfaceType.Forest;
      else if (v < 0.86) type = SurfaceType.BareSoil;
      else type = SurfaceType.Sand;

      // 斑块（椭圆，软边界用确定性抖动）
      for (const p of patches) {
        const q = ((e - p.e) / p.rx) ** 2 + ((n - p.n) / p.ry) ** 2;
        const jitter = (rng() - 0.5) * 0.12;
        if (q < 1 + jitter) {
          type = p.type;
          break;
        }
      }
      surface[idx] = type;
    }
  }

  return {
    siteId: site.id, nx, nz, dx, sizeKm,
    elev, surface, slope, aspect,
    minElev, maxElev,
  };
}

/** 地形采样：局部坐标 -> 海拔 MSL */
export function sampleElevation(grid: TerrainGrid, e: number, n: number): number {
  return sampleGrid(grid, grid.elev, e, n);
}

export function sampleSurface(grid: TerrainGrid, e: number, n: number): SurfaceType {
  const half = (grid.sizeKm * 1000) / 2;
  const fx = clamp((e + half) / grid.dx, 0, grid.nx - 1.001);
  const fz = clamp((n + half) / grid.dx, 0, grid.nz - 1.001);
  const ix = Math.round(clamp(fx, 0, grid.nx - 1));
  const iz = Math.round(clamp(fz, 0, grid.nz - 1));
  return grid.surface[iz * grid.nx + ix] as SurfaceType;
}

export function sampleGrid(grid: TerrainGrid, data: Float32Array, e: number, n: number): number {
  const half = (grid.sizeKm * 1000) / 2;
  const fx = clamp((e + half) / grid.dx, 0, grid.nx - 1.001);
  const fz = clamp((n + half) / grid.dx, 0, grid.nz - 1.001);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const tz = fz - z0;
  const x1 = Math.min(grid.nx - 1, x0 + 1);
  const z1 = Math.min(grid.nz - 1, z0 + 1);
  const a = data[z0 * grid.nx + x0];
  const b = data[z0 * grid.nx + x1];
  const c = data[z1 * grid.nx + x0];
  const d = data[z1 * grid.nx + x1];
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
}

/** 热效率网格（供热力图与触发评分复用） */
export function efficiencyGrid(grid: TerrainGrid): Float32Array {
  const out = new Float32Array(grid.nx * grid.nz);
  for (let i = 0; i < out.length; i++) {
    out[i] = thermalEfficiency(grid.surface[i] as SurfaceType);
  }
  return out;
}
