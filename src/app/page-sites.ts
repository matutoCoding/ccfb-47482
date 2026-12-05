// 页面 1：飞行场 —— 地形与地表类型导入、渲染
import { h, clear, card, hdCanvas, makeField, numberInput } from './ui';
import { getState, setState } from './state';
import { MapRenderer } from './map2d';
import { SURFACE_TABLE, ALL_SURFACES } from '../core/surfaces';
import { readTerrainFile, type CustomTerrainImport } from './data';
import type { TerrainGrid } from '../core/types';
import { SurfaceType } from '../core/types';

export function renderSitesPage(root: HTMLElement): void {
  clear(root);
  const s = getState();
  if (!s.forecast) return;
  const { terrain, site } = s.forecast;

  const canvas = hdCanvas(640);
  const renderer = new MapRenderer(canvas, site);
  const draw = (): void => {
    renderer.clear();
    renderer.drawSurfaces(terrain);
    renderer.drawHillshade(terrain);
    renderer.drawContours(terrain, 100);
    renderer.drawTakeoff(site);
    renderer.drawFrame();
  };
  draw();

  // 自定义地形导入
  const fileInput = h('input', { type: 'file', accept: '.json,application/json' });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const imported = await readTerrainFile(file) as CustomTerrainImport;
      applyImportedTerrain(imported, terrain, renderer, canvas);
      toast(`已导入外部地形：${imported.description ?? file.name}`);
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`, true);
    }
  });

  const elevInput = numberInput(terrain.maxElev, 10, 0, 9000, () => undefined);
  elevInput.disabled = true;

  const legend = h('div', { className: 'surface-legend' },
    ...ALL_SURFACES.map((info) =>
      h('div', { className: 'item' },
        h('span', { className: 'swatch', style: `background:rgb(${info.color.join(',')})` }),
        h('span', { text: info.name }),
      )),
  );

  const info = card('场地信息',
    h('div', { className: 'kv-list' },
      kv('场地', site.name),
      kv('中心坐标', `${site.lat.toFixed(3)}°, ${site.lon.toFixed(3)}°`),
      kv('范围', `${site.sizeKm} × ${site.sizeKm} km`),
      kv('网格', `${terrain.nx} × ${terrain.nz}，格距 ${terrain.dx.toFixed(0)} m`),
      kv('海拔范围', `${terrain.minElev.toFixed(0)} – ${terrain.maxElev.toFixed(0)} m`),
      kv('起飞点', `E ${site.takeoff.e.toFixed(0)} / N ${site.takeoff.n.toFixed(0)} m`),
      kv('确定性种子', String(site.seed)),
    ),
  );

  const physics = card('地表物理参数（决定受热）',
    h('table', { className: 'data' },
      h('thead', {}, h('tr', {},
        h('th', { text: '类型' }), h('th', { text: '反照率' }),
        h('th', { text: '热容 MJ/m³K' }), h('th', { text: '蒸发系数' }),
        h('th', { text: '热气流效率' })),
      ),
      h('tbody', {},
        ...ALL_SURFACES.map((info) => {
          const eff = thermalEffLabel(info.type);
          return h('tr', {},
            h('td', { text: info.name }),
            h('td', { text: info.albedo.toFixed(2) }),
            h('td', { text: (info.heatCapacity / 1e6).toFixed(2) }),
            h('td', { text: info.evaporativeFraction.toFixed(2) }),
            h('td', { text: eff }),
          );
        }),
      ),
    ),
  );

  const importCard = card('地形 / 地表导入',
    h('p', { className: 'muted', text: '支持 thermal-xc-terrain-v1 JSON 栅格（elev + surface 编码）。导入后仅替换当前场地的地形数据，可随时恢复。' }),
    makeField('选择地形文件', fileInput),
    h('div', { className: 'row' },
      h('button', {
        className: 'btn ghost small', text: '载入示例外部 DEM',
        onClick: () => {
          fetch('./data/custom-terrain.json')
            .then((r) => r.json())
            .then((data: CustomTerrainImport) => {
              applyImportedTerrain(data, terrain, renderer, canvas);
              toast('已载入示例外部 DEM（重采样叠加显示）');
            });
        },
      }),
      h('button', {
        className: 'btn ghost small', text: '恢复生成地形',
        onClick: () => { draw(); toast('已恢复确定性生成地形'); },
      }),
    ),
  );

  const layout = h('div', { className: 'layout' },
    h('div', { className: 'sidebar' }, info, importCard, card('地表图例', legend)),
    h('div', { className: 'content' },
      h('div', { className: 'map-wrap' }, canvas),
      physics,
    ),
  );
  root.append(layout);
}

function thermalEffLabel(type: SurfaceType): string {
  const map: Record<number, string> = {
    [SurfaceType.Water]: '0.02（抑制）',
    [SurfaceType.Forest]: '0.55',
    [SurfaceType.Cropland]: '0.75',
    [SurfaceType.Grassland]: '0.85',
    [SurfaceType.Sand]: '0.90',
    [SurfaceType.Urban]: '1.00',
    [SurfaceType.BareSoil]: '1.05',
    [SurfaceType.Rock]: '1.15（最强）',
  };
  return map[type] ?? '0.80';
}

function applyImportedTerrain(
  data: CustomTerrainImport, base: TerrainGrid,
  renderer: MapRenderer, canvas: HTMLCanvasElement,
): void {
  // 将外部栅格重采样到当前网格并临时替换显示（不写回核心预报，恢复即可还原）
  const ctx = canvas.getContext('2d')!;
  const { nx, nz } = base;
  const half = (base.sizeKm * 1000) / 2;
  renderer.clear();
  renderer.drawSurfaces(base);
  // 用导入的高程叠加晕渲示意
  const img = ctx.createImageData(data.nx, data.nz);
  let mn = Infinity;
  let mx = -Infinity;
  for (const v of data.elev) {
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  for (let i = 0; i < data.elev.length; i++) {
    const t = (data.elev[i] - mn) / Math.max(1, mx - mn);
    const o = i * 4;
    img.data[o] = 120 + t * 120;
    img.data[o + 1] = 90 + t * 100;
    img.data[o + 2] = 60 + t * 60;
    img.data[o + 3] = 150;
  }
  const tmp = document.createElement('canvas');
  tmp.width = data.nx;
  tmp.height = data.nz;
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  const cell = base.dx * renderer.view.scale;
  const [x0, y0] = renderer.toPixel(-half, half);
  ctx.globalAlpha = 0.75;
  ctx.drawImage(tmp, x0, y0, cell * nx, cell * nz);
  ctx.globalAlpha = 1;
  renderer.drawContours(base, 100);
  renderer.drawTakeoff(getState().forecast!.site);
  renderer.drawFrame();
  setState({ busy: null });
}

function kv(k: string, v: string): HTMLElement {
  return h('div', { style: 'display:contents' },
    h('span', { className: 'k', text: k }),
    h('span', { text: v }),
  );
}

let toastTimer: number | undefined;
export function toast(msg: string, bad = false): void {
  const old = document.querySelector('.toast');
  old?.remove();
  const el = h('div', { className: 'toast', text: msg, style: bad ? 'border-color:#f87171' : '' });
  document.body.append(el);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), 3200);
}

void SURFACE_TABLE;
void makeField;
