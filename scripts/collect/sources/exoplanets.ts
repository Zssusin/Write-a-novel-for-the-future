/*
  来源：NASA Exoplanet Archive 的 TAP 接口。
  文档 https://exoplanetarchive.ipac.caltech.edu/docs/TAP/usingTAP.html

  取的是 pscomppars（Planetary Systems Composite Parameters）—— 每颗已确认
  行星**一行**，各个参数取自不同文献里最好的那个值，缺的由数据库推算补上。
  另一张表 ps 是每篇文献一行，同一颗行星会出现很多次，不适合直接画图。

  ⚠️ 「推算补上」这一点会反映在图上：没被凌星法看到过的行星没有实测半径，
  表里的半径是上游按 Chen & Kipping (2017) 的质量—半径关系从质量换算的
  （https://exoplanetarchive.ipac.caltech.edu/docs/pscp_calc.html）。
  哪些值是算出来的，上游写在对应的 *_reflink 列里（"Calculated Value"）。
  我们把半径的这个标记带下来（radiusCalc 列），图上据此画成空心，
  图表页的说明文字里也交代了这件事 —— 改列的时候别把这两处弄丢。

  这个模块做三件事，对应三个导出：
    fetchExoplanets  去上游取，校验每一行，转成站内的形状（适配器）
    toDataFile       把行转成按列存的数据文件（发布）
    sameData         和上一份比，判断数据本身有没有变

  另外还有 sampleExoplanetRows：录制测试样本时，从整表里抽一小部分出来。
*/

import { log } from "../lib/log.ts";
import { z } from "astro/zod";
import type { Fetcher } from "../lib/http.ts";
import {
  EXOPLANET_SCHEMA,
  type ExoplanetFile,
} from "../../../src/data/exoplanets.ts";

const TAP_ENDPOINT = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync";
const TABLE = "pscomppars";

/* 上游的列名 → 含义见 https://exoplanetarchive.ipac.caltech.edu/docs/API_PS_columns.html */
const COLUMNS = [
  "pl_name",
  "hostname",
  "discoverymethod",
  "disc_year",
  "pl_orbper",
  "pl_rade",
  "pl_rade_reflink",
  "pl_bmasse",
  "pl_eqt",
  "pl_orbsmax",
  "sy_dist",
  "ra",
  "dec",
] as const;

/*
  数值列。上游的 JSON 里缺测是 null，但别指望它永远如此 —— 空字符串、
  字符串形式的数字都当合法输入收下来，统一成 number | null。
  收不下来的（比如 "N/A"）会让校验失败：宁可采集报错，也不要图上悄悄少点。
*/
const nullableNumber = z
  .union([z.number(), z.string(), z.null()])
  .transform((value, ctx) => {
    if (value === null || value === "") return null;
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(n)) {
      ctx.addIssue({ code: "custom", message: `不是数字：${value}` });
      return z.NEVER;
    }
    return n;
  });

const UpstreamRow = z.object({
  pl_name: z.string().min(1),
  hostname: z.string().min(1),
  discoverymethod: z.string().min(1),
  disc_year: nullableNumber,
  pl_orbper: nullableNumber,
  pl_rade: nullableNumber,
  // 一段 HTML 链接，指向给出这个值的文献；推算的值写的是 "Calculated Value"
  pl_rade_reflink: z.string().nullable(),
  pl_bmasse: nullableNumber,
  pl_eqt: nullableNumber,
  pl_orbsmax: nullableNumber,
  sy_dist: nullableNumber,
  ra: nullableNumber,
  dec: nullableNumber,
});

/** 站内的行星记录。字段名和单位从这里起由我们自己定，不再跟着上游走。 */
export type Planet = {
  name: string;
  host: string;
  method: string;
  year: number;
  period: number | null;
  radius: number | null;
  /** 半径不是实测的，是上游从质量推算的 */
  radiusCalc: boolean;
  mass: number | null;
  eqt: number | null;
  sma: number | null;
  dist: number | null;
  /** 恒星在天球上的位置（赤经、赤纬，J2000，度） */
  ra: number | null;
  dec: number | null;
};

/*
  保留四位有效数字。上游有的值带十几位小数（换算出来的），画图用不着，
  而文件要被每个访客下载。四位对对数坐标上的一个 5 像素的点绰绰有余。
*/
function round(value: number | null): number | null {
  if (value === null) return null;
  return Number(value.toPrecision(4));
}

/*
  上游的写法是 <a refstr=CALCULATED_VALUE href=...>Calculated Value</a>。
  不去解析这段 HTML，只认里面有没有 calculated 这个词 —— 上游改个属性顺序、
  换个链接地址都不会影响判断。
*/
function isCalculated(reflink: string): boolean {
  return /calculated/i.test(reflink);
}

