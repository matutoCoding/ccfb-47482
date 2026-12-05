// 滑翔与可达性：纯滑翔接地判断 + 热气流图最大可达高度传播（Bellman-Ford 松弛）
import { clamp, hypot } from './math';
import { sampleElevation } from './terrain';
import { maxGroundAlong, type ThermalField } from './thermal';
import type {
  LegResult, Route, RouteAnalysis, TerrainGrid, ThermalPoint, Waypoint,
} from './types';

export interface GlideCheck {
  /** 纯滑翔到达终点的高度 MSL */
  arrivalAlt: number;
  /** 沿途最高地面 MSL */
  maxGround: number;
  minGround: number;
  /** 需要的滑翔比 */
  requiredGlide: number;
  /** 是否安全（含安全余量且全程不接地） */
  safe: boolean;
  distance: number;
  /** 首个接地位置（0-1 比例），不接地为 null */
  touchPoint: number | null;
}

/**
 * 直线滑翔接地检查。
 * 滑翔锥：alt(s) = startAlt - s / LD，s 为已飞水平距离。
 * 逐段与地形比较，任一位置 alt(s) < ground(s)+margin 即不可达。
 */
export function checkGlide(
  terrain: TerrainGrid,
  e1: number, n1: number, startAlt: number,
  e2: number, n2: number,
  ld: number, margin: number,
): GlideCheck {
  const distance = hypot(e2 - e1, n2 - n1);
  const requiredGlide = distance / Math.max(1, startAlt - sampleElevation(terrain, e2, n2));
  const { maxGround, minGround } = maxGroundAlong(terrain, e1, n1, e2, n2);
  const arrivalAlt = startAlt - distance / ld;

  const steps = Math.max(2, Math.ceil(distance / 100));
  let touchPoint: number | null = null;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const e = e1 + (e2 - e1) * t;
    const n = n1 + (n2 - n1) * t;
    const alt = startAlt - (distance * t) / ld;
    const ground = sampleElevation(terrain, e, n);
    if (alt < ground + margin) {
      touchPoint = t;
      break;
    }
  }

  return {
    arrivalAlt, maxGround, minGround, requiredGlide,
    safe: touchPoint === null,
    distance, touchPoint,
  };
}

/** 热气流网络（含起飞点作为超级源点） */
export interface ThermalNode {
  kind: 'takeoff' | 'thermal';
  e: number;
  n: number;
  /** 进入该节点后能获得的最大高度 MSL（起飞点为起飞海拔） */
  ceiling: number;
  ground: number;
  thermal?: ThermalPoint;
}

export interface ReachabilityResult {
  nodes: ThermalNode[];
  /** nodes[i] 可达时的最大到达高度 MSL */
  maxAlt: Float64Array;
  /** 前驱节点（回溯路径） */
  predecessor: Int32Array;
  /** 热气流 id -> 节点下标 */
  thermalNodeIndex: Map<number, number>;
}

/**
 * 构建热气流图并做最大可达高度传播。
 * 边 i->j 成立：从 i 的 ceiling 以 LD 滑翔，能越过地形到达 j 的地面+余量，
 * 到达后高度重置为 j.ceiling（在热气流里重新爬满）。
 * 起飞点高度为其地面海拔（默认起飞即处于可爬升状态，ceiling=附近最佳热气流顶）。
 */
export function computeReachability(
  terrain: TerrainGrid,
  field: ThermalField,
  takeoff: { e: number; n: number },
  ld: number,
  margin: number,
  reachLimitM = 14000,
): ReachabilityResult {
  const takeoffGround = sampleElevation(terrain, takeoff.e, takeoff.n);
  // 起飞点 ceiling：取 2.5km 内最强热气流顶，没有则用地面+600m
  let bestCeiling = takeoffGround + 600;
  for (const p of field.points) {
    if (hypot(p.e - takeoff.e, p.n - takeoff.n) < 2500 && p.top > bestCeiling) {
      bestCeiling = p.top;
    }
  }

  const nodes: ThermalNode[] = [{
    kind: 'takeoff', e: takeoff.e, n: takeoff.n,
    ceiling: bestCeiling, ground: takeoffGround,
  }];
  const thermalNodeIndex = new Map<number, number>();
  field.points.forEach((p, i) => {
    thermalNodeIndex.set(p.id, i + 1);
    nodes.push({
      kind: 'thermal', e: p.e, n: p.n, ceiling: p.top,
      ground: p.elev, thermal: p,
    });
  });

  const count = nodes.length;
  const maxAlt = new Float64Array(count).fill(-Infinity);
  const predecessor = new Int32Array(count).fill(-1);
  maxAlt[0] = bestCeiling;

  // 预计算每对节点的地形安全（距离平方阈值避免全连接）
  const r2 = reachLimitM * reachLimitM;
  const edgeOk: Uint8Array[] = Array.from({ length: count }, () => new Uint8Array(count));
  for (let i = 0; i < count; i++) {
    const a = nodes[i];
    for (let j = 1; j < count; j++) {
      if (j === i) continue;
      const b = nodes[j];
      const dx = b.e - a.e;
      const dn = b.n - a.n;
      const d2 = dx * dx + dn * dn;
      if (d2 > r2) continue;
      // 从 a 的 ceiling 预飞一次：全程地形 + 余量安全才算可连
      const probe = checkGlide(terrain, a.e, a.n, a.ceiling, b.e, b.n, ld, margin);
      if (probe.safe) edgeOk[i][j] = 1;
    }
  }

  // Bellman-Ford 风格松弛：边的收益是把到达高度重置为目标 ceiling
  let changed = true;
  let guard = 0;
  while (changed && guard < count) {
    changed = false;
    guard++;
    for (let i = 0; i < count; i++) {
      if (!isFinite(maxAlt[i])) continue;
      for (let j = 1; j < count; j++) {
        if (!edgeOk[i][j] || j === i) continue;
        const b = nodes[j];
        const dx = b.e - nodes[i].e;
        const dn = b.n - nodes[i].n;
        const arrival = maxAlt[i] - Math.sqrt(dx * dx + dn * dn) / ld;
        if (arrival < b.ground + margin) continue;
        if (b.ceiling > maxAlt[j]) {
          maxAlt[j] = b.ceiling;
          predecessor[j] = i;
          changed = true;
        }
      }
    }
  }

  return { nodes, maxAlt, predecessor, thermalNodeIndex };
}

