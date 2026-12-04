/*
  发布前的检查。每个测试对应一种「每一行都合法、整份却不对」的事故。
*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { findProblems, type ColumnFile } from "./guards.ts";

const limits = { minFirstCount: 5 };

/** 十行的小文件：radius 有两个空值，flag 有三个 1 */
function file(overrides: Partial<ColumnFile["columns"]> = {}): ColumnFile {
  const columns = {
    name: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"],
    radius: [1, 2, null, 4, 5, 6, null, 8, 9, 10],
    flag: [1, 1, 1, 0, 0, 0, 0, 0, 0, 0],
    ...overrides,
  };
  return { count: columns.name.length, columns };
}

test("和上一份一样：没有问题", () => {
  assert.deepEqual(findProblems(file(), file(), limits), []);
});

test("第一次采集：行数够就放行", () => {
  assert.deepEqual(findProblems(null, file(), limits), []);
});

test("第一次采集：行数不到下限就拒收", () => {
  const problems = findProblems(null, file(), { minFirstCount: 1000 });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /只有 10 行，低于下限 1000/);
});

test("行数比上一份少了一成以上：拒收", () => {
  const shorter: ColumnFile = {
    count: 8,
    columns: {
      name: ["a", "b", "c", "d", "e", "f", "g", "h"],
      radius: [1, 2, null, 4, 5, 6, null, 8],
      flag: [1, 1, 1, 0, 0, 0, 0, 0],
    },
  };
  const problems = findProblems(file(), shorter, limits);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /只有 8 行，低于下限 9/);
});

test("少了一颗（正常的撤销）：放行", () => {
  const withdrawn: ColumnFile = {
    count: 9,
    columns: {
      name: ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
      radius: [1, 2, null, 4, 5, 6, null, 8, 9],
      flag: [1, 1, 1, 0, 0, 0, 0, 0, 0],
    },
  };
  assert.deepEqual(findProblems(file(), withdrawn, limits), []);
});

test("某一列突然全是空值：拒收，而且说得出是哪一列", () => {
  const blank = file({ radius: new Array(10).fill(null) });
  const problems = findProblems(file(), blank, limits);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /「radius」列的空值从 20\.0% 涨到了 100\.0%/);
});

test("空值多了一点（一个百分点级别的正常波动）：放行", () => {
  const slightly = file({ radius: [1, 2, null, 4, 5, 6, null, 8, 9, null] });
  assert.deepEqual(findProblems(file(), slightly, limits), []);
});

test("标记列整体翻了（上游换了说法）：拒收", () => {
  const cleared = file({ flag: new Array(10).fill(0) });
  const problems = findProblems(file(), cleared, limits);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /「flag」列里标记为 1 的占比从 30\.0% 变成了 0\.0%/);
});

test("新加的列没有上一份可比：放行", () => {
  const widened = file({ extra: new Array(10).fill(null) });
  assert.deepEqual(findProblems(file(), widened, limits), []);
});

test("列的长度和行数对不上：拒收", () => {
  const ragged = file({ radius: [1, 2, 3] });
  const problems = findProblems(null, ragged, limits);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /「radius」列有 3 个值，行数却是 10/);
});
