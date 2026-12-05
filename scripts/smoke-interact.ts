// CDP 交互测试：航线页点击地图加航点 -> 验证航段判断；日志页点不同航次
const base = 'http://localhost:9222';
const targetUrl = 'http://localhost:4173/';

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
  send('Runtime.evaluate', { expression, awaitPromise: true }).then(
    (r) => (r as { result?: { value?: unknown } }).result?.value,
  );

await new Promise((resolve) => {
  ws.addEventListener('open', () => {
    send('Runtime.enable');
    setTimeout(resolve, 5000);
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)!(msg.result);
      pending.delete(msg.id);
    }
  });
});

// 切到航线页
await evalJs(`[...document.querySelectorAll('#tabs button')].find(b=>b.textContent==='航线').click()`);
await new Promise((r) => setTimeout(r, 1200));

// 在地图两个位置派发 click（相对 canvas 的坐标）
const clickCanvas = (xRatio: number, yRatio: number) => evalJs(`(() => {
  const c = document.querySelector('.map-canvas');
  const r = c.getBoundingClientRect();
  c.dispatchEvent(new MouseEvent('click', {
    clientX: r.left + r.width * ${xRatio},
    clientY: r.top + r.height * ${yRatio},
    bubbles: true,
  }));
  return 'clicked';
})()`);

await clickCanvas(0.62, 0.45);
await new Promise((r) => setTimeout(r, 400));
await clickCanvas(0.75, 0.6);
await new Promise((r) => setTimeout(r, 600));

const routeState = await evalJs(`JSON.stringify({
  wpRows: document.querySelectorAll('.log-detail table tbody tr').length,
  legText: document.querySelector('.log-detail')?.innerText.slice(0, 220),
  summary: [...document.querySelectorAll('.stat')].map(s => s.innerText.replace(/\\n/g,'=')),
})`);
console.log('航线两航点后:\n', routeState);

// 再加两个航点构造长航线
await clickCanvas(0.82, 0.7);
await new Promise((r) => setTimeout(r, 400));
const longRoute = await evalJs(`JSON.stringify({
  legs: document.querySelectorAll('.log-detail table tbody tr').length,
  verdicts: [...document.querySelectorAll('.pill')].map(p => p.textContent),
  summary: [...document.querySelectorAll('.stat')].map(s => s.innerText.replace(/\\n/g,'=')),
})`);
console.log('\n长航线:\n', longRoute);

// 测试 IndexedDB 持久化：点保存后重新载入
await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('保存到'))?.click()`);
await new Promise((r) => setTimeout(r, 800));
const idb = await evalJs(`new Promise(res => {
  const req = indexedDB.open('thermal-xc-db');
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('routes','readonly');
    const all = tx.objectStore('routes').getAll();
    all.onsuccess = () => res(JSON.stringify({ savedRoutes: all.result.length, name: all.result[0]?.name, wp: all.result[0]?.waypoints?.length }));
  };
})`);
console.log('\nIndexedDB 持久化:\n', idb);

// 日志页：点第二条（专家 97%）验证详情切换
await evalJs(`[...document.querySelectorAll('#tabs button')].find(b=>b.textContent==='日志').click()`);
await new Promise((r) => setTimeout(r, 1200));
await evalJs(`[...document.querySelectorAll('.log-detail tbody tr')][1]?.click()`);
await new Promise((r) => setTimeout(r, 600));
const logDetail = await evalJs(`JSON.stringify({
  score: document.querySelector('.stat-value')?.textContent,
  bars: [...document.querySelectorAll('.progress + * , .progress')].length,
  hasValidation: !!document.querySelector('.progress'),
})`);
console.log('\n日志详情切换:\n', logDetail);
process.exit(0);
