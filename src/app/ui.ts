// 极简 DOM 构建辅助
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | EventListener> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'className') {
      el.className = String(v);
    } else if (k === 'text') {
      el.textContent = String(v);
    } else {
      el.setAttribute(k, String(v));
    }
  }
  for (const c of children) {
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: HTMLElement): void {
  el.replaceChildren();
}

export function fmtM(v: number): string {
  return `${Math.round(v)} m`;
}

export function fmtKm(v: number): string {
  return `${v.toFixed(2)} km`;
}

export function fmtDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h > 0 ? `${h}h${m}m` : `${m}m${s}s`;
}

export function pct(v: number): string {
  return `${(v * 100).toFixed(0)}%`;
}

export function scoreColor(v: number): string {
  if (v >= 0.75) return '#4ade80';
  if (v >= 0.5) return '#facc15';
  if (v >= 0.25) return '#fb923c';
  return '#f87171';
}

export function makeField(label: string, input: HTMLElement): HTMLElement {
  return h('label', { className: 'field' }, h('span', { text: label }), input);
}

export function numberInput(value: number, step: number, min: number, max: number,
  onChange: (v: number) => void): HTMLInputElement {
  const input = h('input', { type: 'number', step: String(step), min: String(min), max: String(max), value: String(value) });
  input.addEventListener('change', () => onChange(Number(input.value)));
  return input;
}

export function rangeInput(value: number, min: number, max: number, step: number,
  onChange: (v: number) => void): HTMLInputElement {
  const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
  input.addEventListener('input', () => onChange(Number(input.value)));
  return input;
}

export function selectInput<T extends string>(options: { value: T; label: string }[],
  value: T, onChange: (v: T) => void): HTMLSelectElement {
  const sel = h('select');
  for (const o of options) {
    sel.append(h('option', { value: o.value, text: o.label, ...(o.value === value ? { selected: true } : {}) }));
  }
  sel.addEventListener('change', () => onChange(sel.value as T));
  return sel;
}

export function card(title: string, ...body: Node[]): HTMLElement {
  return h('section', { className: 'card' },
    h('h3', { text: title }),
    h('div', { className: 'card-body' }, ...body),
  );
}

export function stat(label: string, value: string, tone?: string): HTMLElement {
  return h('div', { className: 'stat' },
    h('div', { className: 'stat-value', text: value, ...(tone ? { style: `color:${tone}` } : {}) }),
    h('div', { className: 'stat-label', text: label }),
  );
}

/** 等 DPR 的高清 canvas */
export function hdCanvas(cssSize: number): HTMLCanvasElement {
  const c = h('canvas', { className: 'map-canvas' });
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = cssSize * dpr;
  c.height = cssSize * dpr;
  c.style.width = `${cssSize}px`;
  c.style.height = `${cssSize}px`;
  return c;
}
