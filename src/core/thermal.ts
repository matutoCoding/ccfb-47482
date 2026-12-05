// 热气流模型：触发点识别、上升率/直径/云底/风偏，热泡时空演化
import { clamp, mulberry32, gaussian, dist2 } from './math';
import { thermalEfficiency } from './surfaces';
import { thermalTopMsl, cloudbaseMSL } from './atmosphere';
import { sampleElevation } from './terrain';
import type {
  HeatingGrid, SiteConfig, TerrainGrid, ThermalPoint, WeatherParams,
} from './types';
import { SurfaceType } from './types';

export interface ThermalField {
  points: ThermalPoint[];
  /** 触发评分网格（热力图直接渲染） */
  scoreGrid: Float32Array;
  /** 上升率网格（地面触发强度 m/s） */
  climbGrid: Float32Array;
}

/** 风向（来风角度）-> 去向单位向量 */
export function windVector(w: WeatherParams): { de: number; dn: number } {
  const rad = (w.windDirDeg * Math.PI) / 180;
  return { de: Math.sin(rad), dn: Math.cos(rad) };
}

/**
 * 计算全网格触发评分与上升率，并通过非极大值抑制提取热气流点。
 * 评分构成：感热温差(0.42) + 地表热效率(0.18) + 向阳坡加成(0.15)
 *          + 局地辐合(0.15) + 坡度约束(0.10)
 */
