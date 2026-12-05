// 页面 2：气象 —— 气象参数、日照与地表受热、云底估算
import { h, clear, card, hdCanvas, makeField, numberInput, rangeInput, stat, pct, fmtM } from './ui';
import { getState, updateWeather, setGlideParams } from './state';
import { MapRenderer } from './map2d';
import { solarPosition } from '../core/solar';
import { cloudbaseAGL, cloudbaseMSL, thermalTopMsl, ambientTempAt } from '../core/atmosphere';
import { diurnalSensibleFactor } from '../core/heating';
import type { WeatherParams } from '../core/types';

export function renderWeatherPage(root: HTMLElement): void {
  clear(root);
  const s = getState();
  if (!s.forecast) return;
  const { site, weather, terrain, heating, field } = s.forecast;

  const canvas = hdCanvas(640);
  const renderer = new MapRenderer(canvas, site);
  const draw = (): void => {
    renderer.clear();
    renderer.drawSurfaces(terrain);
    // 感热通量热力图
    drawSensibleHeat(renderer, canvas);
    renderer.drawHillshade(terrain);
    renderer.drawTakeoff(site);
    renderer.drawFrame();
    renderer.drawLegend();
  };
  draw();

  const solar = solarPosition(site.lat, site.lon, weather.date, weather.hour);
  const cbAgl = cloudbaseAGL(weather);
  const cbMsl = cloudbaseMSL(terrain.minElev, weather);
  const topAvg = field.points.length
    ? field.points.reduce((a, p) => a + p.top, 0) / field.points.length
    : 0;

  const bind = (patch: (v: number) => Partial<WeatherParams>) => (v: number): void =>
    updateWeather(patch(v));

  const controls = card('气象参数',
    makeField('日期 (YYYY-MM-DD)', dateInput(weather.date, (v) => updateWeather({ date: v }))),
    makeField('本地小时', rangeInput(weather.hour, 5, 21, 0.25, bind((v) => ({ hour: v })))),
    makeField(`小时: ${weather.hour.toFixed(2)} 时`, h('span', {})),
    makeField('2m 气温 °C', numberInput(weather.tempC, 0.5, -20, 45, bind((v) => ({ tempC: v })))),
    makeField('露点 °C', numberInput(weather.dewpointC, 0.5, -30, 40, bind((v) => ({ dewpointC: v })))),
    makeField('气压 hPa', numberInput(weather.pressureHpa, 1, 800, 1050, bind((v) => ({ pressureHpa: v })))),
    makeField(`地面风速 ${weather.windSpeed.toFixed(1)} m/s`, rangeInput(weather.windSpeed, 0, 12, 0.1, bind((v) => ({ windSpeed: v })))),
    makeField(`风向 ${weather.windDirDeg.toFixed(0)}°（来风）`, rangeInput(weather.windDirDeg, 0, 359, 1, bind((v) => ({ windDirDeg: v })))),
    makeField(`环境递减率 ${weather.lapseRateKkm.toFixed(1)} K/km`, rangeInput(weather.lapseRateKkm, 4, 10, 0.1, bind((v) => ({ lapseRateKkm: v })))),
    makeField(`云量 ${pct(weather.cloudCover)}`, rangeInput(weather.cloudCover, 0, 1, 0.05, bind((v) => ({ cloudCover: v })))),
  );

  const solarCard = card('太阳位置与日照',
    h('div', { className: 'kv-list' },
      kv('太阳高度角', `${solar.elevationDeg.toFixed(1)}°`),
      kv('太阳方位角', `${solar.azimuthDeg.toFixed(1)}°（北=0）`),
      kv('天顶余弦', solar.cosZenith.toFixed(3)),
      kv('真太阳时', `${solar.solarTime.toFixed(2)} 时`),
      kv('昼夜', solar.isDay ? '白昼' : '夜间（无热气流）'),
      kv('感热日变化系数', diurnalSensibleFactor(weather.hour).toFixed(2)),
    ),
  );

  const cloudCard = card('云底与对流顶估算',
    h('div', { className: 'stats-grid' },
      stat('云底 AGL', fmtM(cbAgl)),
      stat('云底 MSL', fmtM(cbMsl)),
      stat('平均对流顶', fmtM(topAvg)),
      stat('温露差', `${(weather.tempC - weather.dewpointC).toFixed(1)} K`),
    ),
    h('p', { className: 'muted', text: `Espy 方程：云底≈125×(气温-露点)。云量 ${pct(weather.cloudCover)} 时热泡顶受夹卷压制。` }),
    h('div', { className: 'kv-list' },
      kv('起飞点地面温度', `${weather.tempC.toFixed(1)} °C`),
      kv('1500m 环境气温', `${ambientTempAt(1500, terrain.minElev, weather).toFixed(1)} °C`),
      kv('干绝热递减率', '9.8 K/km'),
    ),
  );

  const glideCard = card('滑翔参数（可达判断）',
    makeField(`滑翔比 L/D = ${s.glideRatio.toFixed(1)}`, rangeInput(s.glideRatio, 5, 12, 0.1, (v) => setGlideParams(v, s.safetyMargin))),
    makeField(`安全高度余量 ${s.safetyMargin} m`, rangeInput(s.safetyMargin, 0, 250, 10, (v) => setGlideParams(s.glideRatio, v))),
  );

  // 受热统计
  const maxH = Math.max(...heating.sensibleHeat);
  const maxA = Math.max(...heating.surfaceTempAnomaly);
  const meanH = heating.sensibleHeat.reduce((a, b) => a + b, 0) / heating.sensibleHeat.length;
  const heatCard = card('地表受热诊断',
    h('div', { className: 'stats-grid' },
      stat('峰值感热通量', `${Math.round(maxH)} W/m²`),
      stat('平均感热通量', `${Math.round(meanH)} W/m²`),
      stat('峰值地表温差', `${maxA.toFixed(1)} K`),
      stat('热气流点数', String(field.points.length)),
    ),
  );

  root.append(h('div', { className: 'layout' },
    h('div', { className: 'sidebar' }, controls, glideCard),
    h('div', { className: 'content' },
      h('div', { className: 'map-wrap' }, canvas),
      h('div', { className: 'stats-grid' },
        stat('太阳高度', `${solar.elevationDeg.toFixed(0)}°`),
        stat('云底 AGL', fmtM(cbAgl)),
        stat('平均对流顶', fmtM(topAvg), '#fb923c'),
        stat('预报热气流', String(field.points.length), '#38bdf8'),
      ),
      solarCard, cloudCard, heatCard,
    ),
  ));
}

