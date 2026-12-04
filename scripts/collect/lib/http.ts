/*
  采集脚本访问上游的唯一出口。

  为什么包一层而不是到处直接 fetch：
  · 上游的规矩要在**一个地方**守住 —— 标明身份的 User-Agent、超时、
    失败后退避重试、被明确拒绝时立刻停手。散在各个来源里总会漏一个。
  · 来源模块只认 Fetcher 这个函数类型，不认 fetch 本身。测试时塞一个
    返回录好的样本的假 Fetcher 进去，就不用真的去敲上游的门。
*/

import { log } from "./log.ts";

/** 给一个地址，拿回响应正文。失败就抛错。 */
export type Fetcher = (url: string) => Promise<string>;

export type FetcherOptions = {
  /** 上游要求自动化客户端标明身份和联系方式 */
  userAgent: string;
  /** 单次请求的超时，毫秒 */
  timeoutMs?: number;
  /** 最多重试几次（不含第一次） */
  retries?: number;
  /** 第一次重试前等多久，之后每次翻倍，毫秒 */
  backoffMs?: number;
  /**
   * 真正发请求的那个函数，默认是全局的 fetch。留这个口子只为了测试：
   * 重试、退避、被拒就停这几条规矩，不该靠「真的把上游敲挂一次」来验证。
   */
  fetchImpl?: typeof fetch;
};

/** 上游用状态码明确说了「不」。这种错不重试 —— 再敲只会被拉黑。 */
export class UpstreamRefusedError extends Error {
  // 不写成 constructor(readonly status) —— node 直接跑 .ts 时不认参数属性
  readonly status: number;

  constructor(status: number, url: string) {
    super(`上游拒绝了请求：HTTP ${status} ${url}`);
    this.name = "UpstreamRefusedError";
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createFetcher(options: FetcherOptions): Fetcher {
  const {
    userAgent,
    timeoutMs = 60_000,
    retries = 2,
    backoffMs = 5_000,
    fetchImpl = fetch,
  } = options;

  return async url => {
    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        const wait = backoffMs * 2 ** (attempt - 1);
        log(`  第 ${attempt} 次重试，先等 ${wait / 1000} 秒`);
        await sleep(wait);
      }

      try {
        const response = await fetchImpl(url, {
          headers: { "user-agent": userAgent, accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (response.ok) return await response.text();

        /*
          4xx 是「你的请求有问题」或「你被限制了」，重试不会变好，
          而且有的上游（CelesTrak）明说了继续敲会封 IP。直接抛出去。
          5xx 是上游自己出了状况，值得等一等再试。
        */
        if (response.status < 500) {
          throw new UpstreamRefusedError(response.status, url);
        }
        lastError = new Error(`HTTP ${response.status} ${url}`);
      } catch (error) {
        if (error instanceof UpstreamRefusedError) throw error;
        // 超时、连接被掐断之类 —— 和 5xx 一样当作暂时性故障
        lastError = error;
      }
    }

    throw new Error(`请求失败，已重试 ${retries} 次：${url}`, {
      cause: lastError,
    });
  };
}
