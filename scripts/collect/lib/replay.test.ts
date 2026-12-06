/*
  录制与回放。要保证的只有三件事：录下来的能原样放出来、
  抽样只影响存下来的那份、样本过期了会明说。
*/
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { recordTo, replayFrom, type Recording } from "./replay.ts";

async function withTempFile(run: (file: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "replay-test-"));
  try {
    await run(path.join(dir, "nested", "sample.json"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const URL_A = "https://example.test/query?a=1";
const upstream = async () => JSON.stringify([{ n: 1 }, { n: 2 }, { n: 3 }]);

test("录下来的响应，回放时原样给出", async () => {
  await withTempFile(async file => {
    const live = await recordTo(file, upstream)(URL_A);
    const replayed = await replayFrom(file)(URL_A);
    assert.deepEqual(JSON.parse(replayed), JSON.parse(live));
  });
});

test("录制不改变交给调用方的正文，抽样只影响存下来的那份", async () => {
  await withTempFile(async file => {
    const record = recordTo(file, upstream, {
      sample: body => (body as unknown[]).slice(0, 1),
      note: "只留第一条",
    });
    assert.equal(JSON.parse(await record(URL_A)).length, 3);

    const saved = JSON.parse(await readFile(file, "utf8")) as Recording;
    assert.deepEqual(saved.body, [{ n: 1 }]);
    assert.equal(saved.url, URL_A);
    assert.equal(saved.note, "只留第一条");
  });
});

test("样本是为另一个地址录的：回放时报错，不拿旧样本硬答", async () => {
  await withTempFile(async file => {
    await recordTo(file, upstream)(URL_A);
    await assert.rejects(
      replayFrom(file)("https://example.test/query?a=2"),
      /需要重新录制/
    );
  });
});

test("没有样本文件：报错里说明要先录制", async () => {
  await withTempFile(async file => {
    await assert.rejects(replayFrom(file)(URL_A), /需要先录制一份/);
  });
});

test("上游返回的不是 JSON：不录制，正文照样交回去", async () => {
  await withTempFile(async file => {
    const record = recordTo(file, async () => "<VOTABLE>error</VOTABLE>");
    assert.equal(await record(URL_A), "<VOTABLE>error</VOTABLE>");
    await assert.rejects(readFile(file, "utf8"));
  });
});
