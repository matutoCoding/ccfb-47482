// WebGL2 / GLSL ES 3.00 着色器源码

// ---------- 地形 ----------
export const TERRAIN_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aColor;
uniform mat4 uVP;
uniform float uHeightScale;
out vec4 vColor;
out vec3 vWorld;
void main() {
  vWorld = aPos;
  vColor = aColor;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const TERRAIN_FRAG = `#version 300 es
precision highp float;
in vec4 vColor;
in vec3 vWorld;
uniform vec3 uSunDir;
uniform float uHeightScale;
out vec4 frag;

// 屏幕空间导数求面法线（无需预计算法线缓冲）
void main() {
  vec3 dx = dFdx(vWorld);
  vec3 dz = dFdy(vWorld);
  vec3 n = normalize(cross(dz, dx));
  vec3 sun = normalize(uSunDir);
  float diff = max(dot(n, sun), 0.0);
  float ambient = 0.45;
  // 高程雾：越高越亮，越低越沉
  float h = clamp(vWorld.y / (3200.0 * uHeightScale), 0.0, 1.0);
  vec3 base = vColor.rgb * (ambient + diff * 0.65);
  vec3 haze = mix(vec3(0.55, 0.62, 0.72), vec3(0.92, 0.88, 0.78), h);
  vec3 col = mix(base, haze, 0.12 + (1.0 - h) * 0.18);
  frag = vec4(col, 1.0);
}`;

// ---------- 热泡（实例化圆柱代理 + 片元核函数体积感） ----------
export const BUBBLE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aCyl;      // 圆柱模板 x, y(0/1), z
layout(location=1) in vec3 aCenter;   // 实例: centerX, baseY, centerZ
layout(location=2) in float aRadius;
layout(location=3) in float aHeight;
layout(location=4) in vec4 aMeta;     // driftX, driftZ, climb, score
uniform mat4 uVP;
uniform float uTime;
out vec3 vLocal;      // 圆柱内局部坐标（径向 -1..1，纵向 0..1）
out vec3 vWorld;
flat out vec4 vMeta;
void main() {
  float t = aCyl.y;
  // 热泡柱随风倾斜：顶部中心偏移
  vec3 center = vec3(
    aCenter.x + aMeta.x * t * t,
    aCenter.y + aHeight * t,
    aCenter.z + aMeta.y * t * t
  );
  // 轻微脉动（热泡呼吸）
  float pulse = 1.0 + 0.06 * sin(uTime * 0.7 + aCenter.x * 0.01);
  vec3 pos = center + vec3(aCyl.x * aRadius * pulse, 0.0, aCyl.z * aRadius * pulse);
  vLocal = vec3(aCyl.x, t, aCyl.z);
  vWorld = pos;
  vMeta = aMeta;
  gl_Position = uVP * vec4(pos, 1.0);
}`;

export const BUBBLE_FRAG = `#version 300 es
precision highp float;
in vec3 vLocal;
in vec3 vWorld;
flat in vec4 vMeta; // driftX, driftZ, climb, score
uniform float uTime;
out vec4 frag;

// 热泡核函数：中心强、边缘弱、纵向先增后减（与 CPU 端 climbAtAltitude 呼应）
void main() {
  float radial = length(vLocal.xz);          // 0 中心 -> 1 柱面
  float t = vLocal.y;
  float core = smoothstep(1.0, 0.0, radial);
  core = pow(core, 1.6);
  float ramp = 0.45 + 0.55 * clamp(t / 0.25, 0.0, 1.0);
  float decay = 1.0 - 0.9 * smoothstep(0.78, 1.0, t);
  float vertical = ramp * decay;
  // 生命周期脉动（与 CPU bubbleActivity 同频，周期约 12-20 分钟这里用视觉快放）
  float life = 0.6 + 0.4 * sin(uTime * 0.9 + vMeta.w * 30.0);
  float intensity = core * vertical * life;

  // 颜色按评分：暖黄 -> 橙红
  vec3 cold = vec3(1.0, 0.85, 0.35);
  vec3 hot = vec3(1.0, 0.32, 0.18);
  vec3 col = mix(cold, hot, clamp(vMeta.z, 0.0, 1.0));

  float alpha = intensity * 0.42;
  if (alpha < 0.01) discard;
  // 柱面边缘加一圈描边光
  float rim = smoothstep(0.85, 1.0, radial) * 0.25 * vertical;
  frag = vec4(col + rim, clamp(alpha + rim, 0.0, 0.6));
}`;

// ---------- 线条（航线/航迹） ----------
export const LINE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aColor; // rgb + dashFlag
uniform mat4 uVP;
out vec4 vColor;
void main() {
  vColor = aColor;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const LINE_FRAG = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 frag;
void main() {
  if (vColor.a < 0.5) discard; // 虚线间隔
  frag = vec4(vColor.rgb, 0.95);
}`;
