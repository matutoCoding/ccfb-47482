// 页面 3：热力图 —— 热气流强度/触发点分布、可达域、单点详情
import { h, clear, card, hdCanvas, stat, fmtM, scoreColor, pct } from './ui';
import { getState } from './state';
import { MapRenderer, thermalAt } from './map2d';
import { sampleElevation } from '../core/terrain';
import type { ThermalPoint } from '../core/types';

export function renderThermalPage(root: HTMLElement): void {
  clear(root);
  const s = getState();
  if (!s.forecast) return;
  const { site, terrain, field, reach } = s.forecast;

  const canvas = hdCanvas(660);
  const renderer = new MapRenderer(canvas, site);
  const reachableIds = new Set(
    reach.nodes
      .map((node, idx) => ({ node, idx }))
      .filter((x) => isFinite(reach.maxAlt[x.idx]) && x.node.kind === 'thermal')
      .map((x) => x.node.thermal!.id),
  );

  let showHeatmap = true;
  let showPoints = true;
  let showReachable = true;
  let showCloudbase = false;
  let selected: ThermalPoint | null = null;

  const detail = h('div', { className: 'kv-list' });

  function renderDetail(): void {
    detail.replaceChildren();
    if (!selected) {
      detail.append(h('span', { className: 'muted', text: '点击地图上的热气流圆圈查看详情' }));
      return;
    }
    const p = selected;
    const rows: [string, string, string?][] = [
      ['编号', `#${p.id}`],
      ['位置', `E ${p.e.toFixed(0)} / N ${p.n.toFixed(0)} m`],
      ['触发海拔', fmtM(p.elev)],
      ['核心上升率', `${p.climb.toFixed(2)} m/s`, p.climb > 2.5 ? '#4ade80' : '#facc15'],
      ['热泡直径', fmtM(p.diameter)],
      ['云底高度', fmtM(p.cloudbase)],
      ['对流顶', fmtM(p.top)],
      ['触发评分', p.score.toFixed(2), scoreColor(p.score)],
      ['风偏（顶）', `E ${p.driftE.toFixed(0)} / N ${p.driftN.toFixed(0)} m`],
      ['可达性', reachableIds.has(p.id) ? '从起飞点可达' : '不可达', reachableIds.has(p.id) ? '#4ade80' : '#f87171'],
    ];
    for (const [k, v, tone] of rows) {
      detail.append(
        h('span', { className: 'k', text: k }),
        h('span', tone
          ? { text: v, style: `color:${tone};font-weight:600` }
          : { text: v }),
      );
    }
  }

  function draw(): void {
    renderer.clear();
    renderer.drawSurfaces(terrain);
    if (showHeatmap) renderer.drawHeatmap(field, terrain);
    renderer.drawHillshade(terrain);
    if (showPoints) {
      renderer.drawThermalPoints(field, {
        showHeatmap, showPoints, showReachable, reachableIds, showCloudbase,
      });
    }
    renderer.drawTakeoff(site);
    renderer.drawFrame();
    renderer.drawLegend();
    if (selected) {
      const [x, y] = renderer.toPixel(selected.e, selected.n);
      const ctx = canvas.getContext('2d')!;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  draw();
  renderDetail();

  canvas.addEventListener('click', (ev) => {
    const rect = canvas.getBoundingClientRect();
    const dpr = canvas.width / rect.width;
    const px = (ev.clientX - rect.left) * dpr;
    const py = (ev.clientY - rect.top) * dpr;
    const local = renderer.toLocal(px, py);
    const found = thermalAt(field, local.e, local.n, 700);
    selected = found;
    renderDetail();
    draw();
  });

  const toggle = (label: string, initial: boolean, onChange: (v: boolean) => void): HTMLElement => {
    const input = h('input', { type: 'checkbox' });
    input.checked = initial;
    input.addEventListener('change', () => onChange(input.checked));
    return h('label', { className: 'row', style: 'gap:6px;cursor:pointer' }, input, h('span', { text: label }));
  };

  const sorted = [...field.points].sort((a, b) => b.score - a.score);
  const topRows = sorted.slice(0, 20).map((p) => {
    const reachable = reachableIds.has(p.id);
    const tr = h('tr', { style: 'cursor:pointer' });
    tr.addEventListener('click', () => { selected = p; renderDetail(); draw(); });
    tr.append(
      h('td', { text: String(p.id) }),
      h('td', { text: p.climb.toFixed(1) }),
      h('td', { text: String(Math.round(p.cloudbase)) }),
      h('td', { text: p.score.toFixed(2), style: `color:${scoreColor(p.score)}` }),
      h('td', {
        text: reachable ? '✓' : '—',
        className: reachable ? 'good' : 'muted',
      }),
    );
    return tr;
  });
  const topList = h('div', { style: 'max-height:260px;overflow:auto' },
    h('table', { className: 'data' },
      h('thead', {}, h('tr', {},
        h('th', { text: '#' }), h('th', { text: '上升' }),
        h('th', { text: '云底' }), h('th', { text: '评分' }), h('th', { text: '可达' }))),
      h('tbody', {}, ...topRows),
    ),
  );

  const avgClimb = field.points.length
    ? field.points.reduce((a, p) => a + p.climb, 0) / field.points.length : 0;
  const maxClimb = field.points.reduce((m, p) => Math.max(m, p.climb), 0);
  const avgCb = field.points.length
    ? field.points.reduce((a, p) => a + p.cloudbase, 0) / field.points.length : 0;

  root.append(h('div', { className: 'layout' },
    h('div', { className: 'sidebar' },
      card('图层控制',
        toggle('触发评分热力图', true, (v) => { showHeatmap = v; draw(); }),
        toggle('热气流触发点', true, (v) => { showPoints = v; draw(); }),
        toggle('只强调可达热气流', true, (v) => { showReachable = v; draw(); }),
        toggle('标注云底高度', false, (v) => { showCloudbase = v; draw(); }),
      ),
      card('热气流详情', detail),
      card('评分 Top 20（点击定位）', topList),
    ),
    h('div', { className: 'content' },
      h('div', { className: 'map-wrap' }, canvas),
      h('div', { className: 'stats-grid' },
        stat('热气流总数', String(field.points.length)) ,
        stat('可达热气流', String(reachableIds.size), '#4ade80'),
        stat('平均上升率', `${avgClimb.toFixed(2)} m/s`),
        stat('最强上升', `${maxClimb.toFixed(2)} m/s`, '#fb923c'),
        stat('平均云底', fmtM(avgCb)),
        stat('场地地面', `${terrain.minElev.toFixed(0)}-${terrain.maxElev.toFixed(0)} m`),
      ),
      h('p', { className: 'muted', text: `虚线灰圈为从起飞点滑翔不可达的热气流；白色实线为可达。当前滑翔比 L/D=${s.glideRatio}，安全余量 ${s.safetyMargin}m。可达热气流占比 ${pct(reachableIds.size / Math.max(1, field.points.length))}。` }),
    ),
  ));
}

void sampleElevation;
