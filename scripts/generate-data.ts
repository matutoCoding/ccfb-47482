/**
 * 生成测试数据：
 *  - public/data/sites.json          10 个场地配置
 *  - public/data/tracks/<id>.igc     10 条仿真航迹
 *  - public/data/tracks/manifest.json 航迹元数据（含预报吻合度）
 *  - public/data/custom-terrain.json 外部地形导入示例
 * 运行：npm run gen
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITES } from '../src/core/sites';
import { buildForecast, type Forecast } from '../src/core/forecast';
import {
  PILOT_PROFILES, simulateFlight, statesToFixes, type PilotProfile,
} from '../src/core/simulator';
import { serializeIGC, parseIGC, detectObservedThermals, computeStats } from '../src/core/igc';
import { SiteProjection } from '../src/core/geo';
import { validateTrack } from '../src/core/validation';
import { sampleElevation } from '../src/core/terrain';
import type { FlightLog, IgcTrack, WeatherParams } from '../src/core/types';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'public', 'data');
const trackDir = join(dataDir, 'tracks');
mkdirSync(trackDir, { recursive: true });

interface Scenario {
  file: string;
  siteIndex: number;
  pilot: keyof typeof PILOT_PROFILES;
  pilotName: string;
  glider: string;
  hour: number;
  weatherOverrides?: Partial<WeatherParams>;
  /** 目标点（场地局部坐标），空数组=自由飞行 */
  targets: { e: number; n: number; name: string }[];
  maxHours: number;
}

// 10 个场景：覆盖新手迫降、老飞手越野、强风、多云、沙漠/水面抑制等
const scenarios: Scenario[] = [
  {
    file: 'track-01-linzhou-expert.igc', siteIndex: 0, pilot: 'expert',
    pilotName: '陈岭', glider: 'Ozone Enzo 3', hour: 13.5,
    targets: [
      { e: 2400, n: 1800, name: 'TP1 石板岩' },
      { e: 5200, n: -2600, name: 'TP2 合涧镇' },
    ],
    maxHours: 3.2,
  },
  {
    file: 'track-02-linzhou-novice.igc', siteIndex: 0, pilot: 'novice',
    pilotName: '王新', glider: 'Nova Aonic 2 (EN-B)', hour: 16.5,
    targets: [{ e: 3200, n: 800, name: 'TP1' }],
    maxHours: 1.4,
    // 傍晚热气流减弱，新手容易迫降
    weatherOverrides: { cloudCover: 0.4, windSpeed: 6.5 },
  },
  {
    file: 'track-03-yongji-inter.igc', siteIndex: 1, pilot: 'intermediate',
    pilotName: '李淮', glider: 'BGD Cure', hour: 12.5,
    targets: [
      { e: 2600, n: -1400, name: 'TP1 虞乡' },
      { e: 5400, n: 1600, name: 'TP2 韩阳' },
    ],
    maxHours: 2.6,
  },
  {
    file: 'track-04-jiangyin-novice.igc', siteIndex: 2, pilot: 'novice',
    pilotName: '赵晓', glider: 'Gin Atlas (EN-A)', hour: 13.0,
    targets: [{ e: 2400, n: -600, name: 'TP1' }],
    maxHours: 1.2,
    // 华东弱热气流 + 多云，典型新手找不到热
    weatherOverrides: { cloudCover: 0.62, windSpeed: 4.5, tempC: 29, dewpointC: 23 },
  },
  {
    file: 'track-05-guyuan-expert.igc', siteIndex: 3, pilot: 'expert',
    pilotName: '马朔', glider: 'Ozone Enzo 3', hour: 14.0,
    targets: [
      { e: 3600, n: -2200, name: 'TP1 六盘山' },
      { e: 6800, n: 2800, name: 'TP2 泾源' },
      { e: -2400, n: -4200, name: 'TP3 彭阳' },
    ],
    maxHours: 4.2,
  },
  {
    file: 'track-06-guyuan-inter.igc', siteIndex: 3, pilot: 'intermediate',
    pilotName: '何塬', glider: 'Phi Scala', hour: 14.0,
    targets: [{ e: 4200, n: -1800, name: 'TP1' }],
    maxHours: 2.4,
  },
  {
    file: 'track-07-dali-expert.igc', siteIndex: 4, pilot: 'expert',
    pilotName: '段苍', glider: 'BGD Cure 2', hour: 13.0,
    targets: [
      { e: 1800, n: 2600, name: 'TP1 花甸坝' },
      { e: 4800, n: -3200, name: 'TP2 洱海南' },
    ],
    maxHours: 3.0,
  },
  {
    file: 'track-08-tianshan-inter.igc', siteIndex: 5, pilot: 'intermediate',
    pilotName: '阿依登', glider: 'Niviuk Arrow', hour: 14.5,
    targets: [{ e: 4600, n: -1600, name: 'TP1 板房沟' }],
    maxHours: 2.2,
    weatherOverrides: { windSpeed: 7.5 },
  },
  {
    file: 'track-09-wuyi-novice.igc', siteIndex: 6, pilot: 'novice',
    pilotName: '林雾', glider: 'Advance Alpha (EN-A)', hour: 11.5,
    targets: [{ e: 2200, n: 600, name: 'TP1' }],
    maxHours: 1.0,
    // 上午热气流尚未充分发展 + 高湿，窗口极短
    weatherOverrides: { cloudCover: 0.68, tempC: 27, dewpointC: 22 },
  },
  {
    file: 'track-10-ordos-expert.igc', siteIndex: 7, pilot: 'expert',
    pilotName: '乌兰图', glider: 'Ozone Enzo 3', hour: 14.0,
    targets: [
      { e: 4200, n: -2600, name: 'TP1 响沙湾' },
      { e: 7200, n: 2400, name: 'TP2 伊金霍洛' },
      { e: 1200, n: 5200, name: 'TP3 乌兰镇' },
    ],
    maxHours: 4.5,
  },
];

