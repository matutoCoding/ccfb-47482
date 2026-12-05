// Canvas 2D 地图渲染器：地形/地表/等高线/热力图/热气流/航线/航迹的统一叠加绘制
import { SURFACE_TABLE } from '../core/surfaces';
import { sampleGrid } from '../core/terrain';
import { clamp, lerp } from '../core/math';
import type {
  Route, RouteAnalysis, TerrainGrid, ThermalPoint,
  IgcFix, SiteConfig,
} from '../core/types';
import type { ThermalField } from '../core/thermal';
import { SurfaceType } from '../core/types';
import type { SiteProjection } from '../core/geo';

export interface MapView {
  /** 画布像素 / 米 */
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface ThermalRenderOptions {
  showHeatmap: boolean;
  showPoints: boolean;
  showReachable: boolean;
  reachableIds: Set<number>;
  showCloudbase: boolean;
}

const HEAT_COLORS: [number, number, number][] = [
  [32, 64, 128],   // 冷蓝
  [40, 130, 120],  // 青
  [120, 170, 70],  // 绿
  [220, 190, 60],  // 黄
  [220, 110, 40],  // 橙
  [200, 40, 40],   // 红
];

function heatColor(t: number): string {
  const x = clamp(t, 0, 1) * (HEAT_COLORS.length - 1);
  const i = Math.min(HEAT_COLORS.length - 2, Math.floor(x));
  const f = x - i;
  const a = HEAT_COLORS[i];
  const b = HEAT_COLORS[i + 1];
  return `rgb(${Math.round(lerp(a[0], b[0], f))},${Math.round(lerp(a[1], b[1], f))},${Math.round(lerp(a[2], b[2], f))})`;
}

export class MapRenderer {
  constructor(
    private canvas: HTMLCanvasElement,
    private site: SiteConfig,
  ) {}

  get view(): MapView {
    const size = this.site.sizeKm * 1000;
    const scale = Math.min(this.canvas.width, this.canvas.height) / size;
    return {
      scale,
      offsetX: this.canvas.width / 2,
      offsetY: this.canvas.height / 2,
    };
  }

  /** 场地局部米坐标 -> 画布像素（北朝上，n 向上） */
  toPixel(e: number, n: number): [number, number] {
    const v = this.view;
    return [v.offsetX + e * v.scale, v.offsetY - n * v.scale];
  }

  /** 画布像素 -> 场地局部米坐标 */
  toLocal(px: number, py: number): { e: number; n: number } {
    const v = this.view;
    return { e: (px - v.offsetX) / v.scale, n: -(py - v.offsetY) / v.scale };
  }

  clear(): void {
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** 地表类型底色（按地块） */
  drawSurfaces(terrain: TerrainGrid): void {
    const ctx = this.canvas.getContext('2d')!;
    const { nx, nz, dx } = terrain;
    const half = (terrain.sizeKm * 1000) / 2;
    const v = this.view;
    const cell = dx * v.scale;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const type = terrain.surface[iz * nx + ix] as SurfaceType;
        const [r, g, b] = SURFACE_TABLE[type].color;
        const e = ix * dx - half;
        const n = iz * dx - half;
        const [x, y] = this.toPixel(e, n);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(x, y, cell + 1, cell + 1);
      }
    }
  }

