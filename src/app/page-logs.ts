// 页面 6：飞行日志 —— IGC 导入、航迹验证、统计分析
import { h, clear, card, hdCanvas, stat, fmtKm, fmtM, fmtDuration, pct, scoreColor } from './ui';
import { getState, addLog, removeLog } from './state';
import { MapRenderer } from './map2d';
import { SiteProjection } from '../core/geo';
import { parseIGC, detectObservedThermals, computeStats } from '../core/igc';
import { validateTrack } from '../core/validation';
import { buildForecast } from '../core/forecast';
import { genId } from '../core/db';
import { sampleElevation } from '../core/terrain';
import type { FlightLog } from '../core/types';
import { toast } from './page-sites';

export function renderLogsPage(root: HTMLElement): void {
  clear(root);
  const s = getState();
  if (!s.forecast) return;
  const { site } = s.forecast;

  const canvas = hdCanvas(620);
  let selected: FlightLog | null = s.logs.find((l) => l.siteId === site.id) ?? null;

  const detail = h('div', {});
  const table = h('div', { className: 'log-detail' });

  function drawMap(): void {
    const forecast = getState().forecast!;
    const renderer = new MapRenderer(canvas, forecast.site);
    renderer.clear();
    renderer.drawSurfaces(forecast.terrain);
    renderer.drawHillshade(forecast.terrain);
    renderer.drawHeatmap(forecast.field, forecast.terrain);
    renderer.drawTakeoff(forecast.site);
    renderer.drawFrame();
    if (selected) {
      const proj = new SiteProjection(forecast.site.lat, forecast.site.lon);
      renderer.drawTrack(selected.totalTrack, proj, selected.maxAltMsl);
    }
    renderer.drawLegend();
  }

  function renderTable(): void {
    table.replaceChildren();
    const logs = s.logs.filter((l) => l.siteId === site.id);
    if (!logs.length) {
      table.append(h('p', { className: 'muted', text: '该场地暂无日志，可导入 IGC 或载入演示航迹' }));
      return;
    }
    const rows = logs.map((l) => {
      const tr = h('tr', {
        style: selected?.id === l.id ? 'background:var(--panel-2)' : 'cursor:pointer',
      });
      tr.addEventListener('click', () => { selected = l; renderDetail(); drawMap(); });
      const scoreCell = l.validation
        ? h('td', {
          text: pct(l.validation.overallScore),
          style: `color:${scoreColor(l.validation.overallScore)};font-weight:700`,
        })
        : h('td', { text: '—' });
      const delBtn = h('button', { className: 'btn danger small', text: '删除' });
      delBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await removeLog(l.id);
        if (selected?.id === l.id) selected = null;
        renderAll();
      });
      tr.append(
        h('td', { text: l.pilot }),
        h('td', { text: l.date }),
        h('td', { text: fmtDuration(l.durationSec) }),
        h('td', { text: fmtKm(l.distanceKm) }),
        h('td', { text: fmtM(l.maxAltMsl) }),
        h('td', { text: String(l.thermalCount) }),
        scoreCell,
        h('td', {}, delBtn),
      );
      return tr;
    });
    table.append(
      h('table', { className: 'data' },
        h('thead', {}, h('tr', {},
          h('th', { text: '飞行员' }), h('th', { text: '日期' }),
          h('th', { text: '时长' }), h('th', { text: '航程' }),
          h('th', { text: '最高' }), h('th', { text: '热气流' }),
          h('th', { text: '吻合度' }), h('th', { text: '' }))),
        h('tbody', {}, ...rows),
      ),
    );
  }

  function renderDetail(): void {
    detail.replaceChildren();
    if (!selected) {
      detail.append(h('p', { className: 'muted', text: '选择左侧日志查看验证详情' }));
      return;
    }
    const l = selected;
    const v = l.validation;
    const rows: [string, string][] = [
      ['伞具', l.glider],
      ['文件', l.fileName],
      ['数据来源', l.source === 'demo' ? '内置演示航迹' : 'IGC 导入'],
      ['最大爬升', fmtM(l.maxGainM)],
      ['三角距离', fmtKm(l.triangleKm)],
      ['平均盘升', `${l.avgClimb.toFixed(2)} m/s`],
      ['识别热气流', String(l.thermalCount)],
    ];
    detail.append(
      h('div', { className: 'stats-grid' },
        stat('时长', fmtDuration(l.durationSec)),
        stat('航程', fmtKm(l.distanceKm)),
        stat('最大高度', fmtM(l.maxAltMsl)),
        stat('热气流数', String(l.thermalCount)),
      ),
      h('div', { className: 'kv-list', style: 'margin-top:12px' },
        ...rows.flatMap(([k, val]) => [
          h('span', { className: 'k', text: k }), h('span', { text: val }),
        ]),
      ),
    );
    if (v) {
      const items: [string, number, string][] = [
        ['触发点精度', v.triggerPrecision, pct(v.triggerPrecision)],
        ['可达覆盖率', v.reachableCoverage, pct(v.reachableCoverage)],
        ['落点包线', v.landingInsideEnvelope ? 1 : 0, v.landingInsideEnvelope ? '在包线内' : '包线外迫降'],
        ['云底偏差', v.cloudbaseErrorM >= 0 ? 1 - Math.min(1, v.cloudbaseErrorM / 600) : 0,
          v.cloudbaseErrorM >= 0 ? fmtM(v.cloudbaseErrorM) : '无匹配'],
      ];
      detail.append(
        h('h4', { style: 'margin:16px 0 8px;color:var(--accent)', text: '预报吻合度验证' }),
        h('div', {
          className: 'stat',
          style: `margin-bottom:12px;border:1px solid ${scoreColor(v.overallScore)}`,
        },
          h('div', { className: 'stat-value', text: pct(v.overallScore), style: `color:${scoreColor(v.overallScore)}` }),
          h('div', { className: 'stat-label', text: '综合吻合度' }),
        ),
        ...items.map(([label, val, display]) => h('div', { style: 'margin-bottom:8px' },
          h('div', { className: 'row between', style: 'margin-bottom:3px' },
            h('span', { className: 'muted', text: label }),
            h('span', { text: display, style: `color:${scoreColor(val)}` })),
          h('div', { className: 'progress' }, h('div', { style: `width:${pct(val)};background:${scoreColor(val)}` })),
        )),
        h('p', {
          className: 'muted',
          style: 'margin-top:10px',
          text: `实测盘升 ${v.observedThermals} 段，匹配预报触发点 ${v.matchedThermals} 个；匹配半径 1600m。`,
        }),
      );
    }
  }

  // IGC 导入
  const fileInput = h('input', { type: 'file', accept: '.igc', multiple: true });
  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files ?? []);
    for (const file of files) {
      try {
        await importIgcFile(file);
      } catch (err) {
        toast(`${file.name} 导入失败：${(err as Error).message}`, true);
      }
    }
    renderAll();
  });

  async function importIgcFile(file: File): Promise<void> {
    const text = await file.text();
    const track = parseIGC(text, file.name);
    if (track.fixes.length < 10) throw new Error('有效 B 记录不足 10 条');
    const proj = new SiteProjection(site.lat, site.lon);
    const observed = detectObservedThermals(track, proj);
    const stats = computeStats(track, observed);

    // 用该场地当前气象构建预报做验证（IGC 无气象记录时的合理近似）
    const weather = getState().weather;
    const forecast = buildForecast(site, weather, {
      glideRatio: getState().glideRatio,
      safetyMargin: getState().safetyMargin,
    });
    const local = track.fixes.map((fx) => proj.toLocal(fx.lat, fx.lon));
    const validation = validateTrack({
      track, observed, terrain: forecast.terrain, field: forecast.field, weather,
      takeoff: site.takeoff, ld: getState().glideRatio, margin: getState().safetyMargin, local,
    });

    const log: FlightLog = {
      id: genId('log'),
      fileName: file.name,
      pilot: track.pilot,
      glider: track.glider,
      siteId: site.id,
      date: track.date,
      durationSec: stats.durationSec,
      maxAltMsl: Math.round(stats.maxAltMsl),
      maxGainM: Math.round(stats.maxGainM),
      distanceKm: Number(stats.distanceKm.toFixed(2)),
      triangleKm: Number(stats.triangleKm.toFixed(2)),
      thermalCount: stats.thermalCount,
      avgClimb: Number(stats.avgClimb.toFixed(2)),
      totalTrack: track.fixes,
      source: 'imported',
      createdAt: Date.now(),
      validation,
    };
    await addLog(log);
    selected = log;
    toast(`已导入 ${file.name}，吻合度 ${pct(validation.overallScore)}`);
  }

  function renderAll(): void {
    renderTable();
    renderDetail();
    drawMap();
  }

  // 演示航迹载入（从 public 数据灌入 IndexedDB）
  const loadDemoBtn = h('button', {
    className: 'btn ghost', text: '载入 10 条演示航迹到日志库',
    onClick: async () => {
      const existing = new Set(getState().logs.map((l) => l.fileName));
      const demo = await fetch('./data/demo-logs.json').then((r) => r.json()) as FlightLog[];
      let n = 0;
      for (const l of demo) {
        if (existing.has(l.fileName)) continue;
        await addLog(l);
        n++;
      }
      toast(n ? `已载入 ${n} 条演示航迹` : '演示航迹已全部载入');
      renderAll();
    },
  });

  root.append(h('div', { className: 'layout' },
    h('div', { className: 'sidebar' },
      card('IGC 导入',
        h('p', { className: 'muted', text: '选择一个或多个 .igc 文件，自动解析航迹、识别热气流并与当前预报对比验证。' }),
        fileInput,
        loadDemoBtn,
      ),
      card('日志列表', table),
    ),
    h('div', { className: 'content' },
      h('div', { className: 'map-wrap' }, canvas),
      card('航次详情与验证', detail),
    ),
  ));

  renderAll();
  void sampleElevation;
}