function runScenario(sc: Scenario, index: number): FlightLog {
  const site = SITES[sc.siteIndex];
  const weather: WeatherParams = { ...site.defaultWeather, ...sc.weatherOverrides, hour: sc.hour };
  const profile: PilotProfile = { ...PILOT_PROFILES[sc.pilot], seed: 9000 + index * 137 };
  const forecast: Forecast = buildForecast(site, weather, {
    glideRatio: profile.ld, safetyMargin: 80,
  });

  const sim = simulateFlight(forecast.terrain, forecast.field, weather, site.takeoff, profile, {
    startSecOfDay: Math.round(sc.hour * 3600),
    maxDurationSec: sc.maxHours * 3600,
    targets: sc.targets,
  });

  const proj = new SiteProjection(site.lat, site.lon);
  const fixInput = statesToFixes(sim.states, (e, n) => proj.toLatLon(e, n));
  const igcText = serializeIGC({
    pilot: sc.pilotName,
    glider: sc.glider,
    date: weather.date,
    startSecOfDay: Math.round(sc.hour * 3600),
    fixes: fixInput,
  });
  writeFileSync(join(trackDir, sc.file), igcText, 'utf8');

  // 回读自己的 IGC，走真实解析管线
  const track: IgcTrack = parseIGC(igcText, sc.file);
  track.siteId = site.id;
  const observed = detectObservedThermals(track, proj);
  const stats = computeStats(track, observed);
  const local = track.fixes.map((f) => proj.toLocal(f.lat, f.lon));

  const validation = validateTrack({
    track, observed,
    terrain: forecast.terrain,
    field: forecast.field,
    weather,
    takeoff: site.takeoff,
    ld: profile.ld,
    margin: 80,
    local,
  });

  return {
    id: `log-${(index + 1).toString().padStart(2, '0')}`,
    fileName: sc.file,
    pilot: sc.pilotName,
    glider: sc.glider,
    siteId: site.id,
    date: weather.date,
    durationSec: stats.durationSec,
    maxAltMsl: Math.round(stats.maxAltMsl),
    maxGainM: Math.round(stats.maxGainM),
    distanceKm: Number(stats.distanceKm.toFixed(2)),
    triangleKm: Number(stats.triangleKm.toFixed(2)),
    thermalCount: stats.thermalCount,
    avgClimb: Number(stats.avgClimb.toFixed(2)),
    totalTrack: track.fixes,
    source: 'demo',
    createdAt: Date.UTC(2026, 11, 6) + index * 1000,
    validation,
  };
}

// ---- 主流程 ----
const logs: FlightLog[] = scenarios.map((sc, i) => runScenario(sc, i));

const manifest = logs.map((l) => ({
  id: l.id,
  fileName: l.fileName,
  pilot: l.pilot,
  glider: l.glider,
  siteId: l.siteId,
  date: l.date,
  durationSec: l.durationSec,
  maxAltMsl: l.maxAltMsl,
  maxGainM: l.maxGainM,
  distanceKm: l.distanceKm,
  triangleKm: l.triangleKm,
  thermalCount: l.thermalCount,
  avgClimb: l.avgClimb,
  source: l.source,
  validation: l.validation,
  landingReason: undefined as string | undefined,
}));
writeFileSync(join(dataDir, 'sites.json'), JSON.stringify(SITES), 'utf8');
writeFileSync(join(dataDir, 'tracks', 'manifest.json'), JSON.stringify(manifest, null, 1), 'utf8');
// 完整日志（含航迹），供日志页直接加载
writeFileSync(join(dataDir, 'demo-logs.json'), JSON.stringify(logs), 'utf8');

// ---- 自定义地形导入示例（外部 GeoJSON 风格栅格） ----
const sampleSite = SITES[0];
const custom = {
  format: 'thermal-xc-terrain-v1',
  siteId: sampleSite.id,
  nx: 25,
  nz: 25,
  dxM: (sampleSite.sizeKm * 1000) / 24,
  description: '外部测绘 DEM 导入示例（25x25 降采样栅格 + 地表编码）',
  elev: Array.from({ length: 625 }, (_, i) =>
    Math.round(480 + 500 * Math.abs(Math.sin(i * 0.31)) + 120 * Math.cos(i * 0.17))),
  surface: Array.from({ length: 625 }, (_, i) => i % 13 === 0 ? 4 : i % 5),
};
writeFileSync(join(dataDir, 'custom-terrain.json'), JSON.stringify(custom, null, 1), 'utf8');

// ---- 控制台报告 ----
console.log('=== 数据生成完成 ===');
console.log(`场地: ${SITES.length} 个 | 航迹: ${logs.length} 条`);
const scores = logs.map((l) => l.validation!.overallScore);
console.log('吻合度综合分:', scores.map((s) => s.toFixed(2)).join(', '));
console.log(`平均吻合度: ${(scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(3)}`);
console.log('触发点精度:', logs.map((l) => l.validation!.triggerPrecision.toFixed(2)).join(', '));
console.log('可达覆盖率:', logs.map((l) => l.validation!.reachableCoverage.toFixed(2)).join(', '));
console.log('落点在包线内:', logs.map((l) => (l.validation!.landingInsideEnvelope ? 'Y' : 'N')).join(' '));
const forced = logs.filter((l) => l.distanceKm < 8).length;
console.log(`短距/迫降航迹: ${forced} 条, 越野航迹: ${logs.length - forced} 条`);
void sampleElevation;
