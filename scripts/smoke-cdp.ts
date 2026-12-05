// CDP 冒烟：打开页面，收集 console、异常、网络 404，并读取渲染后 DOM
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

await new Promise((resolve) => {
  ws.addEventListener('open', () => {
    send('Runtime.enable');
    send('Log.enable');
    send('Network.enable');
    setTimeout(resolve, 7000);
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)!(msg.result);
      pending.delete(msg.id);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a: { value?: unknown; description?: string }) => a.value ?? a.description ?? '').join(' ');
      logs.push(`[console.${msg.params.type}] ${text}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      logs.push(`[EXCEPTION] ${d.text} ${d.exception?.description ?? ''}`);
    } else if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) {
      logs.push(`[HTTP ${msg.params.response.status}] ${msg.params.response.url}`);
    } else if (msg.method === 'Log.entryAdded') {
      logs.push(`[log.${msg.params.entry.level}] ${msg.params.entry.text}`);
    }
  });
});

const dom = await send('Runtime.evaluate', {
  expression: `JSON.stringify({
    tabs: document.querySelectorAll('#tabs button').length,
    siteOptions: document.querySelectorAll('#site-select select option').length,
    pageText: (document.getElementById('page-root')?.innerText ?? '').slice(0, 300),
    canvases: document.querySelectorAll('canvas').length,
    cards: document.querySelectorAll('.card').length,
    ready: !!window.indexedDB,
  })`,
  returnByValue: true,
}) as { result?: { value?: string } };

console.log('DOM:', dom?.result?.value);
console.log('--- logs ---');
for (const l of logs) console.log(l);
process.exit(0);