/*
  角度保留两位小数（0.01°）。不能用上面那个「四位有效数字」：赤经最大 360，
  四位有效数字只剩 0.1° 的精度，而开普勒那片天区里的恒星彼此只隔零点几度。
  0.01° 在一千秒差距外是 0.17 秒差距，比距离本身的误差小得多。
*/
function roundAngle(value: number | null): number | null {
  if (value === null) return null;
  return Math.round(value * 100) / 100;
}

export async function fetchExoplanets(fetchText: Fetcher): Promise<Planet[]> {
  const query = `select ${COLUMNS.join(",")} from ${TABLE}`;
  const url = `${TAP_ENDPOINT}?query=${encodeURIComponent(query)}&format=json`;

  const body = await fetchText(url);

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // TAP 出错时返回的是一段 VOTable XML，状态码却可能是 200
    throw new Error(`上游返回的不是 JSON，开头是：${body.slice(0, 200)}`);
  }

  const rows = z.array(UpstreamRow).parse(json);

  const planets: Planet[] = [];
  let withoutYear = 0;
  for (const row of rows) {
    // 没有发现年份的行没法放上时间轴。正常情况下一行都不该有，有就数出来。
    if (row.disc_year === null) {
      withoutYear++;
      continue;
    }
    planets.push({
      name: row.pl_name,
      host: row.hostname,
      method: row.discoverymethod,
      year: row.disc_year,
      period: round(row.pl_orbper),
      radius: round(row.pl_rade),
      radiusCalc:
        row.pl_rade !== null && isCalculated(row.pl_rade_reflink ?? ""),
      mass: round(row.pl_bmasse),
      eqt: round(row.pl_eqt),
      sma: round(row.pl_orbsmax),
      dist: round(row.sy_dist),
      ra: roundAngle(row.ra),
      dec: roundAngle(row.dec),
    });
  }
  if (withoutYear > 0) {
    log(`  跳过 ${withoutYear} 行：没有发现年份`);
  }

  /*
    排序是为了让文件**稳定**：上游不保证返回顺序，不排的话每次采集出来的
    文件 diff 都是满屏的行移动，看不出到底新增了哪几颗。
  */
  planets.sort((a, b) => a.year - b.year || a.name.localeCompare(b.name, "en"));

  return planets;
}

export function toDataFile(planets: Planet[], fetchedAt: string): ExoplanetFile {
  const counts = new Map<string, number>();
  for (const planet of planets) {
    counts.set(planet.method, (counts.get(planet.method) ?? 0) + 1);
  }
  // 数量相同时按名字排，同样是为了文件稳定
  const methods = [...counts.keys()].sort(
    (a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b, "en")
  );
  const methodIndex = new Map(methods.map((method, index) => [method, index]));

  return {
    schema: EXOPLANET_SCHEMA,
    source: {
      name: "NASA Exoplanet Archive",
      url: "https://exoplanetarchive.ipac.caltech.edu/",
      table: TABLE,
      fetchedAt,
    },
    count: planets.length,
    methods,
    columns: {
      name: planets.map(p => p.name),
      host: planets.map(p => p.host),
      method: planets.map(p => methodIndex.get(p.method)!),
      year: planets.map(p => p.year),
      period: planets.map(p => p.period),
      radius: planets.map(p => p.radius),
      radiusCalc: planets.map(p => (p.radiusCalc ? 1 : 0)),
      mass: planets.map(p => p.mass),
      eqt: planets.map(p => p.eqt),
      sma: planets.map(p => p.sma),
      dist: planets.map(p => p.dist),
      ra: planets.map(p => p.ra),
      dec: planets.map(p => p.dec),
    },
  };
}

/*
  录制测试样本时用：整表六千多行、几 MB，没必要全进仓库。
  每隔固定行数取一行，取出来的行**原样不动** —— 上游按行星名排序，
  等距抽样能把各种发现方法、缺测的情况都带上几条。

  步长是定死的而不是「凑够多少条」：这样上游加了新行星之后重新录制，
  样本里大部分还是原来那些行，diff 看得出真正变了的是什么。
*/
export const SAMPLE_EVERY = 97;

export function sampleExoplanetRows(body: unknown): unknown {
  if (!Array.isArray(body)) return body;
  return body.filter((_, index) => index % SAMPLE_EVERY === 0);
}

/** 两份文件的**数据**是否相同。source.fetchedAt 不算 —— 那是采集时间，每次都不一样。 */
export function sameData(a: ExoplanetFile, b: ExoplanetFile): boolean {
  return (
    a.schema === b.schema &&
    JSON.stringify(a.methods) === JSON.stringify(b.methods) &&
    JSON.stringify(a.columns) === JSON.stringify(b.columns)
  );
}
