<script lang="ts">
  /*
    系外行星图谱：每颗已确认的系外行星一个点，横轴公转周期、纵轴半径，
    都是对数刻度。拖年份可以看这张图是怎么一年年长出来的。

    数据不打进页面，运行时去取 /data/exoplanets.json（scripts/collect/ 生成）。
    这样数据更新不需要重新生成这个组件的 JS，浏览器也能单独缓存那个文件。
    文件的形状定义在 src/data/exoplanets.ts，采集脚本和这里共用。

    ── 几个有意的决定，改之前先看 ──

    · 颜色只有三种，而且是**算过的**，不是挑的。散点图里任意两类都可能挨着，
      要保证色觉障碍的读者也分得开，三种是上限。下面 style 里那六个色值
      （亮暗各三个）是对着本站的两个底色 #ffffff / #0d1d42 逐对验证过的，
      要换色就得重新验证，别凭眼睛改。亮色下橙和绿对白底的对比度偏低，
      所以图例和下面的数字表是**必须**的，不是装饰：身份不能只靠颜色认。

    · 点是 SVG 的 <circle>，按**发现年份**分组放在 <g> 里。拖年份时改的只是
      三十几个 <g> 的 class，六千个点本身不重画 —— 所以播放是顺的。

    · 悬停不是给每个点挂事件，而是用四叉树找离指针最近的点。点只有 4 像素大，
      让人去对准它不现实；四叉树给的是「附近 28 像素内最近的那个」。

    · 半径是推算出来的行星画成**空心**。没被凌星法看到过的行星没有实测半径，
      上游按质量换算了一个填进去。把它们和实测值画成一样的实心点，等于
      把估计冒充成测量。
  */
  import { onMount } from "svelte";
  import { scaleLog } from "d3-scale";
  import { quadtree } from "d3-quadtree";
  import {
    EXOPLANET_SCHEMA,
    METHOD_GROUPS,
    methodGroup,
    methodLabel,
    type ExoplanetFile,
    type MethodGroup,
  } from "@/data/exoplanets";

  let { src = "/data/exoplanets.json" }: { src?: string } = $props();

  /* 坐标范围是定死的，不跟着数据变：这样每次采集之后图的构图不会跳。 */
  const X_DOMAIN: [number, number] = [0.1, 1_000_000];
  const Y_DOMAIN: [number, number] = [0.25, 100];
  const X_TICKS = [0.1, 1, 10, 100, 1000, 10_000, 100_000, 1_000_000];
  const Y_TICKS = [0.5, 1, 2, 5, 10, 20, 50];
  const MARGIN = { top: 30, right: 14, bottom: 46, left: 40 };
  /* 指针离点多远还算「指着它」，像素 */
  const HOVER_REACH = 28;
  /* 播放时每一年停多久，毫秒 */
  const STEP_MS = 550;

  const GROUP_LABEL: Record<MethodGroup, string> = {
    transit: "凌星法",
    rv: "视向速度法",
    other: "其他方法",
  };

  /*
    太阳系八大行星，作参照。周期是天，半径是地球半径（NASA Planetary Fact Sheet）。
    side 是标签放在圈的哪一边 —— 金星和地球、天王星和海王星挨得很近，
    标签一左一右才不会叠在一起。
  */
  const SOLAR_SYSTEM: {
    label: string;
    name: string;
    period: number;
    radius: number;
    side: "left" | "right" | "top";
  }[] = [
    { label: "水", name: "水星", period: 87.97, radius: 0.383, side: "right" },
    { label: "金", name: "金星", period: 224.7, radius: 0.949, side: "left" },
    { label: "地", name: "地球", period: 365.25, radius: 1, side: "right" },
    { label: "火", name: "火星", period: 687, radius: 0.532, side: "right" },
    { label: "木", name: "木星", period: 4332.6, radius: 11.21, side: "top" },
    { label: "土", name: "土星", period: 10759, radius: 9.45, side: "right" },
    { label: "天", name: "天王星", period: 30687, radius: 4.01, side: "left" },
    { label: "海", name: "海王星", period: 60190, radius: 3.88, side: "right" },
  ];

  type Point = {
    /** 在数据文件各列里的下标 */
    i: number;
    period: number;
    radius: number;
    group: MethodGroup;
    calc: boolean;
    year: number;
  };

  /*
    $state.raw：这份数据有七万多个值，而且拿到之后不会再改。用普通的 $state
    的话 Svelte 会给每一层包上代理，白花内存，访问也慢。
  */
  let data = $state.raw<ExoplanetFile | null>(null);
  let error = $state<string | null>(null);

  let year = $state(0);
  let playing = $state(false);
  let measuredOnly = $state(false);
  let hovered = $state.raw<Point | null>(null);
  let width = $state(720);

  const height = $derived(
    Math.round(Math.min(560, Math.max(340, width * 0.66)))
  );

  onMount(() => {
    const controller = new AbortController();
    fetch(src, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((file: ExoplanetFile) => {
        if (file.schema !== EXOPLANET_SCHEMA) {
          throw new Error(
            `数据文件的格式版本是 ${file.schema}，这张图只认 ${EXOPLANET_SCHEMA}`
          );
        }
        data = file;
        year = file.columns.year.reduce((a, b) => Math.max(a, b), 0);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        error = reason instanceof Error ? reason.message : String(reason);
      });
    return () => controller.abort();
  });

  /* 每种方法归到哪个颜色组。下标和 data.methods 对齐。 */
  const groupOfMethod = $derived(data ? data.methods.map(methodGroup) : []);

  const years = $derived.by(() => {
    if (!data) return { min: 0, max: 0 };
    let min = Infinity;
    let max = -Infinity;
    for (const y of data.columns.year) {
      if (y < min) min = y;
      if (y > max) max = y;
    }
    return { min, max };
  });

  /*
    能画的点，按年份分组。组内按 凌星 → 视向速度 → 其他 的顺序排：
    SVG 里后画的盖在上面，数量最多的那类垫底，少的才不会被淹掉。
  */
  const plotted = $derived.by(() => {
    const byYear = new Map<number, Point[]>();
    let missing = 0;
    let outside = 0;
    if (data) {
      const c = data.columns;
      for (let i = 0; i < data.count; i++) {
        const period = c.period[i];
        const radius = c.radius[i];
        if (period === null || radius === null) {
          missing++;
          continue;
        }
        if (
          period < X_DOMAIN[0] ||
          period > X_DOMAIN[1] ||
          radius < Y_DOMAIN[0] ||
          radius > Y_DOMAIN[1]
        ) {
          outside++;
          continue;
        }
        const point: Point = {
          i,
          period,
          radius,
          group: groupOfMethod[c.method[i]],
          calc: c.radiusCalc[i] === 1,
          year: c.year[i],
        };
        const list = byYear.get(point.year);
        if (list) list.push(point);
        else byYear.set(point.year, [point]);
      }
    }
    const order = (g: MethodGroup) => METHOD_GROUPS.indexOf(g);
    const groups = [...byYear.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([y, points]) => ({
        year: y,
        points: points.sort((a, b) => order(a.group) - order(b.group)),
      }));
    return { groups, missing, outside };
  });

  /* 截至当前年份的各种计数。算的是**全部**已确认行星，不只是画得出来的。 */
  const tally = $derived.by(() => {
    const byMethod = data ? data.methods.map(() => ({ upTo: 0, all: 0 })) : [];
    const byGroup: Record<MethodGroup, number> = {
      transit: 0,
      rv: 0,
      other: 0,
    };
    let total = 0;
    let added = 0;
    if (data) {
      const c = data.columns;
      for (let i = 0; i < data.count; i++) {
        const m = c.method[i];
        byMethod[m].all++;
        if (c.year[i] > year) continue;
        byMethod[m].upTo++;
        byGroup[groupOfMethod[m]]++;
        total++;
        if (c.year[i] === year) added++;
      }
    }
    return { byMethod, byGroup, total, added };
  });

  const innerWidth = $derived(Math.max(10, width - MARGIN.left - MARGIN.right));
  const innerHeight = $derived(height - MARGIN.top - MARGIN.bottom);
  const x = $derived(scaleLog().domain(X_DOMAIN).range([0, innerWidth]));
  const y = $derived(scaleLog().domain(Y_DOMAIN).range([innerHeight, 0]));

  /* 窄屏上横轴的刻度隔一个标一个，否则「100万」这种会挤在一起 */
  const xTickEvery = $derived(innerWidth < 420 ? 2 : 1);

  /*
    四叉树只装**当前看得见**的点。$derived 是惰性的：播放时年份一直在变，
    但只要指针没动，这棵树就不会被重建。
  */
  const tree = $derived.by(() => {
    const visible: Point[] = [];
    for (const group of plotted.groups) {
      if (group.year > year) break;
      for (const point of group.points) {
        if (measuredOnly && point.calc) continue;
        visible.push(point);
      }
    }
    return quadtree<Point>()
      .x(p => x(p.period))
      .y(p => y(p.radius))
      .addAll(visible);
  });

  function onPointer(event: PointerEvent) {
    const svg = event.currentTarget as SVGSVGElement;
    const box = svg.getBoundingClientRect();
    const px = event.clientX - box.left - MARGIN.left;
    const py = event.clientY - box.top - MARGIN.top;
    hovered = tree.find(px, py, HOVER_REACH) ?? null;
  }

  /* 年份或筛选变了，原来指着的点可能已经不在图上了 */
  $effect(() => {
    if (hovered && (hovered.year > year || (measuredOnly && hovered.calc))) {
      hovered = null;
    }
  });

  $effect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (year >= years.max) playing = false;
      else year++;
    }, STEP_MS);
    return () => clearInterval(timer);
  });

  function togglePlay() {
    if (playing) {
      playing = false;
      return;
    }
    // 已经在最后一年了，再按播放就从头来
    if (year >= years.max) year = years.min;
    playing = true;
  }

  const integer = new Intl.NumberFormat("zh-CN");
  const compact = new Intl.NumberFormat("zh-CN", {
    maximumSignificantDigits: 3,
  });

  function tickLabel(value: number): string {
    return value >= 10_000 ? `${value / 10_000}万` : String(value);
  }

  function formatPeriod(days: number): string {
    if (days < 1) return `${compact.format(days * 24)} 小时`;
    if (days < 730) return `${compact.format(days)} 天`;
    return `${compact.format(days / 365.25)} 年`;
  }

  /* 悬停提示里的各行。缺测的项不显示，不写「未知」占地方。 */
  const tip = $derived.by(() => {
    if (!data || !hovered) return null;
    const c = data.columns;
    const i = hovered.i;
    const rows: [string, string][] = [
      ["公转周期", formatPeriod(hovered.period)],
      [
        "半径",
        `地球的 ${compact.format(hovered.radius)} 倍${hovered.calc ? "（推算）" : ""}`,
      ],
    ];
    const mass = c.mass[i];
    if (mass !== null) rows.push(["质量", `地球的 ${compact.format(mass)} 倍`]);
    const eqt = c.eqt[i];
    if (eqt !== null)
      rows.push(["平衡温度", `${integer.format(Math.round(eqt))} K`]);
    const dist = c.dist[i];
    // 上游给的是秒差距，1 秒差距 = 3.2616 光年
    if (dist !== null)
      rows.push(["距离", `${compact.format(dist * 3.2616)} 光年`]);
    const cx = MARGIN.left + x(hovered.period);
    return {
      name: c.name[i],
      sub: `${c.year[i]} 年 · ${methodLabel(data.methods[c.method[i]])}`,
      group: hovered.group,
      rows,
      left: cx,
      top: MARGIN.top + y(hovered.radius),
      flip: cx > width / 2,
    };
  });

  const fetchedDate = $derived(data ? data.source.fetchedAt.slice(0, 10) : "");
