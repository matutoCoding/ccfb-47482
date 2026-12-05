// IGC 实际航迹与热气流预报的吻合度验证
import { clamp, hypot } from './math';
import { sampleElevation } from './terrain';
import { computeReachability, glideFootprintRadius } from './glide';
import type { ThermalField } from './thermal';
import type { ObservedThermal } from './igc';
import type {
  IgcTrack, TerrainGrid, TrackValidation, WeatherParams,
} from './types';
import type { ReachabilityResult } from './glide';

export interface ValidationInput {
  track: IgcTrack;
  observed: ObservedThermal[];
  terrain: TerrainGrid;
  field: ThermalField;
  weather: WeatherParams;
  takeoff: { e: number; n: number };
  ld: number;
  margin: number;
  /** 航迹局部坐标（投影由调用方完成），与 fix 等长 */
  local: { e: number; n: number }[];
}

export interface FullValidation extends TrackValidation {
  /** 分项明细，便于 UI 展示 */
  details: {
    matchedObserved: number[];
    matchedForecast: number[];
    coveragePoints: number;
    totalPoints: number;
    landingE: number;
    landingN: number;
  };
}

const TRIGGER_MATCH_RADIUS = 1600; // 预报/实测触发点匹配半径 m（含热泡漂移与定位误差）
const FOOTPRINT_STEP = 4;          // 航迹采样步长（fix 数）

export function validateTrack(input: ValidationInput): FullValidation {
  const { track, observed, terrain, field, local, ld, margin } = input;

  // ---- 1. 触发点精度：实测热气流能否匹配到预报触发点（一对一贪心最近邻） ----
  const usedForecast = new Set<number>();
  const matchedObserved: number[] = [];
  const matchedForecast: number[] = [];
  const pairs = observed
    .map((o, oi) => {
      let best: { fi: number; d: number } | null = null;
      for (const p of field.points) {
        const d = hypot(o.e - p.e, o.n - p.n);
        if (d < TRIGGER_MATCH_RADIUS && (!best || d < best.d)) {
          best = { fi: p.id, d };
        }
      }
      return best ? { oi, fi: best.fi, d: best.d } : null;
    })
    .filter((x): x is { oi: number; fi: number; d: number } => x !== null)
    .sort((a, b) => a.d - b.d);

  for (const pair of pairs) {
    if (usedForecast.has(pair.fi)) continue;
    usedForecast.add(pair.fi);
    matchedObserved.push(pair.oi);
    matchedForecast.push(pair.fi);
  }
  const triggerPrecision = observed.length
    ? matchedObserved.length / observed.length
    : 0;

  // ---- 2. 可达覆盖率：航迹点是否位于“当时高度滑翔可达 + 附近有可达热气流”的包线内 ----
  const reach: ReachabilityResult = computeReachability(
    terrain, field, input.takeoff, ld, margin,
  );
  const reachableThermals = reach.nodes
    .map((node, idx) => ({ node, idx }))
    .filter((x) => isFinite(reach.maxAlt[x.idx]) && x.node.kind === 'thermal');

  let covered = 0;
  let sampled = 0;
  for (let k = 0; k < local.length; k += FOOTPRINT_STEP) {
    sampled++;
    const pt = local[k];
    const fix = track.fixes[k];
    const ground = sampleElevation(terrain, pt.e, pt.n);
    const agl = fix.altGps - ground;
    const radius = glideFootprintRadius(agl, ld, margin);
    // 该点须在某个可达热气流的实际滑翔圈内（半径不能被热泡直径无限放大）
    const ok = reachableThermals.some(({ node }) => {
      const d = hypot(pt.e - node.e, pt.n - node.n);
      const reach = radius + node.thermal!.diameter * 0.5;
      return d <= reach;
    });
    if (ok) covered++;
  }
  const reachableCoverage = sampled ? covered / sampled : 0;

  // ---- 3. 落点包线判定：迫降点是否仍处于可达热气流的真实滑翔圈内 ----
  const lastLocal = local[local.length - 1];
  const lastFix = track.fixes[track.fixes.length - 1];
  const landingGround = sampleElevation(terrain, lastLocal.e, lastLocal.n);
  const landingAgl = Math.max(0, lastFix.altGps - landingGround);
  const landingRadius = glideFootprintRadius(landingAgl, ld, margin);
  // 落点离地很近（已接地）时，只能靠周边热气流“理论上能续飞”才算包线内；
  // 半径收紧，不再加 2500m 宽容项
  const landingInsideEnvelope = reachableThermals.some(({ node }) =>
    hypot(lastLocal.e - node.e, lastLocal.n - node.n)
      <= landingRadius + node.thermal!.diameter * 0.5,
  ) && landingRadius > 0;

  // ---- 4. 云底高度偏差 ----
  const cbErrors: number[] = [];
  for (const oi of matchedObserved) {
    const o = observed[oi];
    const fi = matchedForecast[matchedObserved.indexOf(oi)];
    const fp = field.points.find((p) => p.id === fi);
    if (fp) cbErrors.push(Math.abs(fp.cloudbase - o.topAlt));
  }
  const cloudbaseErrorM = cbErrors.length
    ? cbErrors.reduce((a, b) => a + b, 0) / cbErrors.length
    : NaN;

  // ---- 综合分：触发 0.4 + 覆盖 0.35 + 落点 0.15 + 云底 0.1 ----
  const cloudScore = Number.isNaN(cloudbaseErrorM)
    ? triggerPrecision * 0.7
    : Math.max(0, 1 - cloudbaseErrorM / 600);
  const overallScore = clamp(
    triggerPrecision * 0.4
    + reachableCoverage * 0.35
    + (landingInsideEnvelope ? 0.15 : 0)
    + cloudScore * 0.1,
    0, 1,
  );

  return {
    triggerPrecision,
    reachableCoverage,
    landingInsideEnvelope,
    cloudbaseErrorM: Number.isNaN(cloudbaseErrorM) ? -1 : cloudbaseErrorM,
    overallScore,
    matchedThermals: matchedObserved.length,
    observedThermals: observed.length,
    details: {
      matchedObserved,
      matchedForecast,
      coveragePoints: covered,
      totalPoints: sampled,
      landingE: lastLocal.e,
      landingN: lastLocal.n,
    },
  };
}
