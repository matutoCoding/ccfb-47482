// 页面 4：航线 —— 航点规划、逐段滑翔比/接地判断、热气流补高、可达域
import { h, clear, card, hdCanvas, stat, fmtKm, fmtM, scoreColor, makeField, numberInput } from './ui';
import { getState, saveRoute, deleteRoute, newRoute, currentRoute } from './state';
import { MapRenderer } from './map2d';
import { analyzeRoute } from '../core/glide';
import { genId } from '../core/db';
import type { Route, RouteAnalysis, Waypoint } from '../core/types';
import { toast } from './page-sites';

export function renderRoutePage(root: HTMLElement): void {
  clear(root);
  const s = getState();
  if (!s.forecast) return;
  const { site, terrain, field, reach } = s.forecast;

  let route: Route = currentRoute()
    ?? s.routes.find((r) => r.siteId === site.id)
    ?? newRoute();
  let analysis: RouteAnalysis | null = null;

  const canvas = hdCanvas(660);
  const renderer = new MapRenderer(canvas, site);
  const reachableIds = new Set(
    reach.nodes
      .map((node, idx) => ({ node, idx }))
      .filter((x) => isFinite(reach.maxAlt[x.idx]) && x.node.kind === 'thermal')
      .map((x) => x.node.thermal!.id),
  );

  const legTable = h('div', { className: 'log-detail' });
  const summary = h('div', { className: 'stats-grid' });

  function recompute(): void {
    route.glideRatio = s.glideRatio;
    route.safetyMargin = s.safetyMargin;
    analysis = route.waypoints.length >= 2
      ? analyzeRoute(terrain, field, reach, route)
      : null;
    draw();
    renderLegs();
    renderSummary();
  }

  function draw(): void {
    renderer.clear();
    renderer.drawSurfaces(terrain);
    renderer.drawHeatmap(field, terrain);
    renderer.drawHillshade(terrain);
    renderer.drawThermalPoints(field, {
      showHeatmap: true, showPoints: true, showReachable: true,
      reachableIds, showCloudbase: false,
    });
    if (analysis) renderer.drawRoute(route, analysis);
    else renderer.drawRoute(route, null);
    renderer.drawTakeoff(site);
    renderer.drawFrame();
    renderer.drawLegend();
  }

  function renderLegs(): void {
    legTable.replaceChildren();
    if (!analysis) {
      legTable.append(h('p', { className: 'muted', text: '在地图上点击添加至少 2 个航点后开始分析' }));
      return;
    }
    const rows = analysis.legs.map((leg, i) => {
      const tr = h('tr');
      const overGlide = leg.requiredGlide > route.glideRatio;
      tr.append(
        h('td', { text: `${i + 1}→${i + 2}` }),
        h('td', { text: `${(leg.distanceM / 1000).toFixed(2)}km` }),
        h('td', {
          text: leg.requiredGlide.toFixed(1),
          style: overGlide ? 'color:#f87171;font-weight:700' : '',
        }),
        h('td', { text: fmtM(leg.glideArrivalAlt) }),
        h('td', { text: fmtM(leg.maxGround) }),
        h('td', { text: fmtM(leg.bestArrivalAlt), className: 'good' }),
        h('td', {}, h('span', {
          className: `pill ${leg.reachable ? 'good' : 'bad'}`,
          text: leg.reachable ? '可达' : '接地',
        })),
      );
      return tr;
    });
    legTable.append(
      h('table', { className: 'data' },
        h('thead', {}, h('tr', {},
          h('th', { text: '航段' }), h('th', { text: '距离' }),
          h('th', { text: '需 L/D' }), h('th', { text: '纯滑翔到达' }),
          h('th', { text: '最高地形' }), h('th', { text: '补热后到达' }),
          h('th', { text: '判定' }))),
        h('tbody', {}, ...rows),
      ),
    );
  }

  function renderSummary(): void {
    summary.replaceChildren();
    if (!analysis) {
      summary.append(stat('航点数', String(route.waypoints.length)));
      return;
    }
    summary.append(
      stat('总航程', fmtKm(analysis.totalDistanceKm)),
      stat('航段数', String(analysis.legs.length)),
      stat('终点到达高度', fmtM(analysis.finalArrivalAlt)),
      stat('总体判定', analysis.overallReachable ? '可达' : '不可达',
        analysis.overallReachable ? '#4ade80' : '#f87171'),
      stat('可达热气流', String(analysis.reachableThermalIds.length), '#38bdf8'),
    );
  }

  // 地图点击添加航点
  canvas.addEventListener('click', (ev) => {
    const rect = canvas.getBoundingClientRect();
    const dpr = canvas.width / rect.width;
    const local = renderer.toLocal((ev.clientX - rect.left) * dpr, (ev.clientY - rect.top) * dpr);
    const wp: Waypoint = {
      id: genId('wp'),
      name: `WP${route.waypoints.length + 1}`,
      e: Math.round(local.e),
      n: Math.round(local.n),
    };
    route.waypoints.push(wp);
    recompute();
  });

  // 航点列表（可删除、可改名）
  const wpList = h('div', { style: 'max-height:240px;overflow:auto' });
  function renderWpList(): void {
    wpList.replaceChildren();
    route.waypoints.forEach((wp, i) => {
      const nameInput = h('input', { type: 'text', value: wp.name });
      nameInput.addEventListener('change', () => { wp.name = nameInput.value; });
      wpList.append(h('div', { className: 'row between', style: 'padding:5px 0;border-bottom:1px solid var(--border)' },
        h('span', { className: 'muted', text: `${i + 1}.` }),
        nameInput,
        h('span', { className: 'muted', text: `${wp.e},${wp.n}` }),
        h('button', {
          className: 'btn danger small', text: '✕',
          onClick: () => {
            if (route.waypoints.length <= 1) return toast('至少保留起飞点', true);
            route.waypoints.splice(i, 1);
            renderWpList();
            recompute();
          },
        }),
      ));
    });
  }
  renderWpList();

  const nameField = h('input', { type: 'text', value: route.name });
  const ldInput = numberInput(route.glideRatio, 0.1, 4, 14, (v) => { route.glideRatio = v; recompute(); });
  const marginInput = numberInput(route.safetyMargin, 10, 0, 400, (v) => { route.safetyMargin = v; recompute(); });

  const routeSelector = h('select');
  function refreshSelector(): void {
    routeSelector.replaceChildren();
    for (const r of s.routes.filter((x) => x.siteId === site.id)) {
      routeSelector.append(h('option', { value: r.id, text: r.name, ...(r.id === route.id ? { selected: true } : {}) }));
    }
    routeSelector.append(h('option', { value: '__new__', text: '＋ 新建航线' }));
  }
  refreshSelector();
  routeSelector.addEventListener('change', () => {
    if (routeSelector.value === '__new__') {
      route = newRoute();
    } else {
      route = s.routes.find((r) => r.id === routeSelector.value) ?? route;
    }
    nameField.value = route.name;
    ldInput.value = String(route.glideRatio);
    marginInput.value = String(route.safetyMargin);
    refreshSelector();
    renderWpList();
    recompute();
  });

  const sidebar = h('div', { className: 'sidebar' },
    card('航线库', makeField('选择航线', routeSelector)),
    card('航线参数',
      makeField('名称', nameField),
      makeField('滑翔比 L/D', ldInput),
      makeField('安全余量 m', marginInput),
      h('div', { className: 'row' },
        h('button', {
          className: 'btn', text: '保存到 IndexedDB',
          onClick: async () => {
            route.name = nameField.value || route.name;
            await saveRoute(route);
            refreshSelector();
            toast('航线已保存');
          },
        }),
        h('button', {
          className: 'btn ghost', text: '清空航点',
          onClick: () => {
            route.waypoints = [{ id: genId('wp'), name: '起飞', e: site.takeoff.e, n: site.takeoff.n }];
            renderWpList();
            recompute();
          },
        }),
        h('button', {
          className: 'btn danger', text: '删除',
          onClick: async () => {
            if (s.routes.some((r) => r.id === route.id)) {
              await deleteRoute(route.id);
              route = newRoute();
              refreshSelector();
              renderWpList();
              recompute();
              toast('航线已删除');
            }
          },
        }),
      ),
    ),
    card('航点（地图点击追加）', wpList),
    card('航段可达判断', legTable),
  );

  root.append(h('div', { className: 'layout' },
    sidebar,
    h('div', { className: 'content' },
      summary,
      h('div', { className: 'map-wrap' },
        canvas,
        h('div', { className: 'map-overlay' },
          h('div', { className: 'kv-list' },
            h('span', { className: 'k', text: '当前 L/D' }), h('span', { text: String(route.glideRatio) }),
            h('span', { className: 'k', text: '安全余量' }), h('span', { text: `${route.safetyMargin} m` }),
            h('span', { className: 'k', text: '判定规则' }), h('span', { text: '滑翔锥 vs 地形+余量' }),
          ),
        ),
      ),
      h('p', {
        className: 'muted',
        text: '绿色航段=纯滑翔可达；红色=会接地（需借助黄色虚线圈标注的热气流补高）。补高后到达高度已按“爬升至热泡顶 98%”贪心模拟计算。',
      }),
    ),
  ));

  recompute();
  void scoreColor;
}