export function computeThermalField(
  site: SiteConfig,
  terrain: TerrainGrid,
  heating: HeatingGrid,
  weather: WeatherParams,
): ThermalField {
  const { nx, nz } = terrain;
  const n = nx * nz;
  const scoreGrid = new Float32Array(n);
  const climbGrid = new Float32Array(n);
  const wind = windVector(weather);

  // 第一遍：评分 + 上升率
  for (let iz = 1; iz < nz - 1; iz++) {
    for (let ix = 1; ix < nx - 1; ix++) {
      const idx = iz * nx + ix;
      const type = terrain.surface[idx] as SurfaceType;
      const anomaly = heating.surfaceTempAnomaly[idx];
      if (anomaly <= 0.2) continue; // 稳定层结/水面/夜间不触发

      const eff = thermalEfficiency(type);

      // 向阳坡：入射角余弦
      const sunBoost = clamp(heating.cosIncidence[idx] * 1.25 - 0.15, 0, 1);

      // 局地辐合：感热通量高于邻域均值（暖空气汇聚上升）
      const hC = heating.sensibleHeat[idx];
      const hNeighbors =
        heating.sensibleHeat[idx - 1] + heating.sensibleHeat[idx + 1]
        + heating.sensibleHeat[idx - nx] + heating.sensibleHeat[idx + nx];
      const convergence = clamp((hC / (hNeighbors / 4 + 1) - 1) * 2.2 + 0.5, 0, 1.2);

      // 坡度约束：热气流偏好缓坡-中坡，陡崖乱流、平地汇聚弱
      const s = terrain.slope[idx];
      const slopeScore = Math.exp(-((s - 12) ** 2) / (2 * 14 ** 2));

      const score = clamp(
        Math.pow(clamp(anomaly / 6, 0, 1.2), 1.1) * 0.42
        + clamp(eff - 0.4, 0, 0.8) * 0.18 / 0.8
        + sunBoost * 0.15
        + clamp(convergence, 0, 1) * 0.15
        + slopeScore * 0.10,
        0, 1,
      );
      scoreGrid[idx] = score;

      // 上升率：浮力理论 w ~ (g/θv·H·zi/ρcp)^(1/3)，用经验标定到 0.4-5.2 m/s
      const zi = Math.max(400, thermalTopMsl(terrain.elev[idx], weather) - terrain.elev[idx]);
      const rho = 1.225 * Math.exp(-terrain.elev[idx] / 9000);
      const buoyancy = Math.cbrt((9.81 / 288) * (hC * zi) / (rho * 1005));
      let climb = buoyancy * 1.05 * eff * (0.55 + 0.9 * score);
      // 风切过强会撕裂热泡
      climb *= clamp(1.15 - 0.045 * weather.windSpeed, 0.45, 1.1);
      climbGrid[idx] = clamp(climb, 0, 5.2);
    }
  }

  // 第二遍：非极大值抑制提取触发点（抑制半径约 1800m，按分数贪心选取）
  const suppressM = 1800;
  const r = Math.max(1, Math.round(suppressM / terrain.dx));
  const rng = mulberry32(site.seed ^ 0x7f4a7c15);
  const points: ThermalPoint[] = [];
  let id = 0;
  const suppressed = new Uint8Array(n);

  // 按评分降序遍历，选中一个就抑制邻域；再做最小间距二次过滤
  const order = Array.from(scoreGrid.keys())
    .filter((idx) => scoreGrid[idx] >= 0.45)
    .sort((a, b) => scoreGrid[b] - scoreGrid[a]);

  const half = (terrain.sizeKm * 1000) / 2;
  const minSpacing2 = 1500 * 1500;
  for (const idx of order) {
    if (suppressed[idx]) continue;
    const ix = idx % nx;
    const iz = Math.floor(idx / nx);
    if (ix < r || ix >= nx - r || iz < r || iz >= nz - r) continue;

    const sc = scoreGrid[idx];
    const e = ix * terrain.dx - half;
    const nn = iz * terrain.dx - half;

    // 二次最小间距过滤（抑制窗口受网格限制时兜底）
    let tooClose = false;
    for (const q of points) {
      const dx = q.e - e;
      const dz = q.n - nn;
      if (dx * dx + dz * dz < minSpacing2) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const elev = terrain.elev[idx];
    const cb = cloudbaseMSL(elev, weather);
    const top = thermalTopMsl(elev, weather);
    const depth = top - elev;

    // 风偏：热泡柱随高度倾斜，平均风速取地面 0.7 倍
    const meanWind = weather.windSpeed * 0.7;
    const transit = depth / Math.max(1, climbGrid[idx]);
    const driftDist = meanWind * transit;
    const driftE = wind.de * driftDist;
    const driftN = wind.dn * driftDist;

    // 直径：边界层经验 0.25·zi^0.5，加入确定性抖动
    const diameter = clamp(0.32 * Math.sqrt(depth) * (0.9 + rng() * 0.5), 280, 1100);

    points.push({
      id: id++, e, n: nn, elev,
      climb: climbGrid[idx],
      diameter,
      cloudbase: cb,
      top,
      score: sc,
      ix, iz,
      driftE, driftN,
    });

    // 抑制邻域
    const z0 = Math.max(0, iz - r);
    const z1 = Math.min(nz - 1, iz + r);
    const x0 = Math.max(0, ix - r);
    const x1 = Math.min(nx - 1, ix + r);
    for (let zz = z0; zz <= z1; zz++) {
      for (let xx = x0; xx <= x1; xx++) {
        suppressed[zz * nx + xx] = 1;
      }
    }
  }

  points.sort((a, b) => b.score - a.score);
  return { points, scoreGrid, climbGrid };
}

/**
 * 热泡在某高度的上升率（随高度先增后减，近地面有起步段、云顶附近夹卷衰减）。
 * @param altMsl 查询高度
 */
export function climbAtAltitude(p: ThermalPoint, altMsl: number): number {
  const depth = p.top - p.elev;
  const f = clamp((altMsl - p.elev) / depth, 0, 1);
  // 地面起步 0.45 倍，30% 高度达峰值，顶部平滑衰减到 0.1
  const ramp = 0.45 + 0.55 * clamp(f / 0.25, 0, 1);
  const decay = 1 - 0.9 * smooth(f, 0.78, 1);
  return p.climb * ramp * decay;
}

function smooth(x: number, edge0: number, edge1: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 查询位置 (e,n) 在高度 altMsl 处受到的合成上升率（所有热泡高斯核叠加）。
 * 考虑热泡柱随风倾斜：同高度的水平中心按高度比例偏移。
 */
export function verticalVelocityAt(
  field: ThermalField,
  e: number, n: number, altMsl: number,
): number {
  let w = 0;
  for (const p of field.points) {
    if (altMsl < p.elev - 30 || altMsl > p.top) continue;
    const f = clamp((altMsl - p.elev) / (p.top - p.elev), 0, 1);
    // 漂移随高度二次增长：热泡在近地面近乎垂直，到顶部才充分倾斜
    const driftScale = f * f;
    const ce = p.e + p.driftE * driftScale;
    const cn = p.n + p.driftN * driftScale;
    const radius = p.diameter * 0.5 * (1 + 0.5 * f); // 向上略变宽
    const d2 = dist2(e, n, ce, cn);
    const d = Math.sqrt(d2);
    // 紧支撑核：半径内 0.55-1.0 倍升力，半径外快速衰减，外围弱补偿下沉
    const q = d / radius;
    let core: number;
    if (q <= 1) {
      core = 0.55 + 0.45 * (1 - q * q); // 中心 1.0，边缘 0.55
    } else if (q <= 2) {
      core = 0.55 * Math.exp(-((q - 1) ** 2) / 0.18);
    } else {
      core = 0;
    }
    const ring = q > 1.4 && q < 2.6 ? -0.1 * p.climb * gaussian(d, radius * 2.1) : 0;
    w += climbAtAltitude(p, altMsl) * core + ring;
  }
  return w;
}

/** 热泡生命周期（分钟），强度越大周期越长 */
export function bubblePeriodMin(p: ThermalPoint): number {
  return clamp(8 + p.score * 14, 8, 22);
}

/** 时间 tSec 时该热泡的活跃系数（热泡一串一串地脱离地面）。
 *  相位按 id 错开，并反相使每个热泡在 t=0 附近都有一个成熟泡（便于仿真与回放）。 */
export function bubbleActivity(p: ThermalPoint, tSec: number): number {
  const period = bubblePeriodMin(p) * 60;
  // 反相半周期：保证 t=0 时每个热泡都有成熟泡，随后按 id 错开周期
  const phase = ((((tSec + p.id * 47) % period) / period) + 0.5) % 1;
  // 形成-上升-消散的脉冲；保留 0.35 底值表示持续的弱升力
  return 0.35 + 0.65 * clamp(Math.sin(phase * Math.PI) ** 1.4, 0, 1);
}

/** 沿直线段采样最高地形（含安全余量），用于滑翔接地判断 */
export function maxGroundAlong(
  terrain: TerrainGrid,
  e1: number, n1: number, e2: number, n2: number,
  stepM = 120,
): { maxGround: number; minGround: number } {
  const d = Math.hypot(e2 - e1, n2 - n1);
  const steps = Math.max(1, Math.ceil(d / stepM));
  let maxGround = -Infinity;
  let minGround = Infinity;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const e = e1 + (e2 - e1) * t;
    const n = n1 + (n2 - n1) * t;
    const g = sampleElevation(terrain, e, n);
    if (g > maxGround) maxGround = g;
    if (g < minGround) minGround = g;
  }
  return { maxGround, minGround };
}
