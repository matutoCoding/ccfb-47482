// 验证不可达判定：把 L/D 调到 4，加一个 8km 航点，应判接地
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
  ws.addEventListener('open', () => { send('Runtime.enable'); setTimeout(resolve, 5000); });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg.result); pending.delete(msg.id); }
  });
});
await evalJs(`[...document.querySelectorAll('#tabs button')].find(b=>b.textContent==='航线').click()`);
await new Promise((r) => setTimeout(r, 1000));
// L/D 改为 4
await evalJs(`(() => {
  const ld = document.querySelectorAll('input[type=number]')[0];
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
  setter.call(ld, '4');
  ld.dispatchEvent(new Event('change', { bubbles: true }));
  return ld.value;
})()`);
// 点击远端（左下，离起飞点远）
await evalJs(`(() => {
  const c = document.querySelector('.map-canvas');
  const r = c.getBoundingClientRect();
  c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 0.2, clientY: r.top + r.height * 0.85, bubbles: true }));
  return 'ok';
})()`);
await new Promise((r) => setTimeout(r, 600));
// 连续点三个远端点，逐步远离，逼近纯滑翔极限
const spots = [[0.15, 0.9], [0.1, 0.93], [0.08, 0.95]];
for (const [x, y] of spots) {
  await evalJs(`(() => {
    const c = document.querySelector('.map-canvas');
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * ${x}, clientY: r.top + r.height * ${y}, bubbles: true }));
    return 'ok';
  })()`);
  await new Promise((r) => setTimeout(r, 300));
}
const result = await evalJs(`JSON.stringify({
  verdicts: [...document.querySelectorAll('.pill')].map(p => p.textContent),
  rows: [...document.querySelectorAll('.log-detail tbody tr')].map(tr => tr.innerText.replace(/\\n/g,' ')),
  overall: [...document.querySelectorAll('.stat')].map(s=>s.innerText.replace(/\\n/g,'=')),
})`);
console.log(result);
process.exit(0);
