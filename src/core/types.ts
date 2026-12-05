// 全局领域类型定义：场地 / 地形 / 气象 / 热力 / 航线 / IGC / 日志

/** 地表覆盖类型（决定反照率、热容量、蒸发与导热参数） */
export enum SurfaceType {
  Forest = 0,    // 森林：热容大、升温慢
  Cropland = 1,  // 农田
  Grassland = 2, // 草地
  BareSoil = 3,  // 裸土：经典热气流触发面
  Rock = 4,      // 岩石：比热容小、升温极快
  Urban = 5,     // 城镇/硬化地面
  Water = 6,     // 水面：基本不产生热气流
  Sand = 7,      // 沙地
}

export interface SurfaceInfo {
  type: SurfaceType;
  name: string;
  /** 反照率 0-1 */
  albedo: number;
  /** 体积热容量 J/(m^3·K) */
  heatCapacity: number;
  /** 表层导热系数 W/(m·K) */
  conductivity: number;
  /** 蒸发耗热系数 0-1（水面/湿润农田高） */
  evaporativeFraction: number;
  /** 渲染颜色 [r,g,b] 0-255 */
  color: [number, number, number];
}

/** 飞行场配置：地形由 seed 确定性生成，也支持导入外部地形 JSON 覆盖 */
export interface SiteConfig {
  id: string;
  name: string;
  /** 场地中心经纬度 */
  lat: number;
  lon: number;
  /** 场地边长 km（正方形） */
  sizeKm: number;
  /** 地形网格分辨率（格点数） */
  nx: number;
  nz: number;
  /** 确定性生成种子 */
  seed: number;
  /** 起飞点（场地局部东向/北向坐标，米） */
  takeoff: { e: number; n: number };
  /** 地形风格参数 */
  terrain: TerrainStyle;
  /** 地表斑块参数 */
  surfaces: SurfacePatch[];
  /** 默认气象 */
  defaultWeather: WeatherParams;
  notes?: string;
}

export interface TerrainStyle {
  /** 基准海拔 m */
  baseElev: number;
  /** 山地起伏幅度 m */
  relief: number;
  /** 主山脊走向（度，0=东西走向的脊？用方位角表示） */
  ridgeAngleDeg: number;
  /** 脊线数量 */
  ridgeCount: number;
  /** 河谷下切深度 m */
  valleyDepth: number;
}

export interface SurfacePatch {
  type: SurfaceType;
  /** 斑块中心（局部米） */
  e: number;
  n: number;
  /** 椭圆半径（米） */
  rx: number;
  ry: number;
}

export interface TerrainGrid {
  siteId: string;
  nx: number;
  nz: number;
  /** 格距 m */
  dx: number;
  sizeKm: number;
  /** 海拔 MSL，长度 nx*nz，行优先 [iz*nx+ix] */
  elev: Float32Array;
  /** 地表类型，长度 nx*nz */
  surface: Uint8Array;
  minElev: number;
  maxElev: number;
  /** 坡度（度）与坡向（度，朝向，北=0 顺时针） */
  slope: Float32Array;
  aspect: Float32Array;
}

export interface WeatherParams {
  /** 本地日期 YYYY-MM-DD */
  date: string;
  /** 本地小时（小数，如 13.5） */
  hour: number;
  /** 2m 气温 °C */
  tempC: number;
  /** 露点 °C */
  dewpointC: number;
  /** 气压 hPa */
  pressureHpa: number;
  /** 地面风速 m/s */
  windSpeed: number;
  /** 风向（气象角度，来风方向，北=0 顺时针） */
  windDirDeg: number;
  /** 环境递减率 K/km（干绝热≈9.8，常用 6.5-8） */
  lapseRateKkm: number;
  /** 云量 0-1（削弱日照、压制热气流顶） */
  cloudCover: number;
}

/** 单格点受热诊断结果 */
export interface HeatingGrid {
  /** 净辐射 W/m² */
  netRadiation: Float32Array;
  /** 地表相对气温的温差 K（感热驱动量） */
  surfaceTempAnomaly: Float32Array;
  /** 感热通量 W/m² */
  sensibleHeat: Float32Array;
  /** 日照入射角余弦（考虑坡度坡向） */
  cosIncidence: Float32Array;
}

