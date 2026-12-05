// 飞行模拟器：基于同一热气流场做决策仿真，用于生成测试 IGC 与三维回放
import { clamp, hypot, mulberry32 } from './math';
import { sampleElevation } from './terrain';
import { verticalVelocityAt, bubbleActivity, windVector, type ThermalField } from './thermal';
import type { TerrainGrid, ThermalPoint, WeatherParams } from './types';

export interface PilotProfile {
  name: string;
  /** 技能 0-1：影响找热半径、决策与爬升效率 */
  skill: number;
  /** 滑翔比 */
  ld: number;
  /** 真空速 m/s */
  airspeed: number;
  /** 触发寻找热气流的离地高度阈值 m */
  thermalSearchAgl: number;
  /** 停止盘升高出云底的比例余量 */
  leaveTopMargin: number;
  /** 盘升效率（实际获得预报上升率的比例） */
  climbEfficiency: number;
  /** 随机决策种子 */
  seed: number;
}

export interface FlightPlanTarget {
  e: number;
  n: number;
  name: string;
}

export interface SimConfig {
  startSecOfDay: number;
  maxDurationSec: number;
  /** 计划航点（最后一个为目标），可为空（留空则纯自由飞行） */
  targets: FlightPlanTarget[];
}

export interface SimState {
  tSec: number;
  e: number;
  n: number;
  alt: number;
  mode: 'glide' | 'thermal';
  currentThermal: ThermalPoint | null;
  circlingGain: number;
  targetIndex: number;
  landed: boolean;
  reason: string;
}

export interface SimResult {
  states: SimState[];
  landing: { e: number; n: number; alt: number; tSec: number };
  reachedTargets: boolean[];
}

export const PILOT_PROFILES: Record<'novice' | 'intermediate' | 'expert', PilotProfile> = {
  novice: {
    name: '新手', skill: 0.35, ld: 7.2, airspeed: 9.5,
    thermalSearchAgl: 350, leaveTopMargin: 180, climbEfficiency: 0.72, seed: 101,
  },
  intermediate: {
    name: '进阶', skill: 0.65, ld: 8.8, airspeed: 10.5,
    thermalSearchAgl: 550, leaveTopMargin: 110, climbEfficiency: 0.85, seed: 202,
  },
  expert: {
    name: '老飞手', skill: 0.92, ld: 10.2, airspeed: 11.5,
    thermalSearchAgl: 800, leaveTopMargin: 60, climbEfficiency: 0.95, seed: 303,
  },
};

/**
 * 决策仿真。时间步 5s：
 *  - glide：朝当前目标飞行，低于搜索高度时在感知半径内找最强可达热气流
 *  - thermal：在热泡中盘升（垂直速度取预报场 × 效率 × 活动系数），到顶或减弱后离开
 */
