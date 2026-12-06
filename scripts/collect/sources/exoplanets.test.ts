/*
  系外行星适配器的测试，喂的是**录下来的上游真实响应**
  （../fixtures/exoplanets.json，整表的等距抽样），不是手写的假数据 ——
  手写的假数据只能证明代码和我们的想象一致，证明不了和上游一致。

  样本过期了（改了查询的列）第一个测试会直接报「需要重新录制」：
  GitHub → Actions → Collect data → Run workflow，勾上「同时重新录制测试样本」。
*/
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { replayFrom, type Recording } from "../lib/replay.ts";
import { fetchExoplanets, sameData, toDataFile } from "./exoplanets.ts";

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/exoplanets.json"
);

type RawRow = Record<string, unknown> & { pl_name: string };

async function rawRows(): Promise<RawRow[]> {
  const recording = JSON.parse(await readFile(FIXTURE, "utf8")) as Recording;
  return recording.body as RawRow[];
}

/** 不看地址，直接答给定的行 —— 用来喂「在真实样本上改坏一处」的数据 */
const answering = (rows: unknown) => async () => JSON.stringify(rows);

test("回放真实样本：每一行都通过校验，转成站内的形状", async () => {
  const raw = await rawRows();
  const planets = await fetchExoplanets(replayFrom(FIXTURE));

  assert.ok(raw.length >= 30, "样本太小，重新录制");
  assert.equal(planets.length, raw.length, "真实样本里不该有被跳过的行");

  const thisYear = new Date().getUTCFullYear();
  for (const planet of planets) {
    assert.ok(planet.name && planet.host && planet.method);
    assert.ok(Number.isInteger(planet.year));
    assert.ok(planet.year >= 1988 && planet.year <= thisYear, planet.name);

    // 数值要么是 null，要么是保留四位有效数字之后的有限数
    for (const key of ["period", "radius", "mass", "eqt", "sma", "dist"] as const) {
      const value = planet[key];
      if (value === null) continue;
      assert.ok(Number.isFinite(value), `${planet.name}.${key}`);
      assert.equal(value, Number(value.toPrecision(4)), `${planet.name}.${key}`);
    }

    if (planet.ra !== null) assert.ok(planet.ra >= 0 && planet.ra <= 360);
    if (planet.dec !== null) assert.ok(planet.dec >= -90 && planet.dec <= 90);
  }
});

test("排序稳定：先按发现年份，再按名字", async () => {
  const planets = await fetchExoplanets(replayFrom(FIXTURE));
  for (let i = 1; i < planets.length; i++) {
    const a = planets[i - 1];
    const b = planets[i];
    assert.ok(
      a.year < b.year ||
        (a.year === b.year && a.name.localeCompare(b.name, "en") <= 0),
      `${a.name} 应当排在 ${b.name} 前面`
    );
  }
});

test("「半径是推算的」这个标记，和上游那一列的说法对得上", async () => {
  const raw = new Map((await rawRows()).map(row => [row.pl_name, row]));
  const planets = await fetchExoplanets(replayFrom(FIXTURE));

  for (const planet of planets) {
    const row = raw.get(planet.name)!;
    const upstreamSaysCalculated =
      row.pl_rade !== null &&
      /calculated/i.test(String(row.pl_rade_reflink ?? ""));
    assert.equal(planet.radiusCalc, upstreamSaysCalculated, planet.name);
  }

  /*
    样本里两种都得有。要是哪天全成了 false，多半是上游换了说法、
    关键词认不出来了 —— 图上会把推算值当实测画，而且不会有任何报错。
  */
  assert.ok(planets.some(planet => planet.radiusCalc), "样本里没有推算的半径");
  assert.ok(planets.some(planet => !planet.radiusCalc), "样本里没有实测的半径");
});

test("toDataFile：每一列都和行数对齐，发现方法按数量从多到少", async () => {
  const planets = await fetchExoplanets(replayFrom(FIXTURE));
  const file = toDataFile(planets, "2026-01-01T00:00:00.000Z");

  assert.equal(file.count, planets.length);
  for (const [name, values] of Object.entries(file.columns)) {
    assert.equal(values.length, file.count, `「${name}」列`);
  }

  // method 列存的是 methods 的下标，要能指回原文
  planets.forEach((planet, i) => {
    assert.equal(file.methods[file.columns.method[i]], planet.method);
  });

  const counts = file.methods.map(
    method => planets.filter(planet => planet.method === method).length
  );
  for (let i = 1; i < counts.length; i++) {
    assert.ok(counts[i - 1] >= counts[i], "方法没有按数量排序");
  }
});

test("sameData：只有采集时间不同算相同，数据变了算不同", async () => {
  const planets = await fetchExoplanets(replayFrom(FIXTURE));
  const monday = toDataFile(planets, "2026-01-05T03:17:00.000Z");
  const nextMonday = toDataFile(planets, "2026-01-12T03:17:00.000Z");
  assert.equal(sameData(monday, nextMonday), true);

  const withoutLast = toDataFile(planets.slice(0, -1), monday.source.fetchedAt);
  assert.equal(sameData(monday, withoutLast), false);
});

test("没有发现年份的行被跳过，其余照常", async () => {
  const raw = await rawRows();
  const damaged = raw.map((row, i) => (i === 0 ? { ...row, disc_year: null } : row));
  const planets = await fetchExoplanets(answering(damaged));
  assert.equal(planets.length, raw.length - 1);
  assert.ok(!planets.some(planet => planet.name === raw[0].pl_name));
});

test("数值列里出现收不下来的东西：整次采集失败，而不是图上悄悄少一个点", async () => {
  const raw = await rawRows();
  const damaged = raw.map((row, i) => (i === 0 ? { ...row, pl_rade: "N/A" } : row));
  await assert.rejects(fetchExoplanets(answering(damaged)), /不是数字/);
});

test("上游少给了一列：整次采集失败", async () => {
  const raw = await rawRows();
  const damaged = raw.map(({ hostname: _dropped, ...rest }) => rest);
  await assert.rejects(fetchExoplanets(answering(damaged)));
});

test("上游返回的不是 JSON（TAP 出错时给的是一段 XML）：报错里带上正文开头", async () => {
  await assert.rejects(
    fetchExoplanets(async () => "<VOTABLE><INFO>ERROR</INFO></VOTABLE>"),
    /不是 JSON，开头是：<VOTABLE>/
  );
});
