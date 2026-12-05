// 应用入口：数据初始化、路由、页面挂载、全局状态订阅
import '../styles.css';
import { h } from './ui';
import {
  getState, subscribe, navigate, selectSite, rebuildForecast, refreshLogs, setState,
  type PageId,
} from './state';
import { loadSites, loadDemoLogs } from './data';
import { logStore } from '../core/db';
import { renderSitesPage } from './page-sites';
import { renderWeatherPage } from './page-weather';
import { renderThermalPage } from './page-thermal';
import { renderRoutePage } from './page-route';
import { renderFly3dPage } from './page-fly3d';
import { renderLogsPage } from './page-logs';

const TABS: { id: PageId; label: string }[] = [
  { id: 'sites', label: '飞行场' },
  { id: 'weather', label: '气象' },
  { id: 'thermal', label: '热力图' },
  { id: 'route', label: '航线' },
  { id: 'fly3d', label: '三维飞行' },
  { id: 'logs', label: '日志' },
];

const pageRoot = document.getElementById('page-root')!;
const tabsEl = document.getElementById('tabs')!;
const siteSelectEl = document.getElementById('site-select')!;
const busyEl = document.getElementById('busy')!;

function renderTabs(): void {
  const s = getState();
  tabsEl.replaceChildren(...TABS.map((t) =>
    h('button', {
      className: t.id === s.page ? 'active' : '',
      text: t.label,
      onClick: () => navigate(t.id),
    }),
  ));
}

function renderSiteSelect(): void {
  const s = getState();
  siteSelectEl.replaceChildren(
    h('select', {
      onChange: (ev: Event) => selectSite((ev.target as HTMLSelectElement).value),
    }, ...s.sites.map((site) =>
      h('option', {
        value: site.id,
        text: site.name,
        ...(site.id === s.currentSiteId ? { selected: true } : {}),
      }))),
  );
}

function renderPage(): void {
  const s = getState();
  pageRoot.className = `page active page-${s.page}`;
  pageRoot.replaceChildren();
  if (!s.forecast) return;
  switch (s.page) {
    case 'sites': renderSitesPage(pageRoot); break;
    case 'weather': renderWeatherPage(pageRoot); break;
    case 'thermal': renderThermalPage(pageRoot); break;
    case 'route': renderRoutePage(pageRoot); break;
    case 'fly3d': renderFly3dPage(pageRoot); break;
    case 'logs': renderLogsPage(pageRoot); break;
  }
}

function renderBusy(): void {
  const s = getState();
  busyEl.style.display = s.busy ? 'flex' : 'none';
  busyEl.querySelector('.busy-text')!.textContent = s.busy ?? '';
}

let lastPage: PageId | '' = '';
let lastSite = '';
let lastForecastKey = '';
subscribe((s) => {
  renderTabs();
  renderBusy();
  // 站点切换只需更新下拉，页面内容由 forecast 变化驱动
  if (s.currentSiteId !== lastSite) {
    lastSite = s.currentSiteId;
    renderSiteSelect();
  }
  // 页面切换或预报指纹变化时重绘页面
  if (s.page !== lastPage || s.forecastKey !== lastForecastKey) {
    lastPage = s.page;
    lastForecastKey = s.forecastKey;
    // 预报重算完成后（busy 消失）再渲染，避免半成品
    if (!s.busy) renderPage();
  }
});

async function bootstrap(): Promise<void> {
  try {
    const sites = await loadSites();
    // 演示日志灌入 IndexedDB（仅首次）
    const existing = await logStore.list();
    if (existing.length === 0) {
      const demo = await loadDemoLogs();
      for (const log of demo) await logStore.save(log);
    }
    await refreshLogs();
    setState({ sites, ready: true, currentSiteId: sites[0].id });
    selectSite(sites[0].id);
    rebuildForecast();
  } catch (err) {
    pageRoot.append(h('div', {
      className: 'card',
      text: `初始化失败：${(err as Error).message}。请确认通过 npm run dev 访问而非 file:// 协议。`,
    }));
  }
}

void bootstrap();
