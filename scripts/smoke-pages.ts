// CDP 逐页冒烟：点击 6 个标签，检查每页异常与 canvas 渲染
const base = 'http://localhost:9222';
const targetUrl = 'http://localhost:4173/';

const tab = await (await fetch(`${base}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
const logs: string[] = [];
let id = 0;
const pending = new Map<number, (v: unknown) => void>();
const send = (method: string, params = {}) =>
  new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
const evalJs = async (expression: string) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }) as {
    result?: { value?: unknown };
  };
  return r.result?.value;
};

await new Promise((resolve) => {
  ws.addEventListener('open', () => {
    send('Runtime.enable');
    send('Log.enable');
    setTimeout(resolve, 6000);
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)!(msg.result);
      pending.delete(msg.id);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      logs.push(`[EXCEPTION] ${d.text} ${d.exception?.description ?? ''}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      logs.push(`[log.error] ${msg.params.entry.text}`);
    }
  });
});

const pages = ['飞行场', '气象', '热力图', '航线', '三维飞行', '日志'];
const report: unknown[] = [];
for (const name of pages) {
  await evalJs(`[...document.querySelectorAll('#tabs button')].find(b=>b.textContent==='${name}').click()`);
  await new Promise((r) => setTimeout(r, 1800));
  const info = await evalJs(`JSON.stringify({
    canvases: document.querySelectorAll('canvas').length,
    cards: document.querySelectorAll('.card').length,
    text: (document.getElementById('page-root')?.innerText ?? '').slice(0, 90).replace(/\\n/g,' | '),
    glErr: document.querySelector('.fly-container .map-overlay')?.textContent ?? null,
  })`);
  report.push({ page: name, info });
}
console.log(JSON.stringify(report, null, 1));
console.log('--- errors ---');
console.log(logs.length ? logs.join('\n') : '无异常');
process.exit(0);