/** 回溯某节点的热气流链（用于解释“怎么到的”） */
export function tracePath(res: ReachabilityResult, nodeIndex: number): ThermalNode[] {
  const path: ThermalNode[] = [];
  let cur = nodeIndex;
  const seen = new Set<number>();
  while (cur >= 0 && !seen.has(cur)) {
    seen.add(cur);
    path.unshift(res.nodes[cur]);
    cur = res.predecessor[cur];
  }
  return path;
}

/** 单航段分析：纯滑翔 + 途中可用热气流补高 */
export function analyzeLeg(
  terrain: TerrainGrid,
  field: ThermalField,
  from: Waypoint,
  to: Waypoint,
  fromCeiling: number,
  ld: number,
  margin: number,
  legIndex: number,
): LegResult {
  const glide = checkGlide(terrain, from.e, from.n, fromCeiling, to.e, to.n, ld, margin);

  // 找航段走廊内（距直线 900m）且评分达标的热气流
  const helpers: ThermalPoint[] = [];
  const dx = to.e - from.e;
  const dn = to.n - from.n;
  const len2 = dx * dx + dn * dn;
  for (const p of field.points) {
    if (p.score < 0.36) continue;
    const px = p.e - from.e;
    const pn = p.n - from.n;
    const t = clamp((px * dx + pn * dn) / len2, 0, 1);
    const closeX = px - dx * t;
    const closeN = pn - dn * t;
    const offTrack = hypot(closeX, closeN);
    if (offTrack < 900) helpers.push(p);
  }
  helpers.sort((a, b) => b.score - a.score);

  // 贪心模拟：沿走廊依次尝试借助热气流，得到最佳到达高度
  let alt = fromCeiling;
  let e = from.e;
  let n = from.n;
  const ordered = helpers
    .map((p) => ({ p, t: ((p.e - from.e) * dx + (p.n - from.n) * dn) / len2 }))
    .filter((x) => x.t > 0.02 && x.t < 0.98)
    .sort((a, b) => a.t - b.t);

  for (const { p } of ordered) {
    const leg = checkGlide(terrain, e, n, alt, p.e, p.n, ld, margin);
    if (!leg.safe) continue;
    // 能到热气流：爬满（保守取 0.92 倍顶部，留夹卷余量）
    alt = Math.max(alt, p.top * 0.98 - 20);
    e = p.e;
    n = p.n;
  }
  const finalLeg = checkGlide(terrain, e, n, alt, to.e, to.n, ld, margin);

  return {
    fromIndex: legIndex,
    toIndex: legIndex + 1,
    distanceM: glide.distance,
    requiredGlide: glide.requiredGlide,
    minGround: glide.minGround,
    maxGround: glide.maxGround,
    startCeiling: fromCeiling,
    glideArrivalAlt: glide.arrivalAlt,
    reachable: glide.safe,
    helperThermals: helpers.slice(0, 8),
    bestArrivalAlt: finalLeg.arrivalAlt,
  };
}

/** 整条航线分析：逐段推进，每段起点高度=上段终点经热气流补高后的最佳值 */
export function analyzeRoute(
  terrain: TerrainGrid,
  field: ThermalField,
  reach: ReachabilityResult,
  route: Route,
): RouteAnalysis {
  const wps = route.waypoints;
  const legs: LegResult[] = [];
  const waypointAlts: number[] = [];
  const reachableIds: number[] = [];

  // 起飞点 ceiling
  let ceiling = reach.maxAlt[0];
  waypointAlts.push(ceiling);
  let overall = true;
  let total = 0;

  for (let i = 0; i < wps.length - 1; i++) {
    const leg = analyzeLeg(
      terrain, field, wps[i], wps[i + 1], ceiling,
      route.glideRatio, route.safetyMargin, i,
    );
    legs.push(leg);
    total += leg.distanceM;
    if (!leg.reachable) overall = false;
    // 下一段起点：能借热气流就用补高后的高度
    ceiling = Math.max(leg.glideArrivalAlt, leg.bestArrivalAlt);
    waypointAlts.push(ceiling);
  }

  // 可达域热气流
  reach.nodes.forEach((node, idx) => {
    if (node.kind === 'thermal' && isFinite(reach.maxAlt[idx])) {
      reachableIds.push(node.thermal!.id);
    }
  });

  return {
    routeId: route.id,
    legs,
    overallReachable: overall,
    finalArrivalAlt: waypointAlts[waypointAlts.length - 1],
    totalDistanceKm: total / 1000,
    reachableThermalIds: reachableIds,
    waypointAlts,
  };
}

/** 可达包线：以起飞点为中心的最大可滑翔半径（给定高度与 LD），供地图画范围圈 */
export function glideFootprintRadius(altAgl: number, ld: number, margin: number): number {
  return Math.max(0, (altAgl - margin) * ld);
}
