/*
  录制与回放：让测试用**真实的上游响应**，又不用每次都去敲上游的门。

  两个函数都是「Fetcher 套 Fetcher」（装饰器）：来源模块只认 Fetcher 这个
  函数类型，所以它分不出自己拿到的是真的、录着的、还是回放的 —— 测试跑的
  和线上跑的是同一份适配器代码，一行都不用为测试改。

    recordTo(file, inner)   照常去取，顺手把响应存成样本文件
    replayFrom(file)        不联网，直接答样本文件里的内容

  样本文件里记着它是为**哪个地址**录的。回放时地址对不上就报错，而不是
  拿旧样本硬答：给查询加了一列却忘了重新录，测试应当明说「样本过期了」，
  而不是在后面某个校验上报一个看不懂的错。

  只支持响应是 JSON 的上游（目前全是）。样本里存的是解析后的 JSON、带缩进，
  这样重新录制之后 git diff 能看出上游到底改了什么。
*/

import { log } from "./log.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Fetcher } from "./http.ts";

export type Recording = {
  /** 这份样本是为哪个请求录的 */
  url: string;
  /** 录制时间（ISO 8601，UTC） */
  recordedAt: string;
  /** 样本是怎么从完整响应里取出来的，给读文件的人看 */
  note: string;
  /** 上游响应（或它的抽样），解析后的 JSON */
  body: unknown;
};

export type RecordOptions = {
  /**
   * 从完整响应里取一部分存下来。上游整表有几 MB，没必要全进仓库。
   * 取出来的每一条都必须是**原样**的 —— 样本的价值就在于它是真的。
   */
  sample?: (body: unknown) => unknown;
  /** 写进样本文件的说明 */
  note?: string;
};

export function recordTo(
  file: string,
  inner: Fetcher,
  options: RecordOptions = {}
): Fetcher {
  const { sample = body => body, note = "完整响应" } = options;

  return async url => {
    const text = await inner(url);

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // 不是 JSON 就不录（多半是上游的报错页），正文照样交回去，让适配器去报那个错
      log("  响应不是 JSON，没有录制");
      return text;
    }

    const recording: Recording = {
      url,
      recordedAt: new Date().toISOString(),
      note,
      body: sample(body),
    };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(recording, null, 2) + "\n");
    log(`  已录制样本 ${file}`);

    return text;
  };
}

export function replayFrom(file: string): Fetcher {
  return async url => {
    let recording: Recording;
    try {
      recording = JSON.parse(await readFile(file, "utf8")) as Recording;
    } catch (cause) {
      throw new Error(`读不到样本文件 ${file}，需要先录制一份`, { cause });
    }
    if (recording.url !== url) {
      throw new Error(
        `样本是为另一个请求录的，需要重新录制。\n  样本：${recording.url}\n  现在：${url}`
      );
    }
    return JSON.stringify(recording.body);
  };
}
