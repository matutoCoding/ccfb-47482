// 页面 5：三维飞行 —— WebGL2 地形/热泡/航线/IGC 回放
import { h, clear, stat, fmtM, fmtDuration } from './ui';
import { getState, setState } from './state';
import { Fly3DScene } from './webgl2';
import { SiteProjection } from '../core/geo';
import { bubbleActivity } from '../core/thermal';
import type { FlightLog, IgcFix } from '../core/types';

export function renderFly3dPage(root: HTMLElement): void {
  clear(root);
  const s = getState();
  if (!s.forecast) return;
  const { site, terrain, field } = s.forecast;

  const container = h('div', { className: 'fly-container' });
  const canvas = h('canvas', { className: 'gl' });
  container.append(canvas);

  let scene: Fly3DScene;
  try {
    scene = new Fly3DScene(canvas);
  } catch (err) {
    container.append(h('div', { className: 'map-overlay', text: (err as Error).message }));
    root.append(container);
    return;
  }
  scene.uploadTerrain(terrain);
  scene.uploadBubbles(field);
  scene.camera.target = [0, (terrain.minElev + terrain.maxElev) * 0.8, 0];

  // 航线线条（若有当前航线）
  const route = s.routes.find((r) => r.id === s.currentRouteId);
  if (route && route.waypoints.length > 1) {
    const pts: number[] = [];
    for (const wp of route.waypoints) {
      pts.push(wp.e, 100 + terrain.maxElev * 1.6, wp.n);
    }
    scene.uploadLine(pts, [0.98, 0.75, 0.2], false);
  }

  // 回放状态
  let replay: { fixes: IgcFix[]; proj: SiteProjection; log: FlightLog } | null = null;
  let playing = true;
  let speed = 60; // 倍速（1 秒现实 = speed 秒仿真）
  let simT = 0;

  const hud = h('div', { className: 'fly-hud' });
  const controls = h('div', { className: 'fly-controls' });
  const timeline = h('div', { className: 'timeline' });
  container.append(hud, controls, timeline);

  function renderHud(): void {
    const lines: [string, string][] = [
      ['场地', site.name],
      ['热气流数', String(scene.thermalCount)],
      ['时间倍率', `${speed}×`],
    ];
    if (replay) {
      const fix = currentFix();
      if (fix) {
        lines.push(['回放高度', fmtM(fix.altGps)]);
        lines.push(['飞行时间', fmtDuration(fix.tSec)]);
      }
    }
    hud.replaceChildren(...lines.flatMap(([k, v]) => [
      h('div', { className: 'kv-list' },
        h('span', { className: 'k', text: k }), h('span', { text: v })),
    ]));
  }

  function currentFix(): IgcFix | null {
    if (!replay) return null;
    const fixes = replay.fixes;
    let best = fixes[0];
    for (const f of fixes) {
      if (f.tSec <= simT) best = f;
      else break;
    }
    return best;
  }

  // 控件
  const btnPlay = h('button', { text: '暂停' });
  btnPlay.addEventListener('click', () => {
    playing = !playing;
    btnPlay.textContent = playing ? '暂停' : '播放';
  });
  const btnBubble = h('button', { text: '隐藏热泡' });
  btnBubble.addEventListener('click', () => {
    scene.showBubbles = !scene.showBubbles;
    btnBubble.textContent = scene.showBubbles ? '隐藏热泡' : '显示热泡';
  });
  const btnReset = h('button', { text: '重置视角' });
  btnReset.addEventListener('click', () => {
    scene.camera = {
      target: [0, (terrain.minElev + terrain.maxElev) * 0.8, 0],
      yaw: 0.6, pitch: 0.5, distance: 16000,
    };
  });
  const speedSel = h('select', {},
    ...[10, 30, 60, 120, 300].map((v) =>
      h('option', { value: String(v), text: `${v}×`, ...(v === speed ? { selected: true } : {}) })),
  );
  speedSel.addEventListener('change', () => { speed = Number(speedSel.value); renderHud(); });

  const logSel = h('select', {}, h('option', { value: '', text: '选择 IGC 航迹回放…' }));
  for (const log of s.logs.filter((l) => l.siteId === site.id)) {
    logSel.append(h('option', { value: log.id, text: `${log.pilot} · ${log.date}` }));
  }
  logSel.addEventListener('change', () => {
    const log = s.logs.find((l) => l.id === logSel.value);
    if (!log) {
      replay = null;
      simT = 0;
      setupTimeline();
      return;
    }
    replay = { fixes: log.totalTrack, proj: new SiteProjection(site.lat, site.lon), log };
    simT = 0;
    setState({ replayLogId: log.id });
    setupTimeline();
    uploadTrackLine(log, 1);
  });

  controls.append(btnPlay, btnBubble, btnReset, h('label', { text: '回放速度' }, speedSel), logSel);

  const slider = h('input', { type: 'range', min: '0', max: '100', value: '0', step: '0.1' });
  const timeLabel = h('span', { className: 'muted', text: '00:00' });
  slider.addEventListener('input', () => {
    if (!replay) return;
    const max = replay.fixes[replay.fixes.length - 1].tSec;
    simT = (Number(slider.value) / 100) * max;
    uploadTrackLine(replay.log, Number(slider.value) / 100);
    renderHud();
  });
  function setupTimeline(): void {
    timeline.replaceChildren(
      h('span', { className: 'muted', text: replay ? 'IGC 回放' : '热泡演化' }),
      slider, timeLabel,
    );
    if (!replay) {
      slider.max = '100';
    } else {
      slider.max = '100';
    }
  }
  setupTimeline();

  function uploadTrackLine(log: FlightLog, progress: number): void {
    const proj = new SiteProjection(site.lat, site.lon);
    const count = Math.max(2, Math.floor(log.totalTrack.length * progress));
    const pts: number[] = [];
    for (let i = 0; i < count; i++) {
      const f = log.totalTrack[i];
      const local = proj.toLocal(f.lat, f.lon);
      pts.push(local.e, f.altGps * 1.6, local.n);
    }
    scene.uploadLine(pts, [0.4, 0.9, 1], false);
  }

  // 指针相机控制
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let panMode = false;
  canvas.addEventListener('pointerdown', (ev) => {
    dragging = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    panMode = ev.shiftKey || ev.button === 2;
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    lastX = ev.clientX;
    lastY = ev.clientY;
    if (panMode) scene.panTarget(dx, dy);
    else scene.orbit(dx, dy);
  });
  canvas.addEventListener('pointerup', () => { dragging = false; });
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    scene.zoom(ev.deltaY > 0 ? 1.12 : 0.89);
  }, { passive: false });

  // 动画循环
  let last = performance.now();
  let raf = 0;
  function frame(now: number): void {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    scene.timeSec += dt * speed;
    if (playing) {
      if (replay) {
        simT += dt * speed;
        const max = replay.fixes[replay.fixes.length - 1].tSec;
        if (simT >= max) {
          simT = max;
          playing = false;
          btnPlay.textContent = '播放';
        }
        slider.value = String((simT / max) * 100);
        const f = currentFix();
        if (f) {
          timeLabel.textContent = fmtDuration(f.tSec);
          // 相机跟随航迹
          const local = replay!.proj.toLocal(f.lat, f.lon);
          scene.camera.target = [local.e, f.altGps * 1.6, local.n];
        }
        uploadTrackLine(replay.log, simT / max);
      }
    }
    scene.render();
    renderHud();
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  // 统计卡片
  const avgActivity = field.points.length
    ? field.points.reduce((a, p) => a + bubbleActivity(p, scene.timeSec), 0) / field.points.length
    : 0;
  const infoCards = h('div', { className: 'stats-grid' },
    stat('WebGL2', '已就绪', '#4ade80'),
    stat('热泡实例', String(field.points.length)),
    stat('平均活跃系数', avgActivity.toFixed(2)),
    stat('地形顶点', `${terrain.nx * terrain.nz}`),
    stat('垂直夸张', '1.6×'),
  );

  root.append(
    h('div', { className: 'content' },
      container,
      infoCards,
      h('p', {
        className: 'muted',
        text: '左键拖动旋转视角，Shift+拖动平移，滚轮缩放。热泡柱随风向倾斜，颜色越红评分越高；选择日志可进行 IGC 三维回放，相机自动跟随航迹。',
      }),
    ),
  );

  // 清理
  container.addEventListener('remove', () => cancelAnimationFrame(raf));
}
