/*
  系外行星数据文件的形状。**采集脚本和图表组件共用这一份定义**：
  scripts/collect/sources/exoplanets.ts 按它写出 public/data/exoplanets.json，
  src/components/viz/ExoplanetAtlas.svelte 按它读。两边各写一份的话，
  哪天加一列，总有一边会忘。

  为什么按列存而不是一行一个对象：六千行 × 十个字段，按行存的话每个字段名
  要重复六千遍，文件大一倍多。按列存就是十个数组，gzip 之后再小一截，
  而且图表本来就是「拿两列出来当 x 和 y」。

  这个文件只放类型和纯函数，不依赖 astro: 或 node: 的任何东西 ——
  采集脚本是 node 直接跑的（类型由 node 自己抹掉），import 不了那些。
*/

/** 数据文件的格式版本。改了列的含义或删了列就 +1，图表据此拒绝读旧文件。 */
export const EXOPLANET_SCHEMA = 1;

export type ExoplanetFile = {
  schema: typeof EXOPLANET_SCHEMA;
  source: {
    name: string;
    url: string;
    table: string;
    /** 这份数据最后一次**发生变化**时的采集时间（ISO 8601，UTC） */
    fetchedAt: string;
  };
  count: number;
  /** 发现方法的原文（英文），按行星数从多到少排。columns.method 存的是这里的下标。 */
  methods: string[];
  columns: {
    name: string[];
    host: string[];
    method: number[];
    /** 发现年份 */
    year: number[];
    /** 轨道周期，天 */
    period: (number | null)[];
    /** 半径，地球半径 */
    radius: (number | null)[];
    /**
     * 这个半径是不是推算的：1 = 上游从质量按质量—半径关系换算的，0 = 实测
     * （或者根本没有半径）。没被凌星法看到过的行星基本都是 1。
     */
    radiusCalc: (0 | 1)[];
    /** 质量或 M·sin(i)，地球质量 */
    mass: (number | null)[];
    /** 平衡温度，K */
    eqt: (number | null)[];
    /** 轨道半长轴，au */
    sma: (number | null)[];
    /** 到太阳系的距离，秒差距 */
    dist: (number | null)[];
    /** 恒星的赤经，J2000，度 */
    ra: (number | null)[];
    /** 恒星的赤纬，J2000，度 */
    dec: (number | null)[];
  };
};

/*
  图上只分三组颜色。发现方法实际有十来种，但散点图里任意两种颜色都可能挨在
  一起，能同时保证色觉障碍读者分得清的颜色只有三种（校验过的结论，见
  ExoplanetAtlas.svelte 顶部）。所以前两大方法各占一色，其余合成「其他方法」，
  具体是哪一种在悬停提示和表格里写明。
*/
export const METHOD_GROUPS = ["transit", "rv", "other"] as const;
export type MethodGroup = (typeof METHOD_GROUPS)[number];

export function methodGroup(method: string): MethodGroup {
  if (method === "Transit") return "transit";
  if (method === "Radial Velocity") return "rv";
  return "other";
}

/** 发现方法的中文名。表里没有的方法原样显示英文，不猜。 */
const METHOD_ZH: Record<string, string> = {
  Transit: "凌星法",
  "Radial Velocity": "视向速度法",
  Microlensing: "微引力透镜",
  Imaging: "直接成像",
  "Transit Timing Variations": "凌星时刻变化",
  "Eclipse Timing Variations": "食时刻变化",
  "Orbital Brightness Modulation": "轨道亮度调制",
  "Pulsar Timing": "脉冲星计时",
  "Pulsation Timing Variations": "脉动时刻变化",
  Astrometry: "天体测量",
  "Disk Kinematics": "盘运动学",
};

export function methodLabel(method: string): string {
  return METHOD_ZH[method] ?? method;
}
