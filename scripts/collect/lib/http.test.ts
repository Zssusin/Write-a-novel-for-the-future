/*
  访问上游的规矩：标明身份、5xx 和断线要退避重试、4xx 立刻停手。
  这几条写错了的后果是被上游拉黑，所以不能靠「上线了看看」来验证。
  测试里塞一个假的 fetch 进去，一次真请求都不发。
*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFetcher, UpstreamRefusedError } from "./http.ts";

/** 按顺序给出预先排好的响应，并记下每次是怎么被调用的 */
function fakeFetch(responses: (Response | Error)[]) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: init?.headers as Record<string, string>,
    });
    const next = responses.shift();
    if (!next) throw new Error("假 fetch 被多调了一次");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { impl, calls };
}

// 测试里不真的等：退避时间设成 0
const quick = { userAgent: "test-agent/1.0", backoffMs: 0 };

test("成功时返回正文，并带上标明身份的 User-Agent", async () => {
  const { impl, calls } = fakeFetch([new Response("hello")]);
  const fetchText = createFetcher({ ...quick, fetchImpl: impl });

  assert.equal(await fetchText("https://example.test/a"), "hello");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["user-agent"], "test-agent/1.0");
});

test("5xx 会重试，之后成功就算成功", async () => {
  const { impl, calls } = fakeFetch([
    new Response("", { status: 503 }),
    new Response("ok"),
  ]);
  const fetchText = createFetcher({ ...quick, fetchImpl: impl });

  assert.equal(await fetchText("https://example.test/a"), "ok");
  assert.equal(calls.length, 2);
});

test("连接断了也当作暂时性故障重试", async () => {
  const { impl, calls } = fakeFetch([
    new TypeError("fetch failed"),
    new Response("ok"),
  ]);
  const fetchText = createFetcher({ ...quick, fetchImpl: impl });

  assert.equal(await fetchText("https://example.test/a"), "ok");
  assert.equal(calls.length, 2);
});

test("4xx 立刻停手，一次都不重试", async () => {
  const { impl, calls } = fakeFetch([
    new Response("", { status: 429 }),
    new Response("不该走到这里"),
  ]);
  const fetchText = createFetcher({ ...quick, fetchImpl: impl });

  await assert.rejects(fetchText("https://example.test/a"), error => {
    assert.ok(error instanceof UpstreamRefusedError);
    assert.equal(error.status, 429);
    return true;
  });
  assert.equal(calls.length, 1);
});

test("重试次数用完就放弃，总共只发 1 + retries 次", async () => {
  const { impl, calls } = fakeFetch([
    new Response("", { status: 500 }),
    new Response("", { status: 502 }),
    new Response("", { status: 503 }),
    new Response("不该走到这里"),
  ]);
  const fetchText = createFetcher({ ...quick, retries: 2, fetchImpl: impl });

  await assert.rejects(fetchText("https://example.test/a"), /已重试 2 次/);
  assert.equal(calls.length, 3);
});
