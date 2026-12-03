/*
  采集入口：node scripts/collect/run.ts <来源>

  每个来源走同一条路：去上游取 → 校验 → 和上一份比 → 有变化才写文件。
  由 .github/workflows/collect.yml 定时跑；本地也能原样跑（npm run collect）。

  为什么是 node 直接跑 .ts：node 22.18 起会自己抹掉类型标注，不需要 tsx
  之类的运行器 —— 少一个依赖。代价是只能用「抹掉就是合法 JS」的语法
  （没有 enum、没有参数属性），以及 import 要写全 .ts 后缀。

  写出来的文件放在 public/data/ 里、随仓库提交。这是试验阶段的做法：
  不需要任何云端存储，数据的每次变化在 git 历史里都看得见。数据量大了
  之后再换成对象存储，届时只改这里的「写到哪」，来源模块不用动。
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFetcher } from "./lib/http.ts";
import {
  fetchExoplanets,
  sameData,
  toDataFile,
} from "./sources/exoplanets.ts";
import type { ExoplanetFile } from "../../src/data/exoplanets.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DATA_DIR = path.join(ROOT, "public/data");

/* 上游要求自动化客户端说明自己是谁、怎么联系。站点地址就是联系方式。 */
const USER_AGENT = "clarkebelt-collector/0.1 (+https://clarkebelt.org/)";

/*
  熔断线：新数据的行数不到上一份的九成，就认为上游这次返回的东西不对
  （查询被截断、表在维护……），保留旧文件并让任务失败。
  已确认的系外行星偶尔会被撤销，但一次少一成是不可能的。
*/
const MIN_KEEP_RATIO = 0.9;
/* 第一次采集没有上一份可比时的下限。2026 年底表里有六千多行。 */
const MIN_FIRST_COUNT = 1000;

async function readPrevious(file: string): Promise<ExoplanetFile | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as ExoplanetFile;
  } catch {
    return null;
  }
}

async function collectExoplanets(): Promise<void> {
  const file = path.join(DATA_DIR, "exoplanets.json");
  const fetchText = createFetcher({ userAgent: USER_AGENT });

  console.log("系外行星：向 NASA Exoplanet Archive 取 pscomppars 整表");
  const planets = await fetchExoplanets(fetchText);
  console.log(`  取到 ${planets.length} 颗`);

  const previous = await readPrevious(file);
  const floor = previous
    ? Math.floor(previous.count * MIN_KEEP_RATIO)
    : MIN_FIRST_COUNT;
  if (planets.length < floor) {
    throw new Error(
      `只取到 ${planets.length} 颗，低于下限 ${floor}。上游这次的返回不可信，旧文件保持不动。`
    );
  }

  const next = toDataFile(planets, new Date().toISOString());

  if (previous && sameData(previous, next)) {
    console.log("  和上一份相同，不写文件");
    return;
  }

  await mkdir(DATA_DIR, { recursive: true });
  // 不缩进：这个文件是给浏览器下载的，缩进会让它大出一截
  await writeFile(file, JSON.stringify(next) + "\n");

  const delta = previous ? planets.length - previous.count : planets.length;
  console.log(
    `  已写入 ${path.relative(ROOT, file)}（比上一份 ${delta >= 0 ? "+" : ""}${delta} 颗）`
  );
}

const SOURCES: Record<string, () => Promise<void>> = {
  exoplanets: collectExoplanets,
};

const name = process.argv[2];
const collect = name ? SOURCES[name] : undefined;

if (!collect) {
  console.error(`用法：node scripts/collect/run.ts <${Object.keys(SOURCES).join("|")}>`);
  process.exit(2);
}

await collect();
