// 在浏览器实际加载的核心模块上验证纯滑翔接地 + 水面无热气流
const base = 'http://localhost:9222';
const targetUrl = 'http://localhost:5174/';
const tab = await (await fetch(`${base}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let id = 0;
const pending = new Map<number, (v: unknown) => void>();
const send = (method: string, params = {}) =>
  new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
const evalJs = (expression: string) =>
  send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }).then(
    (r) => (r as { result?: { value?: unknown }; exceptionDetails?: { text: string } }).result?.value
      ?? (r as { exceptionDetails?: { text: string } }).exceptionDetails?.text,
  );
await new Promise((resolve) => {
  ws.addEventListener('open', () => { send('Runtime.enable'); setTimeout(resolve, 5000); });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg.result); pending.delete(msg.id); }
  });
});

// 动态导入浏览器里真实部署的核心模块（vite 构建后的同源模块）
const result = await evalJs(`(async () => {
  const m = await import('/src/core/glide.ts');
  const t = await import('/src/core/terrain.ts');
  const sites = await (await fetch('./data/sites.json')).json();
  const { buildForecast } = await import('/src/core/forecast.ts');
  const site = sites[0];
  const f = buildForecast(site, site.defaultWeather, { glideRatio: 4, safetyMargin: 200 });
  const tk = site.takeoff;
  // 1. 纯滑翔接地：LD=4，强飞 12km 且中途翻山
  const bad = m.checkGlide(f.terrain, tk.e, tk.n, f.terrain.maxElev + 300, tk.e + 9000, tk.n - 8000, 4, 200);
  // 2. 正常短距安全
  const ok = m.checkGlide(f.terrain, tk.e, tk.n, f.terrain.maxElev + 1200, tk.e + 2000, tk.n, 9, 80);
  // 3. 水面格点的热气流效率（应接近 0）
  const { SURFACE_TABLE } = await import('/src/core/surfaces.ts');
  const waterInfo = SURFACE_TABLE[6];
  return JSON.stringify({
    badSafe: bad.safe, badTouch: bad.touchPoint, badRequired: bad.requiredGlide.toFixed(1),
    okSafe: ok.safe,
    waterThermalHint: waterInfo.name,
    reachableThermals: f.reach.maxAlt.filter(Number.isFinite).length,
    totalThermals: f.field.points.length,
  });
})()`);
console.log('浏览器内核心判定:', result);
process.exit(0);
