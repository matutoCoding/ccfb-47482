// WebGL2 三维场景：地形网格、热泡体积着色、航线/航迹线条、轨道相机
import { TERRAIN_VERT, TERRAIN_FRAG, BUBBLE_VERT, BUBBLE_FRAG, LINE_VERT, LINE_FRAG } from './shaders';
import type { TerrainGrid, ThermalPoint } from '../core/types';
import type { ThermalField } from '../core/thermal';
import { SurfaceType } from '../core/types';
import { SURFACE_TABLE } from '../core/surfaces';
import { clamp } from '../core/math';

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`Shader 编译失败: ${gl.getShaderInfoLog(sh)}\n${src}`);
  }
  return sh;
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`Program 链接失败: ${gl.getProgramInfoLog(p)}`);
  }
  return p;
}

export interface OrbitCamera {
  target: [number, number, number];
  yaw: number;
  pitch: number;
  distance: number;
}

export class Fly3DScene {
  private gl: WebGL2RenderingContext;
  private terrainProg: WebGLProgram;
  private bubbleProg: WebGLProgram;
  private lineProg: WebGLProgram;
  private terrainVao: WebGLVertexArrayObject | null = null;
  private indexCount = 0;
  private bubbleVao: WebGLVertexArrayObject | null = null;
  private bubbleCount = 0;
  private lineVao: WebGLVertexArrayObject | null = null;
  private lineCount = 0;
  private heightScale = 1;
  private half = 0;
  timeSec = 0;
  showBubbles = true;
  camera: OrbitCamera = { target: [0, 1200, 0], yaw: 0.6, pitch: 0.5, distance: 16000 };

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.terrainProg = program(gl, TERRAIN_VERT, TERRAIN_FRAG);
    this.bubbleProg = program(gl, BUBBLE_VERT, BUBBLE_FRAG);
    this.lineProg = program(gl, LINE_VERT, LINE_FRAG);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.floor(this.canvas.clientWidth * dpr);
    const h = Math.floor(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  /** 上传地形（位置 + 地表颜色 + 法线由着色器导数计算） */
  uploadTerrain(terrain: TerrainGrid): void {
    const gl = this.gl;
    const { nx, nz, dx, elev, surface } = terrain;
    this.half = (terrain.sizeKm * 1000) / 2;
    // 垂直夸张：真实高差相对水平太小，视觉上压缩到合理范围
    this.heightScale = 1.6;

    const verts = new Float32Array(nx * nz * 7); // x y z r g b a
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const i = iz * nx + ix;
        const o = i * 7;
        const e = ix * dx - this.half;
        const n = this.half - iz * dx;
        verts[o] = e;
        verts[o + 1] = elev[i] * this.heightScale;
        verts[o + 2] = n;
        const [r, g, b] = SURFACE_TABLE[surface[i] as SurfaceType].color;
        verts[o + 3] = r / 255;
        verts[o + 4] = g / 255;
        verts[o + 5] = b / 255;
        verts[o + 6] = 1;
      }
    }
    const indices: number[] = [];
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const a = iz * nx + ix;
        const b = a + 1;
        const c = a + nx;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    this.indexCount = indices.length;

