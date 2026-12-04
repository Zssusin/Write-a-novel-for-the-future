/*
  发布前的最后一道检查：新采集到的这份数据，和上一份比，像不像话。

  适配器里的校验（zod）管的是**每一行**的形状对不对。这里管的是**整份**数据
  有没有出怪事 —— 每一行都合法、但整体明显不对的情况：

    · 行数少了一截         查询被截断、上游的表在维护
    · 某一列突然空了一大片  上游改了列名或含义，值全成了 null（null 本身是合法的）
    · 某个标记整体翻了      比如「半径是推算的」靠的是上游一段文字里的关键词，
                           上游换个说法，这一列就会悄悄全变成 0

  这些都不会让校验失败，也不会让行数变化，画出来的图却是错的，而且没人会发现。
  所以宁可拒收、让定时任务红一次：旧数据留在线上，比发布一份错的好。

  这个文件只有纯函数，不碰文件和网络，测试直接喂数据进来。
*/

/** 按列存的数据文件。各个来源的文件形状不同，这里只用到它们共有的这两项。 */
export type ColumnFile = {
  count: number;
  columns: Record<string, readonly unknown[]>;
};

export type GuardLimits = {
  /** 第一次采集（没有上一份可比）时，至少要有多少行 */
  minFirstCount: number;
  /** 行数至少要有上一份的多少（比例） */
  minKeepRatio?: number;
  /** 一列里空值的占比，最多允许比上一份高多少（百分点，0.1 = 十个百分点） */
  maxNullRise?: number;
  /** 0/1 标记列里 1 的占比，最多允许变化多少（百分点，两个方向都算） */
  maxFlagShift?: number;
};

const share = (values: readonly unknown[], test: (value: unknown) => boolean) =>
  values.length === 0 ? 0 : values.filter(test).length / values.length;

const isFlagColumn = (values: readonly unknown[]) =>
  values.length > 0 && values.every(value => value === 0 || value === 1);

const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`;

/**
 * 找出新数据里不对劲的地方。返回空数组就是可以发布；
 * 否则每一项是一句给人看的话，说明哪里不对。
 */
export function findProblems(
  previous: ColumnFile | null,
  next: ColumnFile,
  limits: GuardLimits
): string[] {
  const {
    minFirstCount,
    minKeepRatio = 0.9,
    maxNullRise = 0.1,
    maxFlagShift = 0.1,
  } = limits;
  const problems: string[] = [];

  // 文件自己要对得上：每一列的长度都等于行数
  for (const [name, values] of Object.entries(next.columns)) {
    if (values.length !== next.count) {
      problems.push(
        `「${name}」列有 ${values.length} 个值，行数却是 ${next.count}`
      );
    }
  }

  const floor = previous
    ? Math.floor(previous.count * minKeepRatio)
    : minFirstCount;
  if (next.count < floor) {
    problems.push(`只有 ${next.count} 行，低于下限 ${floor}`);
  }

  // 下面两项要和上一份比。上一份里没有的列是新加的，没得比，放行
  if (previous) {
    for (const [name, values] of Object.entries(next.columns)) {
      const before = previous.columns[name];
      if (!before) continue;

      const nullBefore = share(before, value => value === null);
      const nullNow = share(values, value => value === null);
      if (nullNow - nullBefore > maxNullRise) {
        problems.push(
          `「${name}」列的空值从 ${percent(nullBefore)} 涨到了 ${percent(nullNow)}`
        );
      }

      if (isFlagColumn(before) && isFlagColumn(values)) {
        const onBefore = share(before, value => value === 1);
        const onNow = share(values, value => value === 1);
        if (Math.abs(onNow - onBefore) > maxFlagShift) {
          problems.push(
            `「${name}」列里标记为 1 的占比从 ${percent(onBefore)} 变成了 ${percent(onNow)}`
          );
        }
      }
    }
  }

  return problems;
}
