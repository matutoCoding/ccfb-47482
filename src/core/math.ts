// 基础数值工具 + 可播种随机数（mulberry32）+ 2D 值噪声

export const TAU = Math.PI * 2;
export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 可播种 PRNG：保证场地/航迹生成完全确定、可复现 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 字符串 -> 32bit 种子（FNV-1a 变体） */
export function hashSeed(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 双线性采样平铺数组（越界钳制） */
export function sampleBilinear(
  grid: Float32Array | Uint8Array,
  nx: number,
  nz: number,
  fx: number,
  fz: number,
): number {
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const tz = fz - z0;
  const x1 = Math.min(nx - 1, x0 + 1);
  const z1 = Math.min(nz - 1, z0 + 1);
  const cx0 = clamp(x0, 0, nx - 1);
  const cz0 = clamp(z0, 0, nz - 1);
  const a = grid[cz0 * nx + cx0];
  const b = grid[cz0 * nx + x1];
  const c = grid[z1 * nx + cx0];
  const d = grid[z1 * nx + x1];
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
}

/** 高斯函数 */
export function gaussian(dist: number, sigma: number): number {
  const q = dist / sigma;
  return Math.exp(-0.5 * q * q);
}

/** 二维值噪声（平滑插值，周期化哈希网格） */
export class ValueNoise2D {
  private readonly perm: Uint8Array;
  private readonly size = 256;

  constructor(seed: number) {
    const rng = mulberry32(seed);
    const p = new Uint8Array(this.size);
    for (let i = 0; i < this.size; i++) p[i] = i;
    // Fisher-Yates 洗牌
    for (let i = this.size - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    this.perm = p;
  }

  private hash(ix: number, iz: number): number {
    const m = this.size - 1;
    return this.perm[(this.perm[ix & m] + iz) & m] / 255;
  }

  /** 返回 0..1，坐标单位任意 */
  noise(x: number, z: number): number {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const sx = fx * fx * (3 - 2 * fx);
    const sz = fz * fz * (3 - 2 * fz);
    const v00 = this.hash(ix, iz);
    const v10 = this.hash(ix + 1, iz);
    const v01 = this.hash(ix, iz + 1);
    const v11 = this.hash(ix + 1, iz + 1);
    return lerp(lerp(v00, v10, sx), lerp(v01, v11, sx), sz);
  }

  /** 分形布朗运动，多倍频叠加，返回约 0..1 */
  fbm(x: number, z: number, octaves = 4, lacunarity = 2, gain = 0.5): number {
    let amp = 0.5;
    let freq = 1;
    let sum = 0;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.noise(x * freq, z * freq);
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / norm;
  }
}

/** 等距点之间的线性插值（用于时间序列采样） */
export function interp1(xs: number[], ys: number[], x: number): number {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  for (let i = 0; i < xs.length - 1; i++) {
    if (x >= xs[i] && x <= xs[i + 1]) {
      const t = (x - xs[i]) / (xs[i + 1] - xs[i]);
      return lerp(ys[i], ys[i + 1], t);
    }
  }
  return ys[ys.length - 1];
}

export function dist2(ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  return dx * dx + dz * dz;
}

export function hypot(e: number, n: number): number {
  return Math.sqrt(e * e + n * n);
}