/** 感热通量栅格热力图 */
function drawSensibleHeat(renderer: MapRenderer, canvas: HTMLCanvasElement): void {
  const s = getState().forecast!;
  const ctx = canvas.getContext('2d')!;
  const { terrain, heating } = s;
  const { nx, nz, dx } = terrain;
  const half = (terrain.sizeKm * 1000) / 2;
  const cell = dx * renderer.view.scale;
  let max = 1;
  for (const v of heating.sensibleHeat) if (v > max) max = v;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const h = heating.sensibleHeat[iz * nx + ix] / max;
      if (h < 0.05) continue;
      const [r, g, b] = heatRgb(h);
      const [x, y] = renderer.toPixel(ix * dx - half, half - iz * dx);
      ctx.fillStyle = `rgba(${r},${g},${b},${0.25 + h * 0.55})`;
      ctx.fillRect(x, y, cell + 1, cell + 1);
    }
  }
}

function heatRgb(t: number): [number, number, number] {
  const stops: [number, [number, number, number]][] = [
    [0, [40, 90, 160]],
    [0.4, [60, 170, 150]],
    [0.7, [230, 190, 70]],
    [1, [220, 70, 50]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

function dateInput(value: string, onChange: (v: string) => void): HTMLInputElement {
  const el = h('input', { type: 'date', value });
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

function kv(k: string, v: string): HTMLElement {
  return h('div', { style: 'display:contents' },
    h('span', { className: 'k', text: k }), h('span', { text: v }));
}

void thermalTopMsl;
