// CDP 截图：逐页截图到 .smoke/<page>.png
import { writeFileSync } from 'node:fs';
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
    send('Page.enable');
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

await send('Emulation.setDeviceMetricsOverride', {
  width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false,
});

const shots: [string, string][] = [
  ['热力图', 'thermal'],
  ['航线', 'route'],
  ['三维飞行', 'fly3d'],
  ['日志', 'logs'],
];
for (const [label, file] of shots) {
  await evalJs(`[...document.querySelectorAll('#tabs button')].find(b=>b.textContent==='${label}').click()`);
  await new Promise((r) => setTimeout(r, 2500));
  const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data?: string };
  if (shot.data) {
    writeFileSync(`.smoke/${file}.png`, Buffer.from(shot.data, 'base64'));
    console.log(`saved .smoke/${file}.png`);
  }
}
process.exit(0);