export function simulateFlight(
  terrain: TerrainGrid,
  field: ThermalField,
  weather: WeatherParams,
  takeoff: { e: number; n: number },
  profile: PilotProfile,
  config: SimConfig,
): SimResult {
  const dt = 5;
  const rng = mulberry32(profile.seed ^ Math.floor(config.startSecOfDay * 7));
  const wind = windVector(weather);
  const startAlt = sampleElevation(terrain, takeoff.e, takeoff.n) + 220;

  const state: SimState = {
    tSec: 0, e: takeoff.e, n: takeoff.n, alt: startAlt,
    mode: 'glide', currentThermal: null, circlingGain: 0,
    targetIndex: 0, landed: false, reason: '',
  };
  const states: SimState[] = [snapshot(state)];
  const reached = config.targets.map(() => false);

  const perceptionRadius = 900 + profile.skill * 1700;
  const sinkRate = profile.airspeed / profile.ld;
  let stuck = 0;
  let searchCooldown = 0;

  while (!state.landed && state.tSec < config.maxDurationSec) {
    state.tSec += dt;
    const ground = sampleElevation(terrain, state.e, state.n);
    const agl = state.alt - ground;
    searchCooldown = Math.max(0, searchCooldown - dt);

    if (state.mode === 'thermal' && state.currentThermal) {
      const p = state.currentThermal;
      const probeAlt = clamp(state.alt, p.elev, p.top - 5);
      const ff = clamp((probeAlt - p.elev) / Math.max(1, p.top - p.elev), 0, 1);
      const activity = bubbleActivity(p, state.tSec);

      // 盘升位置：保持在热泡核内，围绕随风倾斜的中心做确定性环绕
      // （技能越低环绕半径越大、越靠近核边缘）
      const centerE = p.e + p.driftE * ff * ff;
      const centerN = p.n + p.driftN * ff * ff;
      const orbitR = p.diameter * 0.28 * (1.35 - profile.skill * 0.7)
        + Math.sin(state.tSec / 17 + p.id) * p.diameter * 0.08;
      const ang = state.tSec / (22 - profile.skill * 9) + p.id;
      state.e = centerE + Math.cos(ang) * orbitR;
      state.n = centerN + Math.sin(ang) * orbitR;

      const w = verticalVelocityAt(field, state.e, state.n, probeAlt)
        * profile.climbEfficiency * (0.35 + 0.65 * activity);
      const net = w - sinkRate * 0.22;
      state.alt += net * dt;
      state.circlingGain += Math.max(0, net * dt);

      const reachedTop = state.alt >= p.top - profile.leaveTopMargin - 40;
      const weakHigh = state.circlingGain > 250 && w < 0.6;
      const dead = w < 0.2 && state.circlingGain < 25;
      if (reachedTop || weakHigh || dead || state.circlingGain > 1600) {
        state.mode = 'glide';
        state.currentThermal = null;
        state.circlingGain = 0;
        searchCooldown = 75;
      }
    } else {
      let target = config.targets[state.targetIndex];
      if (target && hypot(state.e - target.e, target.n - state.n) < 350) {
        reached[state.targetIndex] = true;
        state.targetIndex = Math.min(config.targets.length - 1, state.targetIndex + 1);
        target = config.targets[state.targetIndex];
      }

      // 低高度应急：越接近地面感知半径越大（老飞手靠经验、新手靠运气扩大搜索）
      const desperate = clamp(1 - agl / profile.thermalSearchAgl, 0, 1);
      const dynamicRadius = perceptionRadius * (1 + desperate * 1.1);
      const needThermal = (searchCooldown === 0 || desperate > 0.75) && (
        agl < profile.thermalSearchAgl
        || rng() < 0.10 + profile.skill * 0.16
      );
      let chosen: ThermalPoint | null = null;
      if (needThermal) {
        chosen = pickThermal(field, state, dynamicRadius, profile, rng, target ?? undefined);
      }

      let entered = false;
      if (chosen) {
        const d = hypot(chosen.e - state.e, chosen.n - state.n);
        const arrival = state.alt - d / profile.ld;
        const gTarget = sampleElevation(terrain, chosen.e, chosen.n);
        // 进场高度必须落在热泡有效层内
        if (arrival > gTarget + 60 && arrival < chosen.top - 40) {
          state.mode = 'thermal';
          state.currentThermal = chosen;
          state.circlingGain = 0;
          const err = (1 - profile.skill) * chosen.diameter * 0.7;
          state.e = chosen.e + (rng() - 0.5) * err;
          state.n = chosen.n + (rng() - 0.5) * err;
          state.alt = arrival;
          entered = true;
        }
      }

      if (!entered) {
        let de: number, dn: number;
        if (target) {
          const d = hypot(target.e - state.e, target.n - state.n) || 1;
          de = (target.e - state.e) / d;
          dn = (target.n - state.n) / d;
        } else {
          de = wind.de;
          dn = wind.dn;
        }
        const windDrift = weather.windSpeed * 0.55;
        state.e += (de * profile.airspeed + wind.de * windDrift) * dt;
        state.n += (dn * profile.airspeed + wind.dn * windDrift) * dt;
        const wEnv = verticalVelocityAt(field, state.e, state.n, clamp(state.alt, 0, 9000));
        state.alt += (wEnv * 0.3 - sinkRate) * dt;
      }
    }

    // 边界与接地
    const half = (terrain.sizeKm * 1000) / 2 - 200;
    if (Math.abs(state.e) > half || Math.abs(state.n) > half) {
      state.landed = true;
      state.reason = '飞出场地边界';
    }
    const gNow = sampleElevation(terrain, state.e, state.n);
    if (state.alt <= gNow + 5) {
      state.alt = gNow;
      state.landed = true;
      state.reason = agl < profile.thermalSearchAgl ? '找不到热气流迫降' : '正常降落';
    }

    stuck = state.mode === 'glide' && agl < 180 ? stuck + 1 : 0;
    if (stuck > 24) {
      state.landed = true;
      state.reason = '找不到热气流迫降';
    }

    states.push(snapshot(state));
  }

  if (!state.reason) state.reason = '达到仿真时长';

  return {
    states,
    landing: { e: state.e, n: state.n, alt: state.alt, tSec: state.tSec },
    reachedTargets: reached,
  };
}

function snapshot(s: SimState): SimState {
  return { ...s };
}

/** 在感知半径内挑一个可达且评分高的热气流；技能越低越容易选错。
 *  有目标航点时，优先选择前进方向上的热气流。 */
function pickThermal(
  field: ThermalField,
  state: SimState,
  radius: number,
  profile: PilotProfile,
  rng: () => number,
  target?: FlightPlanTarget,
): ThermalPoint | null {
  const candidates: { p: ThermalPoint; d: number; value: number }[] = [];
  let tde = 0;
  let tdn = 0;
  if (target) {
    const dd = hypot(target.e - state.e, target.n - state.n) || 1;
    tde = (target.e - state.e) / dd;
    tdn = (target.n - state.n) / dd;
  }
  for (const p of field.points) {
    const d = hypot(p.e - state.e, p.n - state.n);
    if (d > radius) continue;
    const arrival = state.alt - d / profile.ld;
    if (arrival < p.elev + 40) continue;
    const noise = (rng() - 0.5) * (1.2 - profile.skill) * 0.5;
    const heading = target ? ((p.e - state.e) * tde + (p.n - state.n) * tdn) / (d || 1) : 0;
    const value = p.score * (1 + noise) - d / radius * 0.25
      + Math.max(0, heading) * 0.3 * profile.skill;
    candidates.push({ p, d, value });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.value - a.value);
  const pick = rng() > 0.75 - profile.skill * 0.5 ? 0 : Math.min(1, candidates.length - 1);
  return candidates[pick].p;
}

/** 仿真状态 -> IGC fix（经纬度由投影反算） */
export function statesToFixes(
  states: SimState[],
  toLatLon: (e: number, n: number) => { lat: number; lon: number },
): { tSec: number; lat: number; lon: number; altGps: number; altPressure: number }[] {
  return states.map((s) => {
    const ll = toLatLon(s.e, s.n);
    return {
      tSec: s.tSec,
      lat: ll.lat,
      lon: ll.lon,
      altGps: Math.round(s.alt),
      altPressure: Math.round(s.alt - 12 + Math.sin(s.tSec / 90) * 4),
    };
  });
}