  /** 高程晕渲（半透明灰度叠加，增强立体感） */
  drawHillshade(terrain: TerrainGrid, azimuthDeg = 315, altitudeDeg = 45): void {
    const ctx = this.canvas.getContext('2d')!;
    const { nx, nz, dx, elev } = terrain;
    const az = (azimuthDeg * Math.PI) / 180;
    const alt = (altitudeDeg * Math.PI) / 180;
    const half = (terrain.sizeKm * 1000) / 2;
    const cell = dx * this.view.scale;
    const img = ctx.createImageData(nx, nz);
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const xl = Math.max(0, ix - 1);
        const xr = Math.min(nx - 1, ix + 1);
        const zu = Math.max(0, iz - 1);
        const zd = Math.min(nz - 1, iz + 1);
        const dzdx = (elev[iz * nx + xr] - elev[iz * nx + xl]) / ((xr - xl) * dx || dx);
        const dzdn = (elev[zd * nx + ix] - elev[zu * nx + ix]) / ((zd - zu) * dx || dx);
        const slope = Math.atan(Math.sqrt(dzdx * dzdx + dzdn * dzdn));
        const aspect = Math.atan2(dzdx, -dzdn);
        const shade = clamp(
          Math.cos(alt) * Math.cos(slope)
          + Math.sin(alt) * Math.sin(slope) * Math.cos(az - aspect),
          0, 1,
        );
        const o = (iz * nx + ix) * 4;
        const v8 = Math.round(255 * shade);
        img.data[o] = v8;
        img.data[o + 1] = v8;
        img.data[o + 2] = v8;
        img.data[o + 3] = 110;
      }
    }
    // 放大到画布尺寸
    const tmp = document.createElement('canvas');
    tmp.width = nx;
    tmp.height = nz;
    tmp.getContext('2d')!.putImageData(img, 0, 0);
    const [x0, y0] = this.toPixel(-half, half);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tmp, x0, y0, cell * nx, cell * nz);
  }

  /** 等高线 */
  drawContours(terrain: TerrainGrid, intervalM = 100): void {
    const ctx = this.canvas.getContext('2d')!;
    const { nx, nz, dx, elev } = terrain;
    const half = (terrain.sizeKm * 1000) / 2;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(40,40,40,0.35)';
    ctx.beginPath();
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const corners = [
          elev[iz * nx + ix],
          elev[iz * nx + ix + 1],
          elev[(iz + 1) * nx + ix + 1],
          elev[(iz + 1) * nx + ix],
        ];
        const min = Math.min(...corners);
        const max = Math.max(...corners);
        if (Math.floor(max / intervalM) === Math.floor(min / intervalM)) continue;
        const e = ix * dx - half;
        const n = half - iz * dx;
        const [x, y] = this.toPixel(e, n);
        const s = dx * this.view.scale;
        ctx.moveTo(x, y);
        ctx.lineTo(x + s, y + s);
      }
    }
    ctx.stroke();
  }

  /** 热气流触发评分热力图（半透明彩色栅格） */
  drawHeatmap(field: ThermalField, terrain: TerrainGrid): void {
    const ctx = this.canvas.getContext('2d')!;
    const { nx, nz, dx } = terrain;
    const half = (terrain.sizeKm * 1000) / 2;
    const cell = dx * this.view.scale;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const score = field.scoreGrid[iz * nx + ix];
        if (score < 0.12) continue;
        const e = ix * dx - half;
        const n = half - iz * dx;
        const [x, y] = this.toPixel(e, n);
        ctx.fillStyle = heatColor(score);
        ctx.globalAlpha = 0.25 + score * 0.5;
        ctx.fillRect(x, y, cell + 1, cell + 1);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** 热气流触发点（圆圈大小=直径，颜色=强度，描边区分可达性） */
  drawThermalPoints(field: ThermalField, opts: ThermalRenderOptions): void {
    const ctx = this.canvas.getContext('2d')!;
    for (const p of field.points) {
      const [x, y] = this.toPixel(p.e, p.n);
      const r = Math.max(4, p.diameter * 0.5 * this.view.scale);
      const reachable = !opts.showReachable || opts.reachableIds.has(p.id);

      // 风偏线（地面触发点 -> 云底位置）
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      const [tx, ty] = this.toPixel(p.e + p.driftE, p.n + p.driftN);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      const grad = ctx.createRadialGradient(x, y, 1, x, y, r);
      grad.addColorStop(0, heatColor(clamp(p.score, 0, 1)));
      grad.addColorStop(1, 'rgba(255,255,255,0.05)');
      ctx.fillStyle = grad;
      ctx.globalAlpha = reachable ? 0.85 : 0.3;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.lineWidth = reachable ? 2 : 1;
      ctx.strokeStyle = reachable ? 'rgba(255,255,255,0.9)' : 'rgba(180,180,180,0.5)';
      ctx.setLineDash(reachable ? [] : [4, 4]);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      if (opts.showCloudbase) {
        ctx.fillStyle = '#fff';
        ctx.font = '10px monospace';
        ctx.fillText(`${Math.round(p.cloudbase)}`, x + r + 2, y);
      }
    }
  }

  /** 起飞点 */
  drawTakeoff(site: SiteConfig): void {
    const ctx = this.canvas.getContext('2d')!;
    const [x, y] = this.toPixel(site.takeoff.e, site.takeoff.n);
    ctx.fillStyle = '#22d3ee';
    ctx.strokeStyle = '#0e7490';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 9);
    ctx.lineTo(x + 8, y + 6);
    ctx.lineTo(x - 8, y + 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText('起飞', x + 10, y - 6);
  }

  /** 航线与航段分析 */
  drawRoute(route: Route, analysis: RouteAnalysis | null): void {
    const ctx = this.canvas.getContext('2d')!;
    const wps = route.waypoints;
    if (wps.length < 1) return;

    // 航段连线
    ctx.lineWidth = 2.5;
    for (let i = 0; i < wps.length; i++) {
      const a = wps[i - 1];
      const b = wps[i];
      if (!a) continue;
      const [x1, y1] = this.toPixel(a.e, a.n);
      const [x2, y2] = this.toPixel(b.e, b.n);
      const leg = analysis?.legs[i - 1];
      ctx.strokeStyle = leg ? (leg.reachable ? '#4ade80' : '#f87171') : '#fbbf24';
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      if (leg && leg.helperThermals.length) {
        ctx.strokeStyle = 'rgba(250,204,21,0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 5]);
        for (const t of leg.helperThermals.slice(0, 3)) {
          const [hx, hy] = this.toPixel(t.e, t.n);
          ctx.beginPath();
          ctx.arc(hx, hy, 6, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.lineWidth = 2.5;
      }
    }

    // 航点
    wps.forEach((wp, i) => {
      const [x, y] = this.toPixel(wp.e, wp.n);
      ctx.fillStyle = i === 0 ? '#22d3ee' : i === wps.length - 1 ? '#f472b6' : '#fbbf24';
      ctx.strokeStyle = '#1f2937';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#111827';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), x, y + 3);
      ctx.textAlign = 'left';
    });
  }

  /** IGC 航迹（按高度渐变着色） */
  drawTrack(fixes: IgcFix[], proj: SiteProjection, highlightAlt?: number): void {
    const ctx = this.canvas.getContext('2d')!;
    if (fixes.length < 2) return;
    let min = Infinity;
    let max = -Infinity;
    for (const f of fixes) {
      if (f.altGps < min) min = f.altGps;
      if (f.altGps > max) max = f.altGps;
    }
    const range = Math.max(1, max - min);
    ctx.lineWidth = 2;
    for (let i = 1; i < fixes.length; i++) {
      const p0 = proj.toLocal(fixes[i - 1].lat, fixes[i - 1].lon);
      const p1 = proj.toLocal(fixes[i].lat, fixes[i].lon);
      const [x1, y1] = this.toPixel(p0.e, p0.n);
      const [x2, y2] = this.toPixel(p1.e, p1.n);
      const t = (fixes[i].altGps - min) / range;
      ctx.strokeStyle = heatColor(t);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    if (highlightAlt !== undefined) {
      const last = fixes[fixes.length - 1];
      const lp = proj.toLocal(last.lat, last.lon);
      const [x, y] = this.toPixel(lp.e, lp.n);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** 网格边框与比例尺 */
  drawFrame(): void {
    const ctx = this.canvas.getContext('2d')!;
    const half = (this.site.sizeKm * 1000) / 2;
    const [x0, y0] = this.toPixel(-half, half);
    const [x1, y1] = this.toPixel(half, -half);
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);

    // 1km 网格
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    for (let km = -half / 1000 + 1; km < half / 1000; km++) {
      const [gx] = this.toPixel(km * 1000, 0);
      ctx.beginPath();
      ctx.moveTo(gx, y0);
      ctx.lineTo(gx, y1);
      ctx.stroke();
      const [, gy2] = this.toPixel(0, km * 1000);
      ctx.beginPath();
      ctx.moveTo(x0, gy2);
      ctx.lineTo(x1, gy2);
      ctx.stroke();
    }
  }

  drawLegend(): void {
    const ctx = this.canvas.getContext('2d')!;
    const x = 12;
    const y = this.canvas.height - 18;
    const w = 160;
    const grad = ctx.createLinearGradient(x, 0, x + w, 0);
    for (let i = 0; i < HEAT_COLORS.length; i++) {
      const c = HEAT_COLORS[i];
      grad.addColorStop(i / (HEAT_COLORS.length - 1), `rgb(${c[0]},${c[1]},${c[2]})`);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, 8);
    ctx.fillStyle = '#fff';
    ctx.font = '10px sans-serif';
    ctx.fillText('弱', x, y - 3);
    ctx.fillText('热气流触发强度', x + w / 2 - 38, y - 3);
    ctx.fillText('强', x + w - 10, y - 3);
  }
}

/** 采样任意局部坐标的评分（供点击查询） */
export function scoreAt(field: ThermalField, terrain: TerrainGrid, e: number, n: number): number {
  return sampleGrid(terrain, field.scoreGrid, e, n);
}

export function thermalAt(field: ThermalField, e: number, n: number, radiusM: number): ThermalPoint | null {
  let best: ThermalPoint | null = null;
  let bestD = radiusM;
  for (const p of field.points) {
    const d = Math.hypot(p.e - e, p.n - n);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}