    this.terrainVao = gl.createVertexArray();
    gl.bindVertexArray(this.terrainVao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);
    const stride = 7 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 3 * 4);
    gl.bindVertexArray(null);
  }

  /** 上传热泡实例（每个热泡一个垂直拉长的圆柱代理体，片元着色器做核函数体积感） */
  uploadBubbles(field: ThermalField): void {
    const gl = this.gl;
    // 每实例: centerX, baseY, centerZ, radius, height, driftX, driftZ, climb, score, id(预留)
    const data = new Float32Array(field.points.length * 10);
    field.points.forEach((p, i) => {
      const o = i * 10;
      data[o] = p.e;
      data[o + 1] = p.elev * this.heightScale;
      data[o + 2] = p.n;
      data[o + 3] = p.diameter * 0.5;
      data[o + 4] = (p.top - p.elev) * this.heightScale;
      data[o + 5] = p.driftE;
      data[o + 6] = p.driftN;
      data[o + 7] = p.climb;
      data[o + 8] = p.score;
      data[o + 9] = p.id;
    });
    this.bubbleCount = field.points.length;

    // 圆柱代理：8 边柱，上下两环
    const seg = 8;
    const ring: number[] = [];
    for (let k = 0; k < seg; k++) {
      const ang = (k / seg) * Math.PI * 2;
      ring.push(Math.cos(ang), Math.sin(ang));
    }
    const cyl: number[] = [];
    for (let k = 0; k < seg; k++) {
      const k2 = (k + 1) % seg;
      // 侧面两个三角形（底/顶 y=0,1）
      cyl.push(ring[k * 2], 0, ring[k * 2 + 1], ring[k2 * 2], 0, ring[k2 * 2 + 1]);
      cyl.push(ring[k * 2], 1, ring[k * 2 + 1], ring[k2 * 2], 1, ring[k2 * 2 + 1]);
      cyl.push(ring[k * 2], 0, ring[k * 2 + 1], ring[k2 * 2], 1, ring[k2 * 2 + 1], ring[k * 2], 1, ring[k * 2 + 1]);
    }
    const cylVerts = new Float32Array(cyl);

    this.bubbleVao = gl.createVertexArray();
    gl.bindVertexArray(this.bubbleVao);

    const cylBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cylBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cylVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const instBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    const instStride = 10 * 4;
    for (let loc = 1; loc <= 4; loc++) {
      gl.enableVertexAttribArray(loc);
    }
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, instStride, 0);          // center+base
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, instStride, 3 * 4);      // radius
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, instStride, 4 * 4);      // height
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, instStride, 5 * 4);      // drift+climb+score
    gl.vertexAttribDivisor(1, 1);
    gl.vertexAttribDivisor(2, 1);
    gl.vertexAttribDivisor(3, 1);
    gl.vertexAttribDivisor(4, 1);
    gl.bindVertexArray(null);
  }

  /** 上传折线（航线/航迹），points: [x,y,z,...]，颜色归一化 */
  uploadLine(points: number[], color: [number, number, number], dashed = false): void {
    const gl = this.gl;
    const data = new Float32Array(points.length / 3 * 7);
    for (let i = 0; i < points.length / 3; i++) {
      const o = i * 7;
      data[o] = points[i * 3];
      data[o + 1] = points[i * 3 + 1];
      data[o + 2] = points[i * 3 + 2];
      data[o + 3] = color[0];
      data[o + 4] = color[1];
      data[o + 5] = color[2];
      data[o + 6] = dashed ? i % 2 : 1;
    }
    this.lineCount = points.length / 3;
    this.lineVao = gl.createVertexArray();
    gl.bindVertexArray(this.lineVao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 7 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 7 * 4, 3 * 4);
    gl.bindVertexArray(null);
  }

  private viewProj(): Float32Array {
    const c = this.camera;
    const cp = Math.cos(c.pitch);
    const eye: [number, number, number] = [
      c.target[0] + c.distance * cp * Math.sin(c.yaw),
      c.target[1] + c.distance * Math.sin(c.pitch),
      c.target[2] + c.distance * cp * Math.cos(c.yaw),
    ];
    const view = m4LookAt(eye, c.target, [0, 1, 0]);
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const proj = m4Perspective((50 * Math.PI) / 180, aspect, 50, 60000);
    return m4Mul(proj, view);
  }

  render(): void {
    const gl = this.gl;
    this.resize();
    gl.clearColor(0.08, 0.11, 0.16, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const vp = this.viewProj();

    // 地形
    if (this.terrainVao) {
      gl.useProgram(this.terrainProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.terrainProg, 'uVP'), false, vp);
      gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uHeightScale'), this.heightScale);
      gl.uniform3f(gl.getUniformLocation(this.terrainProg, 'uSunDir'), 0.5, 0.8, 0.3);
      gl.bindVertexArray(this.terrainVao);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
    }

    // 热泡（透明，关闭深度写入）
    if (this.bubbleVao && this.showBubbles && this.bubbleCount) {
      gl.useProgram(this.bubbleProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.bubbleProg, 'uVP'), false, vp);
      gl.uniform1f(gl.getUniformLocation(this.bubbleProg, 'uTime'), this.timeSec);
      gl.depthMask(false);
      gl.bindVertexArray(this.bubbleVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 24, this.bubbleCount);
      gl.depthMask(true);
    }

    // 线条
    if (this.lineVao && this.lineCount > 1) {
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, 'uVP'), false, vp);
      gl.bindVertexArray(this.lineVao);
      gl.drawArrays(gl.LINE_STRIP, 0, this.lineCount);
    }
    gl.bindVertexArray(null);
  }

  /** 相机轨道控制（由页面的指针事件调用） */
  orbit(dxPx: number, dyPx: number): void {
    this.camera.yaw -= dxPx * 0.006;
    this.camera.pitch = clamp(this.camera.pitch + dyPx * 0.005, 0.08, 1.35);
  }

  zoom(factor: number): void {
    this.camera.distance = clamp(this.camera.distance * factor, 1500, 40000);
  }

  panTarget(dxPx: number, dyPx: number): void {
    const s = this.camera.distance / 900;
    this.camera.target[0] -= dxPx * s * Math.cos(this.camera.yaw);
    this.camera.target[2] += dxPx * s * Math.sin(this.camera.yaw);
    this.camera.target[1] = clamp(this.camera.target[1] + dyPx * s, 0, 4000);
  }

  get thermalCount(): number {
    return this.bubbleCount;
  }
}

// ---- 最小矩阵库（列主序） ----
function m4Perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function m4LookAt(eye: number[], center: number[], up: number[]): Float32Array {
  const z = norm3([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
  const x = norm3(cross3(up, z));
  const y = cross3(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot3(x, eye), -dot3(y, eye), -dot3(z, eye), 1,
  ]);
}

function m4Mul(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1]
        + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function norm3(v: number[]): number[] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross3(a: number[], b: number[]): number[] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function dot3(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export type { ThermalPoint };
