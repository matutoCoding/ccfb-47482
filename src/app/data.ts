// 静态数据加载（场地、演示航迹）与自定义地形导入
import type { FlightLog, SiteConfig } from '../core/types';

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`加载失败 ${url}: ${res.status}`);
  return res.json() as Promise<T>;
}

export function loadSites(): Promise<SiteConfig[]> {
  return fetchJson<SiteConfig[]>('./data/sites.json');
}

export function loadDemoLogs(): Promise<FlightLog[]> {
  return fetchJson<FlightLog[]>('./data/demo-logs.json');
}

export interface CustomTerrainImport {
  format: string;
  siteId: string;
  nx: number;
  nz: number;
  dxM: number;
  description: string;
  elev: number[];
  surface: number[];
}

export function loadCustomTerrainExample(): Promise<CustomTerrainImport> {
  return fetchJson<CustomTerrainImport>('./data/custom-terrain.json');
}

export async function readTerrainFile(file: File): Promise<CustomTerrainImport> {
  const text = await file.text();
  const data = JSON.parse(text) as CustomTerrainImport;
  if (!data.format?.startsWith('thermal-xc-terrain') || !Array.isArray(data.elev)) {
    throw new Error('地形文件格式不符：需要 thermal-xc-terrain-v1 JSON');
  }
  if (data.elev.length !== data.nx * data.nz) {
    throw new Error('地形栅格尺寸与 elev 数组长度不一致');
  }
  return data;
}
