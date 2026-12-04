/*
  采集入口：node scripts/collect/run.ts <来源> [--record]

  每个来源走同一条路：去上游取 → 校验 → 和上一份比 → 有变化才写文件。
  由 .github/workflows/collect.yml 定时跑；本地也能原样跑（npm run collect）。

  --record：采集的同时，把上游的响应抽样存成测试用的样本
  （scripts/collect/fixtures/）。改了查询的列之后要重新录一次，见 docs/数据采集.md。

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
import { findProblems } from "./lib/guards.ts";
import { createFetcher, type Fetcher } from "./lib/http.ts";
import { log } from "./lib/log.ts";
import { recordTo } from "./lib/replay.ts";
import {
  SAMPLE_EVERY,
  fetchExoplanets,
  sameData,
  sampleExoplanetRows,
  toDataFile,
} from "./sources/exoplanets.ts";
import type { ExoplanetFile } from "../../src/data/exoplanets.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DATA_DIR = path.join(ROOT, "public/data");
const FIXTURE_DIR = path.join(ROOT, "scripts/collect/fixtures");

/* 上游要求自动化客户端说明自己是谁、怎么联系。站点地址就是联系方式。 */
const USER_AGENT = "clarkebelt-collector/0.1 (+https://clarkebelt.org/)";

/* 第一次采集没有上一份可比时的行数下限。2026 年底表里有六千多行。 */
const MIN_FIRST_COUNT = 1000;

type RunOptions = {
  /** 顺手把上游的响应录成测试样本 */
  record: boolean;
};

async function readPrevious(file: string): Promise<ExoplanetFile | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as ExoplanetFile;
  } catch {
    return null;
  }
}

async function collectExoplanets({ record }: RunOptions): Promise<void> {
  const file = path.join(DATA_DIR, "exoplanets.json");

  let fetchText: Fetcher = createFetcher({ userAgent: USER_AGENT });
  if (record) {
    fetchText = recordTo(
      path.join(FIXTURE_DIR, "exoplanets.json"),
      fetchText,
      {
        sample: sampleExoplanetRows,
        note: `NASA Exoplanet Archive 真实响应的抽样：每 ${SAMPLE_EVERY} 行取一行，行内容原样。由 npm run collect -- exoplanets --record 生成，别手改。`,
      }
    );
  }

  log("系外行星：向 NASA Exoplanet Archive 取 pscomppars 整表");
  const planets = await fetchExoplanets(fetchText);
  log(`  取到 ${planets.length} 颗`);

  const previous = await readPrevious(file);
  const next = toDataFile(planets, new Date().toISOString());

  /*
    熔断：新数据和上一份比明显不对劲（行数少了一截、某一列突然空了……），
    就保留旧文件并让任务失败。具体查哪些，见 lib/guards.ts。
  */
  const problems = findProblems(previous, next, {
    minFirstCount: MIN_FIRST_COUNT,
  });
  if (problems.length > 0) {
    throw new Error(
      `这次采集到的数据不可信，旧文件保持不动：\n${problems.map(p => `  · ${p}`).join("\n")}`
    );
  }

  if (previous && sameData(previous, next)) {
    log("  和上一份相同，不写文件");
    return;
  }

  await mkdir(DATA_DIR, { recursive: true });
  // 不缩进：这个文件是给浏览器下载的，缩进会让它大出一截
  await writeFile(file, JSON.stringify(next) + "\n");

  const delta = previous ? planets.length - previous.count : planets.length;
  log(
    `  已写入 ${path.relative(ROOT, file)}（比上一份 ${delta >= 0 ? "+" : ""}${delta} 颗）`
  );
}

const SOURCES: Record<string, (options: RunOptions) => Promise<void>> = {
  exoplanets: collectExoplanets,
};

const args = process.argv.slice(2);
const name = args.find(arg => !arg.startsWith("--"));
const collect = name ? SOURCES[name] : undefined;

if (!collect) {
  console.error(
    `用法：node scripts/collect/run.ts <${Object.keys(SOURCES).join("|")}> [--record]`
  );
  process.exit(2);
}

await collect({ record: args.includes("--record") });
