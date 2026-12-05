/**
 * 测试套件：核心数值/物理/管线的断言式测试
 * 运行：npm test
 */
import { mulberry32, ValueNoise2D, clamp, gaussian } from '../src/core/math';
import { solarPosition } from '../src/core/solar';
import { SiteProjection, haversineM } from '../src/core/geo';
import { cloudbaseAGL, DRY_ADIABATIC_KKM } from '../src/core/atmosphere';
import { parseIGC, serializeIGC, detectObservedThermals, computeStats } from '../src/core/igc';
import { checkGlide, analyzeRoute } from '../src/core/glide';
import { generateTerrain, sampleElevation } from '../src/core/terrain';
import { SITES } from '../src/core/sites';
import { buildForecast } from '../src/core/forecast';
import { simulateFlight, PILOT_PROFILES, statesToFixes } from '../src/core/simulator';
import { validateTrack } from '../src/core/validation';
import type { Route, WeatherParams } from '../src/core/types';

let passed = 0;
let failed = 0;
function assert(cond: boolean, name: string, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name} ${detail}`);
  }
}
function approx(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol;
}

console.log('1. 数值与确定性');
{
  const a = mulberry32(42);
  const b = mulberry32(42);
  const seq1 = Array.from({ length: 100 }, a);
  const seq2 = Array.from({ length: 100 }, b);
  assert(seq1.every((v, i) => v === seq2[i]), '同种子 PRNG 序列一致');
  const n1 = new ValueNoise2D(7);
  const n2 = new ValueNoise2D(7);
  assert(approx(n1.fbm(1.3, 2.7), n2.fbm(1.3, 2.7), 1e-12), '噪声确定性');
  assert(clamp(5, 0, 1) === 1 && gaussian(0, 1) === 1, 'clamp/gaussian 边界');
}

console.log('2. 太阳位置');
{
  // 夏至日，北回归线上真太阳正午（太阳直射点）高度角应接近 90°
  const noon = solarPosition(23.44, 120, '2026-06-21', 12.0);
  assert(noon.elevationDeg > 88, `夏至正午高度角 ${noon.elevationDeg.toFixed(1)}° 接近天顶`);
  const night = solarPosition(36, 113, '2026-06-21', 23.0);
  assert(night.cosZenith === 0 && !night.isDay, '夜间 cosZenith 钳为 0');
  const morning = solarPosition(36, 113, '2026-06-21', 8.0);
  const evening = solarPosition(36, 113, '2026-06-21', 16.0);
  assert(morning.azimuthDeg < 180 && evening.azimuthDeg > 180, '上午太阳在东、下午在西');
}

console.log('3. 地理投影与距离');
{
  const proj = new SiteProjection(36, 113);
  const ll = proj.toLatLon(1000, 0);
  const back = proj.toLocal(ll.lat, ll.lon);
  assert(approx(back.e, 1000, 0.01) && approx(back.n, 0, 0.01), '投影往返一致');
  const d = haversineM({ lat: 0, lon: 0 }, { lat: 0, lon: 1 });
  assert(approx(d, 111195, 200), '赤道 1 度经度约 111km');
}

console.log('4. 大气与云底');
{
  const w: WeatherParams = {
    date: '2026-05-18', hour: 13, tempC: 27, dewpointC: 12, pressureHpa: 1013,
    windSpeed: 4, windDirDeg: 320, lapseRateKkm: 7.4, cloudCover: 0.1,
  };
  const cb = cloudbaseAGL(w);
  assert(approx(cb, 1875, 50), `Espy 云底 125×15=${125 * 15}m，实际 ${cb.toFixed(0)}m`);
  assert(DRY_ADIABATIC_KKM === 9.8, '干绝热递减率常量');
}

console.log('5. 地形生成');
{
  const site = SITES[0];
  const t1 = generateTerrain(site);
  const t2 = generateTerrain(site);
  assert(t1.elev.every((v, i) => v === t2.elev[i]), '地形生成确定性');
  assert(t1.maxElev > t1.minElev, '地形有起伏');
  const e = sampleElevation(t1, 0, 0);
  assert(e > t1.minElev - 50 && e < t1.maxElev + 50, '地形采样在高程范围内');
  assert(t1.surface.every((s) => s <= 7), '地表编码合法');
}

console.log('6. IGC 序列化/解析往返');
{
  const fixes = [
    { tSec: 0, lat: 36.07123, lon: 113.82456, altGps: 1089, altPressure: 1077 },
    { tSec: 5, lat: 36.07201, lon: 113.82501, altGps: 1094, altPressure: 1082 },
  ];
  const text = serializeIGC({ pilot: '测试', glider: '伞', date: '2026-05-18', startSecOfDay: 48600, fixes });
  const track = parseIGC(text, 't.igc');
  assert(track.fixes.length === 2, 'B 记录数一致');
  assert(approx(track.fixes[1].lat, 36.07201, 0.0001), '纬度往返精度');
  assert(approx(track.fixes[1].lon, 113.82501, 0.0001), '经度往返精度');
  assert(track.fixes[1].altGps === 1094, 'GPS 高度往返');
  assert(track.date === '2026-05-18', '日期头解析');
}

console.log('7. 滑翔接地判断（核心可达性）');
{
  const site = SITES[0];
  const terrain = generateTerrain(site);
  const g0 = sampleElevation(terrain, 0, 0);
  // 高出发、短距离、LD 充足 -> 安全
  const ok = checkGlide(terrain, 0, 0, g0 + 1500, 2000, 0, 10, 80);
  assert(ok.safe && ok.arrivalAlt > g0, '1500m 高度滑翔 2km 安全');
  // 高度不足 -> 接地
  const bad = checkGlide(terrain, 0, 0, g0 + 150, 8000, 0, 7, 80);
  assert(!bad.safe && bad.touchPoint !== null, '150m 高度强飞 8km 判定接地');
  // 所需滑翔比随距离单调
  const near = checkGlide(terrain, 0, 0, g0 + 1000, 1000, 0, 10, 50);
  const far = checkGlide(terrain, 0, 0, g0 + 1000, 5000, 0, 10, 50);
  assert(far.requiredGlide > near.requiredGlide, '远距离所需滑翔比更大');
}

console.log('8. 热气流场与可达图');
{
  const site = SITES[0];
  const forecast = buildForecast(site, site.defaultWeather);
  assert(forecast.field.points.length > 10 && forecast.field.points.length < 120,
    `热气流点数量合理 (${forecast.field.points.length})`);
  assert(forecast.field.points.every((p) => p.top > p.elev && p.climb > 0.5),
    '热气流顶高于触发点、上升率为正');
  const reachable = Array.from(forecast.reach.maxAlt).filter((x) => isFinite(x)).length;
  assert(reachable >= 2, `可达图至少含起飞点+1 热气流 (${reachable})`);
  // 所有可达点高度不超过预报云底
  const ok = forecast.reach.nodes.every((node, i) =>
    !isFinite(forecast.reach.maxAlt[i]) || forecast.reach.maxAlt[i] <= node.ceiling + 1);
  assert(ok, '可达高度不超过节点 ceiling');
}

console.log('9. 航线分析：可达与不可达');
{
  const site = SITES[0];
  const forecast = buildForecast(site, site.defaultWeather);
  const reachableRoute: Route = {
    id: 'r1', name: '可达航线', siteId: site.id,
    waypoints: [
      { id: 'w0', name: '起飞', e: site.takeoff.e, n: site.takeoff.n },
      { id: 'w1', name: 'TP1', e: site.takeoff.e + 3000, n: site.takeoff.n + 1000 },
    ],
    glideRatio: 9, safetyMargin: 80, createdAt: 0, updatedAt: 0,
  };
  const a1 = analyzeRoute(forecast.terrain, forecast.field, forecast.reach, reachableRoute);
  assert(a1.legs.length === 1, '航段数正确');
  assert(a1.totalDistanceKm > 2.5, '航程计算正确');

  // 极端航线：一口气飞跃整个场地且 LD=2，必然不可达
  const impossible: Route = {
    id: 'r2', name: '不可达航线', siteId: site.id,
    waypoints: [
      { id: 'w0', name: '起飞', e: site.takeoff.e, n: site.takeoff.n },
      { id: 'w1', name: '远端', e: 9000, n: -9000 },
    ],
    glideRatio: 2, safetyMargin: 200, createdAt: 0, updatedAt: 0,
  };
  const a2 = analyzeRoute(forecast.terrain, forecast.field, forecast.reach, impossible);
  assert(!a2.legs[0].reachable, 'LD=2 强飞 18km 判定不可达');
}

console.log('10. 仿真与 IGC 验证吻合度（10 场景门槛）');
{
  const goodScores: number[] = [];
  const badScores: number[] = [];
  for (let si = 0; si < SITES.length; si++) {
    const site = SITES[si];
    const w = site.defaultWeather;
    const profile = si % 2 === 0 ? PILOT_PROFILES.expert : PILOT_PROFILES.intermediate;
    const forecast = buildForecast(site, w, { glideRatio: profile.ld, safetyMargin: 80 });
    const sim = simulateFlight(forecast.terrain, forecast.field, w, site.takeoff, profile, {
      startSecOfDay: Math.round(w.hour * 3600),
      maxDurationSec: 2 * 3600,
      targets: [{ e: site.takeoff.e + 4000, n: site.takeoff.n - 2000, name: '目标' }],
    });
    const proj = new SiteProjection(site.lat, site.lon);
    const fixes = statesToFixes(sim.states, (e, n) => proj.toLatLon(e, n));
    const track = parseIGC(
      serializeIGC({ pilot: 'p', glider: 'g', date: w.date, startSecOfDay: 48600, fixes }),
      'x.igc',
    );
    const observed = detectObservedThermals(track, proj);
    const stats = computeStats(track, observed);
    assert(stats.durationSec > 0 && stats.maxAltMsl > 0, `${site.name} 统计有效`);
    const local = track.fixes.map((fx) => proj.toLocal(fx.lat, fx.lon));
    const v = validateTrack({
      track, observed, terrain: forecast.terrain, field: forecast.field, weather: w,
      takeoff: site.takeoff, ld: profile.ld, margin: 80, local,
    });
    (si % 2 === 0 ? goodScores : badScores).push(v.overallScore);
  }
  const goodAvg = goodScores.reduce((a, b) => a + b, 0) / goodScores.length;
  assert(goodAvg >= 0.55, `好天平均吻合度 ≥0.55（实际 ${goodAvg.toFixed(2)}）`);
  console.log(`    好天吻合度: ${goodScores.map((s) => s.toFixed(2)).join(', ')}`);
  console.log(`    中性天吻合度: ${badScores.map((s) => s.toFixed(2)).join(', ')}`);
}

console.log('11. 弱天新手迫降场景');
{
  const site = SITES[6];
  const w: WeatherParams = { ...site.defaultWeather, hour: 11.5, cloudCover: 0.68, tempC: 27, dewpointC: 22 };
  const forecast = buildForecast(site, w, { glideRatio: 7.2, safetyMargin: 80 });
  const sim = simulateFlight(forecast.terrain, forecast.field, w, site.takeoff,
    { ...PILOT_PROFILES.novice, seed: 10096 }, {
      startSecOfDay: 41400, maxDurationSec: 3600,
      targets: [{ e: 2200, n: 600, name: 'tp' }],
    });
  const landedEarly = sim.landing.tSec < 3600;
  assert(landedEarly, `弱天新手提前迫降（${sim.landing.tSec}s）`);
}

console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
if (failed > 0) process.exit(1);