</script>

<div class="atlas" bind:clientWidth={width}>
  {#if error}
    <p class="state" role="alert">
      数据没有加载出来（{error}）。刷新页面再试一次。
    </p>
  {:else if !data}
    <p class="state">正在加载数据……</p>
  {:else}
    <div class="readout">
      <p>
        截至 <strong>{year}</strong> 年，已确认
        <strong>{integer.format(tally.total)}</strong> 颗
      </p>
      <p class="sub">这一年新增 {integer.format(tally.added)} 颗</p>
    </div>

    <div class="controls">
      <button type="button" onclick={togglePlay} aria-pressed={playing}>
        {playing ? "暂停" : "播放"}
      </button>
      <label class="slider">
        <span>{years.min}</span>
        <input
          type="range"
          min={years.min}
          max={years.max}
          step="1"
          bind:value={year}
          oninput={() => (playing = false)}
          aria-label="发现年份"
          aria-valuetext={`${year} 年`}
        />
        <span>{years.max}</span>
      </label>
    </div>

    <ul class="legend" aria-label="图例">
      {#each METHOD_GROUPS as group (group)}
        <li>
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <circle cx="6" cy="6" r="4.5" class="swatch {group}" />
          </svg>
          {GROUP_LABEL[group]}
          <span class="count">{integer.format(tally.byGroup[group])}</span>
        </li>
      {/each}
      <li>
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="3.75" class="swatch hollow" />
        </svg>
        空心：半径是推算的
      </li>
      <li>
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.25" class="swatch sol" />
        </svg>
        太阳系的行星
      </li>
    </ul>

    <div class="plot">
      <svg
        {width}
        {height}
        viewBox="0 0 {width} {height}"
        class:measured-only={measuredOnly}
        role="img"
        aria-label={`散点图：截至 ${year} 年已确认的系外行星，横轴是公转周期，纵轴是半径。具体数字见图下方的表格。`}
        onpointermove={onPointer}
        onpointerdown={onPointer}
        onpointerleave={() => (hovered = null)}
      >
        <g transform="translate({MARGIN.left},{MARGIN.top})">
          <g class="grid" aria-hidden="true">
            {#each X_TICKS as tick (tick)}
              <line x1={x(tick)} x2={x(tick)} y1="0" y2={innerHeight} />
            {/each}
            {#each Y_TICKS as tick (tick)}
              <line x1="0" x2={innerWidth} y1={y(tick)} y2={y(tick)} />
            {/each}
          </g>

          <g class="axis" aria-hidden="true">
            {#each X_TICKS as tick, index (tick)}
              {#if index % xTickEvery === 0}
                <text x={x(tick)} y={innerHeight + 16} text-anchor="middle">
                  {tickLabel(tick)}
                </text>
              {/if}
            {/each}
            {#each Y_TICKS as tick (tick)}
              <text x="-8" y={y(tick)} dy="0.32em" text-anchor="end">
                {tick}
              </text>
            {/each}
            <text class="title" x={-MARGIN.left} y="-14">半径（地球 = 1）</text>
            <text
              class="title"
              x={innerWidth}
              y={innerHeight + 36}
              text-anchor="end"
            >
              公转一圈要多少天 →
            </text>
          </g>

          <g class="dots">
            {#each plotted.groups as group (group.year)}
              <g
                class:future={group.year > year}
                class:current={group.year === year}
              >
                {#each group.points as point (point.i)}
                  <circle
                    cx={x(point.period)}
                    cy={y(point.radius)}
                    r="1.9"
                    class={point.group}
                    class:calc={point.calc}
                  />
                {/each}
              </g>
            {/each}
          </g>

          <g class="sol" aria-hidden="true">
            {#each SOLAR_SYSTEM as planet (planet.name)}
              {@const cx = x(planet.period)}
              {@const cy = y(planet.radius)}
              <circle {cx} {cy} r="4.25" />
              <text
                x={cx +
                  (planet.side === "left"
                    ? -8
                    : planet.side === "right"
                      ? 8
                      : 0)}
                y={cy + (planet.side === "top" ? -11 : 0)}
                dy={planet.side === "top" ? 0 : "0.35em"}
                text-anchor={planet.side === "left"
                  ? "end"
                  : planet.side === "right"
                    ? "start"
                    : "middle"}
              >
                {planet.label}
              </text>
            {/each}
          </g>

          {#if hovered}
            <circle
              class="focus {hovered.group}"
              cx={x(hovered.period)}
              cy={y(hovered.radius)}
              r="5.5"
            />
          {/if}
        </g>
      </svg>

      {#if tip}
        <div
          class="tip"
          class:flip={tip.flip}
          style:left="{tip.left}px"
          style:top="{tip.top}px"
          role="status"
        >
          <p class="name">{tip.name}</p>
          <p class="sub">
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <circle cx="6" cy="6" r="4.5" class="swatch {tip.group}" />
            </svg>
            {tip.sub}
          </p>
          <dl>
            {#each tip.rows as [term, value] (term)}
              <dt>{term}</dt>
              <dd>{value}</dd>
            {/each}
          </dl>
        </div>
      {/if}
    </div>

    <label class="check">
      <input type="checkbox" bind:checked={measuredOnly} />
      只看实测的半径（隐藏空心点）
    </label>

    <!-- 这两段说明里的中文别手动折行：汉字之间的换行会被渲染成一个空格 -->
    <p class="note">
      图上画的是同时有周期和半径的行星。另有 {integer.format(plotted.missing)}
      颗缺其中一项、{integer.format(plotted.outside)} 颗落在坐标范围之外，没有画出来，但都计入了上面的数字。
    </p>

    <details>
      <summary>按发现方法看数字</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">发现方法</th>
            <th scope="col">图上的颜色</th>
            <th scope="col" class="num">截至 {year} 年</th>
            <th scope="col" class="num">截至 {years.max} 年</th>
          </tr>
        </thead>
        <tbody>
          {#each data.methods as method, index (method)}
            <tr>
              <th scope="row">{methodLabel(method)}</th>
              <td>
                <svg viewBox="0 0 12 12" aria-hidden="true">
                  <circle
                    cx="6"
                    cy="6"
                    r="4.5"
                    class="swatch {groupOfMethod[index]}"
                  />
                </svg>
                {GROUP_LABEL[groupOfMethod[index]]}
              </td>
              <td class="num">{integer.format(tally.byMethod[index].upTo)}</td>
              <td class="num">{integer.format(tally.byMethod[index].all)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </details>

    <p class="note">
      数据来自
      <a
        href={data.source.url}
        target="_blank"
        rel="noopener noreferrer"
        lang="en"
      >
        {data.source.name}
      </a>
      的 <code>{data.source.table}</code> 表，共 {integer.format(data.count)}
      颗。本站每周去取一次，这份数据最后一次有变化是 {fetchedDate}。
      <a href={src} download>下载这份数据（JSON）</a>
    </p>
  {/if}
</div>

<style>
  .atlas {
    /* 三个系列色。对着 #ffffff 验证过，换色要重新验证（见文件顶部） */
    --series-transit: #257de0;
    --series-rv: #f47230;
    --series-other: #00b894;
    position: relative;
    min-height: 24rem;
  }

  /* 暗色不是亮色的自动翻转，是对着 #0d1d42 另选、另验证的一组 */
  :global([data-theme="dark"]) .atlas {
    --series-transit: #338ced;
    --series-rv: #e76624;
    --series-other: #00a888;
  }

  .transit {
    --series: var(--series-transit);
  }
  .rv {
    --series: var(--series-rv);
  }
  .other {
    --series: var(--series-other);
  }

  .state {
    color: var(--muted-foreground);
    padding-block: 8rem;
    text-align: center;
  }

  /* ── 读数 ── */
  .readout {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 1.5rem;
  }
  .readout p {
    margin: 0;
  }
  .readout strong {
    color: var(--heading);
    font-family: var(--font-stack-mono);
    font-size: 1.5rem;
    font-weight: 600;
    /* 等宽数字：播放时数字在变，位数不变的时候不该左右抖 */
    font-variant-numeric: tabular-nums;
  }
  .sub {
    color: var(--muted-foreground);
    font-size: 0.875rem;
    font-variant-numeric: tabular-nums;
  }

  /* ── 控件 ── */
  .controls {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }
  button {
    flex: none;
    min-width: 4.5rem;
    border: 1px solid var(--foreground);
    padding: 0.375rem 0.75rem;
    color: var(--foreground);
    font-size: 0.875rem;
    cursor: pointer;
  }
  button:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  .slider {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.5rem;
    color: var(--muted-foreground);
    font-family: var(--font-stack-mono);
    font-size: 0.75rem;
  }
  .slider input {
    flex: 1;
    min-width: 0;
    /* 拖动条本身给足高度，手指才按得住 */
    height: 1.75rem;
    accent-color: var(--accent);
  }

  /* ── 图例 ── */
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1.25rem;
    margin: 0.75rem 0 0;
    padding: 0;
    font-size: 0.875rem;
    list-style: none;
  }
  .legend li {
    display: flex;
    align-items: center;
    gap: 0.375rem;
  }
  .legend svg,
  .tip svg,
  td svg {
    flex: none;
    width: 0.75rem;
    height: 0.75rem;
  }
  .count {
    color: var(--muted-foreground);
    font-family: var(--font-stack-mono);
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
  }
  .swatch {
    fill: var(--series);
  }
  .swatch.hollow {
    fill: none;
    stroke: var(--muted-foreground);
    stroke-width: 1.5;
  }
  .swatch.sol {
    fill: var(--background);
    stroke: var(--foreground);
    stroke-width: 1.5;
  }

  /* ── 图 ── */
  .plot {
    position: relative;
    margin-top: 0.5rem;
  }
  .plot > svg {
    display: block;
    /* 上下滑动仍然滚页面，不被图吃掉 */
    touch-action: pan-y;
    overflow: visible;
  }

  .grid line {
    stroke: var(--border);
    stroke-opacity: 0.55;
    shape-rendering: crispEdges;
  }
  .axis text {
    fill: var(--muted-foreground);
    font-family: var(--font-stack-mono);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .axis .title {
    font-family: var(--font-stack-app);
    font-size: 12px;
  }

  .dots circle {
    fill: var(--series);
    fill-opacity: 0.6;
  }
  .dots circle.calc {
    fill: none;
    stroke: var(--series);
    stroke-opacity: 0.75;
    stroke-width: 0.9;
  }
  /* 还没到的年份 */
  .dots .future {
    display: none;
  }
  /* 当前这一年发现的：不透明、描一圈，等于放大了一号 */
  .dots .current circle {
    fill-opacity: 1;
    stroke: var(--series);
    stroke-opacity: 1;
    stroke-width: 1.6;
  }
  .measured-only .dots circle.calc {
    display: none;
  }

  .sol circle {
    fill: var(--background);
    stroke: var(--foreground);
    stroke-width: 1.5;
  }
  .sol text {
    fill: var(--foreground);
    font-size: 12px;
    font-weight: 600;
    /* 字底下垫一圈底色，压在密集的点上也读得出来 */
    paint-order: stroke;
    stroke: var(--background);
    stroke-linejoin: round;
    stroke-width: 3px;
  }

  .focus {
    fill: var(--series);
    stroke: var(--background);
    stroke-width: 2;
    pointer-events: none;
  }

  /* ── 悬停提示 ── */
  .tip {
    position: absolute;
    z-index: 10;
    transform: translate(14px, -50%);
    border: 1px solid var(--foreground);
    background: var(--background);
    padding: 0.5rem 0.75rem;
    width: max-content;
    max-width: 16rem;
    font-size: 0.8125rem;
    line-height: 1.5;
    pointer-events: none;
  }
  .tip.flip {
    transform: translate(calc(-100% - 14px), -50%);
  }
  .tip p {
    margin: 0;
  }
  .tip .name {
    color: var(--heading);
    font-weight: 600;
  }
  .tip .sub {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    font-size: 0.8125rem;
  }
  .tip dl {
    display: grid;
    grid-template-columns: auto auto;
    gap: 0 0.75rem;
    margin: 0.375rem 0 0;
  }
  .tip dt {
    color: var(--muted-foreground);
  }
  .tip dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }

  /* ── 图下面的东西 ── */
  .check {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.5rem;
    font-size: 0.875rem;
    cursor: pointer;
  }
  .check input {
    width: 1rem;
    height: 1rem;
    accent-color: var(--accent);
  }
  .note {
    margin: 0.75rem 0 0;
    color: var(--muted-foreground);
    font-size: 0.8125rem;
    line-height: 1.7;
  }
  .note a {
    color: var(--accent);
    text-decoration: underline dashed;
    text-underline-offset: 4px;
  }
  .note code {
    font-family: var(--font-stack-mono);
  }

  details {
    margin-top: 1rem;
    border-block: 1px solid var(--border);
    padding-block: 0.5rem;
    font-size: 0.875rem;
  }
  summary {
    cursor: pointer;
  }
  table {
    margin-top: 0.5rem;
    width: 100%;
    border-collapse: collapse;
  }
  th,
  td {
    border-top: 1px solid var(--border);
    padding: 0.375rem 0.5rem 0.375rem 0;
    text-align: start;
    font-weight: 400;
  }
  thead th {
    border-top: 0;
    color: var(--muted-foreground);
  }
  td svg {
    display: inline-block;
    vertical-align: -1px;
  }
  .num {
    font-family: var(--font-stack-mono);
    font-variant-numeric: tabular-nums;
    text-align: end;
  }
</style>
