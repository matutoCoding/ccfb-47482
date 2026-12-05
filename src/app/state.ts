// 全局应用状态：轻量 observable store，无框架依赖
import type {
  FlightLog, Route, SiteConfig, WeatherParams,
} from '../core/types';
import type { Forecast } from '../core/forecast';
import { buildForecast } from '../core/forecast';
import { routeStore, logStore, genId } from '../core/db';

export type PageId = 'sites' | 'weather' | 'thermal' | 'route' | 'fly3d' | 'logs';

export interface AppState {
  ready: boolean;
  page: PageId;
  sites: SiteConfig[];
  currentSiteId: string;
  weather: WeatherParams;
  glideRatio: number;
  safetyMargin: number;
  forecast: Forecast | null;
  forecastKey: string; // 场地+气象指纹，避免重复计算
  routes: Route[];
  currentRouteId: string | null;
  logs: FlightLog[];
  /** 3D 回放选中的日志 id */
  replayLogId: string | null;
  busy: string | null;
}

type Listener = (s: AppState) => void;

const state: AppState = {
  ready: false,
  page: 'sites',
  sites: [],
  currentSiteId: '',
  weather: null as unknown as WeatherParams,
  glideRatio: 8.5,
  safetyMargin: 80,
  forecast: null,
  forecastKey: '',
  routes: [],
  currentRouteId: null,
  logs: [],
  replayLogId: null,
  busy: null,
};

const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(): void {
  for (const fn of listeners) fn({ ...state });
}

export function setState(patch: Partial<AppState>): void {
  Object.assign(state, patch);
  emit();
}

export function currentSite(): SiteConfig {
  return state.sites.find((s) => s.id === state.currentSiteId) ?? state.sites[0];
}

export function currentRoute(): Route | null {
  return state.routes.find((r) => r.id === state.currentRouteId) ?? null;
}

/** 切换场地：载入默认气象并重建预报 */
export function selectSite(siteId: string): void {
  const site = state.sites.find((s) => s.id === siteId);
  if (!site) return;
  setState({
    currentSiteId: siteId,
    weather: structuredClone(site.defaultWeather),
  });
  rebuildForecast();
}

export function updateWeather(patch: Partial<WeatherParams>): void {
  setState({ weather: { ...state.weather, ...patch } });
  rebuildForecast();
}

export function setGlideParams(glideRatio: number, safetyMargin: number): void {
  setState({ glideRatio, safetyMargin });
  rebuildForecast();
}

function forecastFingerprint(): string {
  const w = state.weather;
  return [
    state.currentSiteId,
    w.date, w.hour.toFixed(2), w.tempC, w.dewpointC, w.pressureHpa,
    w.windSpeed, w.windDirDeg, w.lapseRateKkm, w.cloudCover,
    state.glideRatio, state.safetyMargin,
  ].join('|');
}

/** 重建预报（地形/受热/热气流/可达图），带指纹缓存 */
export function rebuildForecast(): void {
  const site = currentSite();
  if (!site || !state.weather) return;
  const key = forecastFingerprint();
  if (key === state.forecastKey && state.forecast) return;
  setState({
    busy: '计算热气流预报…',
  });
  // 让 UI 先渲染 busy，再做重计算
  setTimeout(() => {
    const forecast = buildForecast(site, state.weather, {
      glideRatio: state.glideRatio,
      safetyMargin: state.safetyMargin,
    });
    setState({ forecast, forecastKey: key, busy: null });
  }, 16);
}

// ---- 航线 CRUD ----
export async function saveRoute(route: Route): Promise<void> {
  route.updatedAt = Date.now();
  await routeStore.save(route);
  const routes = await routeStore.list();
  setState({ routes, currentRouteId: route.id });
}

export async function deleteRoute(id: string): Promise<void> {
  await routeStore.remove(id);
  const routes = await routeStore.list();
  setState({
    routes,
    currentRouteId: state.currentRouteId === id ? null : state.currentRouteId,
  });
}

export function newRoute(): Route {
  const site = currentSite();
  return {
    id: genId('route'),
    name: `航线 ${state.routes.length + 1}`,
    siteId: site.id,
    waypoints: [{ id: genId('wp'), name: '起飞', e: site.takeoff.e, n: site.takeoff.n }],
    glideRatio: state.glideRatio,
    safetyMargin: state.safetyMargin,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

// ---- 日志 ----
export async function refreshLogs(): Promise<void> {
  const logs = await logStore.list();
  logs.sort((a, b) => b.createdAt - a.createdAt);
  setState({ logs });
}

export async function addLog(log: FlightLog): Promise<void> {
  await logStore.save(log);
  await refreshLogs();
}

export async function removeLog(id: string): Promise<void> {
  await logStore.remove(id);
  await refreshLogs();
}

export function navigate(page: PageId): void {
  setState({ page });
}