/** 热气流触发点（一个热泡的地面源头） */
export interface ThermalPoint {
  id: number;
  /** 场地局部坐标 m */
  e: number;
  n: number;
  /** 源头海拔 MSL m */
  elev: number;
  /** 核心上升率 m/s */
  climb: number;
  /** 热泡直径 m */
  diameter: number;
  /** 云底高度 MSL m */
  cloudbase: number;
  /** 可爬升到的最高高度 MSL m */
  top: number;
  /** 触发综合评分 0-1 */
  score: number;
  /** 网格索引 */
  ix: number;
  iz: number;
  /** 该热泡随高度的风偏移（东/北 m，到云底） */
  driftE: number;
  driftN: number;
}

export interface Waypoint {
  id: string;
  name: string;
  /** 场地局部坐标 m */
  e: number;
  n: number;
}

export interface Route {
  id: string;
  name: string;
  siteId: string;
  waypoints: Waypoint[];
  /** 规划用滑翔比（L/D） */
  glideRatio: number;
  /** 安全高度余量 m（每段接地判定额外保留） */
  safetyMargin: number;
  createdAt: number;
  updatedAt: number;
  notes?: string;
}

/** 单段航段可达性结果 */
export interface LegResult {
  fromIndex: number;
  toIndex: number;
  distanceM: number;
  /** 直线所需滑翔比 */
  requiredGlide: number;
  /** 段内最低地形海拔 MSL */
  minGround: number;
  maxGround: number;
  /** 起点最佳可爬高度（云底受限） */
  startCeiling: number;
  /** 纯滑翔到达点高度 MSL（不含热气流） */
  glideArrivalAlt: number;
  /** 不补热能否到达（含安全余量） */
  reachable: boolean;
  /** 段内可借助的热气流（按评分） */
  helperThermals: ThermalPoint[];
  /** 借助热气流后的预计到达高度 MSL */
  bestArrivalAlt: number;
}

export interface RouteAnalysis {
  routeId: string;
  legs: LegResult[];
  /** 全程是否可达 */
  overallReachable: boolean;
  /** 终点预计到达高度 MSL */
  finalArrivalAlt: number;
  /** 总航程 km */
  totalDistanceKm: number;
  /** 可达热气流 id 集合（可达域） */
  reachableThermalIds: number[];
  /** 每个航点的预计到达高度 MSL */
  waypointAlts: number[];
}

export interface IgcFix {
  /** 相对起飞的秒数 */
  tSec: number;
  lat: number;
  lon: number;
  /** GPS 高度 MSL m */
  altGps: number;
  /** 气压高度 m（无则同 GPS） */
  altPressure: number;
}

export interface IgcTrack {
  fileName: string;
  pilot: string;
  glider: string;
  siteId?: string;
  date: string;
  fixes: IgcFix[];
}

export interface FlightLog {
  id: string;
  fileName: string;
  pilot: string;
  glider: string;
  siteId: string;
  date: string;
  durationSec: number;
  maxAltMsl: number;
  maxGainM: number;
  distanceKm: number;
  /** 三角/往返等闭合距离 km */
  triangleKm: number;
  thermalCount: number;
  avgClimb: number;
  totalTrack: IgcFix[];
  source: 'demo' | 'imported';
  createdAt: number;
  /** 与预报对比的验证结果（导入或生成时计算） */
  validation?: TrackValidation;
}

export interface TrackValidation {
  /** 实际触发热气流数中，距预报触发点 < 匹配半径的比例 */
  triggerPrecision: number;
  /** 预报可达域内的航迹点比例 */
  reachableCoverage: number;
  /** 终点是否落在预报可达包线内 */
  landingInsideEnvelope: boolean;
  /** 实际最大高度 vs 预报云底平均偏差 m */
  cloudbaseErrorM: number;
  /** 综合吻合度 0-1 */
  overallScore: number;
  matchedThermals: number;
  observedThermals: number;
}

/** 3D 视图里的热泡实例（随时间演化） */
export interface Bubble {
  thermal: ThermalPoint;
  /** 出生后秒数 */
  age: number;
  /** 周期 s */
  period: number;
}
