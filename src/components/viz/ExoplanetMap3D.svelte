<script lang="ts">
  /*
    三维星图：把已知有行星的恒星放回它们在银河系里的真实位置，太阳在正中间。
    可以拖着转、换远近、拖年份。

    和图谱那张用的是同一个数据文件（/data/exoplanets.json），浏览器只下载一次。

    ── 几个有意的决定，改之前先看 ──

    · **这张图用三维是因为数据本身是三维的**（方向 + 距离）。图谱那张是两个
      抽象量的关系，硬加一根轴只会让数值读不准，所以那张不做三维。
      往后别的图要不要三维，按同一条判断：数据是不是真有三个空间维度。

    · 没有用 three.js，画在 2D canvas 上，投影自己算（project 函数，十几行）。
      五千个点用不着 WebGL，换来的是少下载一百多 KB、没有显卡兼容问题。
      点数上了几万再换。

    · 坐标系是**银道坐标**：银盘是水平面，x 轴指向银河系中心。数据文件里存的是
      赤经赤纬（观测的原始量），在这里转 —— 换算矩阵是标准的，下面有出处。

    · 长度是线性的、没有做对数压缩。五光年到三万光年差了四个数量级，
      不可能一屏看全，所以给了三档远近。压成对数的话一屏能看全，但形状全是假的，
      而这张图要看的恰恰是形状。

    · 只在需要动的时候才开帧循环（自动旋转、换档的过渡），停下来之后不耗电。

    · 竖直方向的拖动在触屏上留给页面滚动，所以手指只能左右转；
      上下的视角用「俯视 / 斜看 / 侧看」三个按钮，键盘也能用。
  */
  import { onMount } from "svelte";
  import YearScrubber from "./YearScrubber.svelte";
  import { loadExoplanets } from "./loadExoplanets";
  import "./viz.css";
  import {
    METHOD_GROUPS,
    methodGroup,
    methodLabel,
    type ExoplanetFile,
    type MethodGroup,
  } from "@/data/exoplanets";

  let { src = "/data/exoplanets.json" }: { src?: string } = $props();

  /* 上游的距离是秒差距，图上一律用光年 */
  const LY_PER_PC = 3.2616;
  /* 太阳到银河系中心的距离，约 8.2 千秒差距 */
  const GALACTIC_CENTER_LY = 26_700;
  /*
    赤道坐标（J2000）→ 银道坐标的旋转矩阵，Hipparcos 星表采用的那一组
    （ESA SP-1200, 1997, 第 1 卷 1.5.3 节）。验证过：银心方向
    (266.405°, −28.936°) 乘出来是 (1, 0, 0)，北银极乘出来是 (0, 0, 1)。
  */
  const EQ_TO_GAL = [
    [-0.0548755604162154, -0.873437090234885, -0.4838350155487132],
    [0.4941094278755837, -0.4448296299600112, 0.7469822444972189],
    [-0.8676661490190047, -0.1980763734312015, 0.4559837761750669],
  ];
  const DEG = Math.PI / 180;

  /* 三档远近：视野半径，光年 */
  const SCALES = [
    { label: "300 光年", radius: 300 },
    { label: "6,000 光年", radius: 6000 },
    { label: "3 万光年", radius: 30_000 },
  ];
  const MIN_RADIUS = 20;
  const MAX_RADIUS = 40_000;
  /* 三个视角：镜头比银盘高多少度 */
  const TILTS = [
    { label: "俯视", pitch: 90 * DEG },
    { label: "斜看", pitch: 25 * DEG },
    { label: "侧看", pitch: 0 },
  ];
  const HOVER_REACH = 24;
  /* 自动旋转的速度，弧度每秒。一圈大约一分钟 */
  const SPIN = 0.1;

  const GROUP_LABEL: Record<MethodGroup, string> = {
    transit: "凌星法",
    rv: "视向速度法",
    other: "其他方法",
  };
  /* 数字表里的距离分档，光年 */
  const BANDS = [
    { label: "100 光年以内", max: 100 },
    { label: "100 到 1,000 光年", max: 1000 },
    { label: "1,000 到 1 万光年", max: 10_000 },
    { label: "1 万光年以外", max: Infinity },
  ];

  type Star = {
    host: string;
    /* 银道直角坐标，光年。x 指向银心，z 指向北银极。没有位置的是 NaN */
    x: number;
    y: number;
    z: number;
    dist: number;
    located: boolean;
    /** 这颗恒星周围**最早**一颗行星的发现年份 */
    year: number;
    group: MethodGroup;
    planets: number;
    methods: string[];
  };

  type Palette = Record<MethodGroup, string> & {
    foreground: string;
    background: string;
    border: string;
    muted: string;
    font: string;
  };

  let data = $state.raw<ExoplanetFile | null>(null);
  let error = $state<string | null>(null);
  let year = $state(0);
  let width = $state(720);
  let hovered = $state.raw<Star | null>(null);
  let palette = $state.raw<Palette | null>(null);

  /* 镜头。yaw 绕银极转，pitch 是俯角，radius 是视野半径（光年） */
  let yaw = $state(50 * DEG);
  let pitch = $state(TILTS[1].pitch);
  let radius = $state(SCALES[1].radius);
  /* 换档时镜头不是跳过去的，而是朝这两个目标值滑过去 */
  let targetPitch = $state(TILTS[1].pitch);
  let targetRadius = $state(SCALES[1].radius);
  let spinning = $state(true);

  let root = $state<HTMLDivElement>();
  let canvas = $state<HTMLCanvasElement>();
  /* 这三个不参与渲染，只在事件处理里用，所以不是 $state */
  let dragging = false;
  let pointerInside = false;
  let frame = 0;

  const height = $derived(
    Math.round(Math.min(620, Math.max(360, width * 0.62)))
  );

  onMount(() => {
    const controller = new AbortController();
    loadExoplanets(src, controller.signal)
      .then(file => {
        if (!file.columns.ra || !file.columns.dec) {
          throw new Error("数据文件里没有恒星的位置");
        }
        data = file;
        year = file.columns.year.reduce((a, b) => Math.max(a, b), 0);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        error = reason instanceof Error ? reason.message : String(reason);
      });

    // 读者的系统要求减少动画，就不自动转
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      spinning = false;
    }

    /*
      canvas 不认 CSS 变量，颜色得读出来再画。本站的明暗是 <html> 上的
      data-theme，切换时没有事件，所以盯着那个属性。
    */
    const readPalette = () => {
      if (!root) return;
      const style = getComputedStyle(root);
      const value = (name: string) => style.getPropertyValue(name).trim();
      palette = {
        transit: value("--series-transit"),
        rv: value("--series-rv"),
        other: value("--series-other"),
        foreground: value("--foreground"),
        background: value("--background"),
        border: value("--border"),
        muted: value("--muted-foreground"),
        font: style.fontFamily,
      };
    };
    readPalette();
    const observer = new MutationObserver(readPalette);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => {
      controller.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  });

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
    数据文件是一颗行星一行，这张图是一颗**恒星**一个点：同一颗恒星的几颗行星
    在这个尺度上是同一个位置。颜色跟最早发现的那颗行星走。
    排序是 凌星 → 视向速度 → 其他：后画的盖在上面，数量少的才不会被淹掉。
  */
  const stars = $derived.by(() => {
    if (!data) return [];
    const c = data.columns;
    const byHost = new Map<string, Star>();
    for (let i = 0; i < data.count; i++) {
      const method = data.methods[c.method[i]];
      let star = byHost.get(c.host[i]);
      if (!star) {
        const ra = c.ra[i];
        const dec = c.dec[i];
        const parsec = c.dist[i];
        const located = ra !== null && dec !== null && parsec !== null;
        let x = NaN;
        let y = NaN;
        let z = NaN;
        let dist = NaN;
        if (located) {
          dist = parsec * LY_PER_PC;
          const cosDec = Math.cos(dec * DEG);
          const e = [
            cosDec * Math.cos(ra * DEG),
            cosDec * Math.sin(ra * DEG),
            Math.sin(dec * DEG),
          ];
          const [gx, gy, gz] = EQ_TO_GAL.map(
            row => row[0] * e[0] + row[1] * e[1] + row[2] * e[2]
          );
          x = gx * dist;
          y = gy * dist;
          z = gz * dist;
        }
        star = {
          host: c.host[i],
          x,
          y,
          z,
          dist,
          located,
          year: c.year[i],
          group: methodGroup(method),
          planets: 0,
          methods: [],
        };
        byHost.set(star.host, star);
      }
      star.planets++;
      if (!star.methods.includes(method)) star.methods.push(method);
      if (c.year[i] < star.year) {
        star.year = c.year[i];
        star.group = methodGroup(method);
      }
    }
    const order = (g: MethodGroup) => METHOD_GROUPS.indexOf(g);
    return [...byHost.values()].sort((a, b) => order(a.group) - order(b.group));
  });

  const unlocated = $derived(stars.filter(star => !star.located).length);

  /* 截至当前年份的计数。算的是全部恒星，包括没有位置、画不出来的。 */
  const tally = $derived.by(() => {
    const byGroup: Record<MethodGroup, number> = {
      transit: 0,
      rv: 0,
      other: 0,
    };
    const byBand = BANDS.map(() => ({ transit: 0, rv: 0, other: 0 }));
    let total = 0;
    let added = 0;
    for (const star of stars) {
      if (star.year > year) continue;
      total++;
      if (star.year === year) added++;
      byGroup[star.group]++;
      if (star.located) {
        byBand[BANDS.findIndex(band => star.dist < band.max)][star.group]++;
      }
    }
    return { byGroup, byBand, total, added };
  });

  /*
    把空间里的一点投到屏幕上。纯函数：镜头参数相同，结果就相同 ——
    画图、找最近的点、给提示框定位，用的都是这一个。

    先绕银极转 yaw，再把镜头抬高 pitch，最后做透视：离镜头近的放大，远的缩小。
    镜头在三倍视野半径之外，透视感有、又不至于畸变。
  */
  function project(x: number, y: number, z: number) {
    const x1 = x * Math.cos(yaw) - y * Math.sin(yaw);
    const y1 = x * Math.sin(yaw) + y * Math.cos(yaw);
    const up = z * Math.cos(pitch) + y1 * Math.sin(pitch);
    const depth = y1 * Math.cos(pitch) - z * Math.sin(pitch);
    const camera = radius * 3;
    // 跑到镜头后面去的点不画
    if (camera + depth < radius * 0.3) return null;
    const scale = camera / (camera + depth);
    /*
      视野半径对应屏幕上多少像素。画布是横的，所以不按高度算（那样两边全空着），
      而是按「宽度，但不超过高度的 1.3 倍」：斜着看的时候盘面在竖直方向被压扁，
      正好放得下；正俯视时最外一圈会被上下边裁掉一点，可以接受。
    */
    const unit = (Math.min(width, height * 1.3) / 2 / radius) * 0.94;
    return {
      sx: width / 2 + x1 * scale * unit,
      sy: height / 2 - up * scale * unit,
      scale,
      depth,
    };
  }

  /*
    视野是以太阳为中心的一个球。球外的恒星渐渐淡出，不然放大看近邻的时候，
    几千光年外的那几千颗会在背景上挤成一团，把近处的盖住。
  */
  function fade(star: Star): number {
    return Math.min(
      1,
      Math.max(0, (2.2 * radius - star.dist) / (0.6 * radius))
    );
  }

  /* 银盘上那几圈参考线的间隔：1、2、5 开头的整数，保证视野里有两三圈 */
  function ringStep(): number {
    const rough = radius / 2.6;
    const power = 10 ** Math.floor(Math.log10(rough));
    const lead = rough / power;
    return (lead >= 5 ? 5 : lead >= 2 ? 2 : 1) * power;
  }

  const integer = new Intl.NumberFormat("zh-CN");
  const compact = new Intl.NumberFormat("zh-CN", {
    maximumSignificantDigits: 3,
  });

  function formatDistance(ly: number): string {
    return ly >= 10_000
      ? `${compact.format(ly / 10_000)} 万光年`
      : `${compact.format(ly)} 光年`;
  }

  function draw() {
    const context = canvas?.getContext("2d");
    if (!canvas || !context || !palette) return;

    // 按屏幕的像素密度放大画布，否则高分屏上是糊的
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.font = `12px ${palette.font}`;
    context.lineJoin = "round";

    /* 字底下垫一圈底色，压在点上也读得出来 */
    const label = (
      text: string,
      x: number,
      y: number,
      align: CanvasTextAlign,
      color: string
    ) => {
      context.textAlign = align;
      context.textBaseline = "middle";
      context.globalAlpha = 1;
      context.lineWidth = 3;
      context.strokeStyle = palette!.background;
      context.strokeText(text, x, y);
      context.fillStyle = color;
      context.fillText(text, x, y);
    };

    // ── 银盘上的参考圈 ──
    const step = ringStep();
    for (let r = step; r <= radius * 1.05; r += step) {
      // 每一圈都要重设：上一圈画标签的时候把线色和线宽改掉了
      context.strokeStyle = palette.border;
      context.lineWidth = 1;
      context.globalAlpha = 0.9;
      context.beginPath();
      let started = false;
      for (let i = 0; i <= 96; i++) {
        const angle = (i / 96) * Math.PI * 2;
        const p = project(r * Math.cos(angle), r * Math.sin(angle), 0);
        if (!p) {
          started = false;
          continue;
        }
        if (started) context.lineTo(p.sx, p.sy);
        else context.moveTo(p.sx, p.sy);
        started = true;
      }
      context.stroke();
      // 标在离镜头最近的那一点上，不管怎么转都朝着读者
      const front = -Math.PI / 2 - yaw;
      const p = project(r * Math.cos(front), r * Math.sin(front), 0);
      if (p && p.sy < height - 8) {
        label(formatDistance(r), p.sx, p.sy, "center", palette.muted);
      }
    }

    // ── 指向银河系中心的线 ──
    const reach = Math.min(GALACTIC_CENTER_LY, radius * 1.12);
    const origin = project(0, 0, 0);
    const end = project(reach, 0, 0);
    if (origin && end) {
      context.globalAlpha = 1;
      context.strokeStyle = palette.muted;
      context.setLineDash([4, 4]);
      context.beginPath();
      context.moveTo(origin.sx, origin.sy);
      context.lineTo(end.sx, end.sy);
      context.stroke();
      context.setLineDash([]);
      const reached = reach === GALACTIC_CENTER_LY;
      if (reached) {
        // 视野够大，银心本身在图里：画一个十字
        context.beginPath();
        context.moveTo(end.sx - 5, end.sy);
        context.lineTo(end.sx + 5, end.sy);
        context.moveTo(end.sx, end.sy - 5);
        context.lineTo(end.sx, end.sy + 5);
        context.stroke();
      }
      const toRight = end.sx >= origin.sx;
      label(
        reached ? "银河系中心" : "往银河系中心",
        end.sx + (toRight ? 8 : -8),
        end.sy,
        toRight ? "left" : "right",
        palette.muted
      );
    }

    // ── 恒星 ──
    for (const star of stars) {
      if (!star.located || star.year > year) continue;
      const visible = fade(star);
      if (visible <= 0) continue;
      const p = project(star.x, star.y, star.z);
      if (!p) continue;
      if (p.sx < -4 || p.sx > width + 4 || p.sy < -4 || p.sy > height + 4) {
        continue;
      }
      // 当前这一年新发现的：不透明、大一号，和图谱那张是同一个约定
      const fresh = star.year === year;
      // 近的实、远的淡，这是没有阴影的情况下最主要的纵深线索
      const nearness = Math.min(
        0.95,
        Math.max(0.3, 0.75 - (0.4 * p.depth) / radius)
      );
      context.globalAlpha = (fresh ? 1 : nearness) * visible;
      context.fillStyle = palette[star.group];
      context.beginPath();
      context.arc(
        p.sx,
        p.sy,
        Math.min(3.2, Math.max(1, 1.5 * p.scale)) + (fresh ? 1.2 : 0),
        0,
        Math.PI * 2
      );
      context.fill();
    }

    // ── 太阳 ──
    if (origin) {
      context.globalAlpha = 1;
      context.fillStyle = palette.background;
      context.strokeStyle = palette.foreground;
      context.lineWidth = 1.5;
      context.beginPath();
      context.arc(origin.sx, origin.sy, 4.25, 0, Math.PI * 2);
      context.fill();
      context.stroke();
      context.font = `600 12px ${palette.font}`;
      label("太阳", origin.sx + 9, origin.sy, "left", palette.foreground);
    }

    // ── 指着的那一颗 ──
    if (hovered) {
      const p = project(hovered.x, hovered.y, hovered.z);
      const foot = project(hovered.x, hovered.y, 0);
      if (p) {
        context.globalAlpha = 1;
        if (foot) {
          // 往银盘上垂一根线：这颗星在盘面上方还是下方、离盘面多远，一眼能看出来
          context.strokeStyle = palette.foreground;
          context.lineWidth = 1;
          context.beginPath();
          context.moveTo(p.sx, p.sy);
          context.lineTo(foot.sx, foot.sy);
          context.stroke();
        }
        context.fillStyle = palette[hovered.group];
        context.strokeStyle = palette.background;
        context.lineWidth = 2;
        context.beginPath();
        context.arc(p.sx, p.sy, 5.5, 0, Math.PI * 2);
        context.fill();
        context.stroke();
      }
    }
  }

  /* draw 读到的任何一个状态变了（数据、年份、镜头、尺寸、配色、指着谁），就重画 */
  $effect(draw);

  /*
    帧循环。只在有东西要动的时候跑：自动旋转，或者镜头还没滑到目标位置。
    没东西动了就自己停，下次要动的时候再由 wake() 叫起来。
  */
  function wake() {
    if (frame) return;
    let last = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.min(0.1, (now - last) / 1000);
      last = now;
      let moving = false;

      if (spinning && !dragging && !pointerInside) {
        yaw += SPIN * elapsed;
        moving = true;
      }
      // 每一帧走掉剩余距离的固定比例：起步快、到位慢
      const ease = 1 - Math.exp(-elapsed * 7);
      if (Math.abs(targetPitch - pitch) > 0.002) {
        pitch += (targetPitch - pitch) * ease;
        moving = true;
      } else if (pitch !== targetPitch) {
        pitch = targetPitch;
      }
      // 远近按比例走（在对数上插值），否则从三万缩到三百，前半程几乎看不出在动
      const gap = Math.log(targetRadius / radius);
      if (Math.abs(gap) > 0.004) {
        radius *= Math.exp(gap * ease);
        moving = true;
      } else if (radius !== targetRadius) {
        radius = targetRadius;
      }

      frame = moving ? requestAnimationFrame(tick) : 0;
    };
    frame = requestAnimationFrame(tick);
  }

  $effect(() => {
    // 数据到了、或者读者开了自动旋转，就把帧循环叫起来
    if (data && spinning) wake();
  });

  function setRadius(value: number) {
    targetRadius = Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, value));
    wake();
  }

  function setPitch(value: number) {
    targetPitch = Math.min(Math.PI / 2, Math.max(-0.25, value));
    wake();
  }

  /* 离指针最近的那颗（屏幕上的距离），太远就算没指着 */
  function pick(event: PointerEvent): Star | null {
    if (!canvas) return null;
    const box = canvas.getBoundingClientRect();
    const px = event.clientX - box.left;
    const py = event.clientY - box.top;
    let best: Star | null = null;
    let bestDistance = HOVER_REACH * HOVER_REACH;
    for (const star of stars) {
      if (!star.located || star.year > year || fade(star) < 0.3) continue;
      const p = project(star.x, star.y, star.z);
      if (!p) continue;
      const distance = (p.sx - px) ** 2 + (p.sy - py) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = star;
      }
    }
    return best;
  }

  let lastX = 0;
  let lastY = 0;

  function onPointerDown(event: PointerEvent) {
    dragging = true;
    // 读者自己动手转了，就别再跟他抢
    spinning = false;
    lastX = event.clientX;
    lastY = event.clientY;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    hovered = pick(event);
  }

  function onPointerMove(event: PointerEvent) {
    if (!dragging) {
      hovered = pick(event);
      return;
    }
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    if (Math.abs(dx) + Math.abs(dy) > 0) hovered = null;
    yaw += dx * 0.006;
    // 触屏上竖直方向留给页面滚动（见文件顶部）
    if (event.pointerType !== "touch") {
      const next = Math.min(Math.PI / 2, Math.max(-0.25, pitch + dy * 0.006));
      pitch = next;
      targetPitch = next;
    }
  }

  function onPointerUp() {
    dragging = false;
  }

  function onPointerLeave() {
    pointerInside = false;
    if (!dragging) hovered = null;
    if (spinning) wake();
  }

  function onKeyDown(event: KeyboardEvent) {
    const turn = 0.12;
    if (event.key === "ArrowLeft") yaw -= turn;
    else if (event.key === "ArrowRight") yaw += turn;
    else if (event.key === "ArrowUp") setPitch(targetPitch + turn);
    else if (event.key === "ArrowDown") setPitch(targetPitch - turn);
    else if (event.key === "+" || event.key === "=")
      setRadius(targetRadius / 1.5);
    else if (event.key === "-") setRadius(targetRadius * 1.5);
    else return;
    // 方向键本来会滚页面
    event.preventDefault();
    spinning = false;
  }

  /* 年份往回拖了，原来指着的那颗可能还没被发现 */
  $effect(() => {
    if (hovered && hovered.year > year) hovered = null;
  });

  const tip = $derived.by(() => {
    if (!hovered) return null;
    const p = project(hovered.x, hovered.y, hovered.z);
    if (!p) return null;
    return {
      name: hovered.host,
      sub: `${hovered.planets} 颗行星 · 最早 ${hovered.year} 年发现`,
      group: hovered.group,
      rows: [
        ["距离", formatDistance(hovered.dist)],
        ["发现方法", hovered.methods.map(methodLabel).join("、")],
      ],
      left: p.sx,
      top: p.sy,
      flip: p.sx > width / 2,
    };
  });

  const fetchedDate = $derived(data ? data.source.fetchedAt.slice(0, 10) : "");
</script>

<div class="viz" bind:this={root} bind:clientWidth={width}>
  {#if error}
    <p class="viz-state" role="alert">
      数据没有加载出来（{error}）。刷新页面再试一次。
    </p>
  {:else if !data}
    <p class="viz-state">正在加载数据……</p>
  {:else}
    <div class="viz-readout">
      <p>
        截至 <strong>{year}</strong> 年，在
        <strong>{integer.format(tally.total)}</strong> 颗恒星周围找到了行星
      </p>
      <p class="viz-sub">这一年新增 {integer.format(tally.added)} 颗恒星</p>
    </div>

    <YearScrubber bind:year min={years.min} max={years.max} />

    <div class="views">
      <div class="group" role="group" aria-label="看多远">
        <span class="viz-sub">看多远</span>
        {#each SCALES as scale (scale.radius)}
          <button
            type="button"
            class="viz-btn"
            aria-pressed={targetRadius === scale.radius}
            onclick={() => setRadius(scale.radius)}
          >
            {scale.label}
          </button>
        {/each}
        <button
          type="button"
          class="viz-btn"
          aria-label="拉近"
          onclick={() => setRadius(targetRadius / 1.5)}
        >
          ＋
        </button>
        <button
          type="button"
          class="viz-btn"
          aria-label="拉远"
          onclick={() => setRadius(targetRadius * 1.5)}
        >
          －
        </button>
      </div>
      <div class="group" role="group" aria-label="视角">
        <span class="viz-sub">视角</span>
        {#each TILTS as tilt (tilt.label)}
          <button
            type="button"
            class="viz-btn"
            aria-pressed={targetPitch === tilt.pitch}
            onclick={() => setPitch(tilt.pitch)}
          >
            {tilt.label}
          </button>
        {/each}
        <button
          type="button"
          class="viz-btn"
          aria-pressed={spinning}
          onclick={() => (spinning = !spinning)}
        >
          自动旋转
        </button>
      </div>
    </div>

    <ul class="viz-legend" aria-label="图例">
      {#each METHOD_GROUPS as group (group)}
        <li>
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <circle cx="6" cy="6" r="4.5" class="viz-swatch {group}" />
          </svg>
          {GROUP_LABEL[group]}
          <span class="viz-count">{integer.format(tally.byGroup[group])}</span>
        </li>
      {/each}
      <li>
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.25" class="viz-swatch sol" />
        </svg>
        太阳
      </li>
    </ul>

    <div class="viz-plot">
      <!--
        role="application"：这是一个要用方向键操作的控件，读屏软件需要把按键交给它。
        里面的 canvas 对读屏软件没有内容，数字在下面的表格里。
      -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="stage"
        role="application"
        aria-label="三维星图，太阳在中心。方向键旋转，加号和减号调远近。具体数字见图下方的表格。"
        tabindex="0"
        onpointerdown={onPointerDown}
        onpointermove={onPointerMove}
        onpointerup={onPointerUp}
        onpointercancel={onPointerUp}
        onpointerenter={() => (pointerInside = true)}
        onpointerleave={onPointerLeave}
        onkeydown={onKeyDown}
      >
        <canvas
          bind:this={canvas}
          style:width="{width}px"
          style:height="{height}px"
          aria-hidden="true"
        ></canvas>
      </div>

      {#if tip}
        <div
          class="viz-tip"
          class:flip={tip.flip}
          style:left="{tip.left}px"
          style:top="{tip.top}px"
          role="status"
        >
          <p class="name">{tip.name}</p>
          <p class="viz-sub">
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <circle cx="6" cy="6" r="4.5" class="viz-swatch {tip.group}" />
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

    <!-- 这两段说明里的中文别手动折行：汉字之间的换行会被渲染成一个空格 -->
    <p class="viz-note">
      拖动可以旋转；键盘上用方向键旋转、加减号调远近。一个点是一颗恒星，不管它有几颗行星。另有
      {integer.format(unlocated)} 颗恒星没有测出距离，放不进图里，但计入了上面的数字。远处的距离本身误差很大，几万光年外的那些点，位置只是大概。
    </p>

    <details class="viz-details">
      <summary>按距离看数字</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">离太阳（截至 {year} 年）</th>
            {#each METHOD_GROUPS as group (group)}
              <th scope="col" class="num">
                <svg viewBox="0 0 12 12" aria-hidden="true">
                  <circle cx="6" cy="6" r="4.5" class="viz-swatch {group}" />
                </svg>
                {GROUP_LABEL[group]}
              </th>
            {/each}
            <th scope="col" class="num">合计</th>
          </tr>
        </thead>
        <tbody>
          {#each BANDS as band, index (band.label)}
            {@const row = tally.byBand[index]}
            <tr>
              <th scope="row">{band.label}</th>
              {#each METHOD_GROUPS as group (group)}
                <td class="num">{integer.format(row[group])}</td>
              {/each}
              <td class="num">
                {integer.format(row.transit + row.rv + row.other)}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </details>

    <p class="viz-note">
      数据来自
      <a
        href={data.source.url}
        target="_blank"
        rel="noopener noreferrer"
        lang="en"
      >
        {data.source.name}
      </a>
      的 <code>{data.source.table}</code>
      表。本站每周去取一次，这份数据最后一次有变化是 {fetchedDate}。
      <a href={src} download>下载这份数据（JSON）</a>
    </p>
  {/if}
</div>

<style>
  /* 读数、图例、提示、数字表这些「外壳」的样式在 viz.css，这里只有这张图自己的部分 */
  .views {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1.5rem;
    margin-top: 0.75rem;
  }
  .group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem;
  }
  .group button {
    padding: 0.25rem 0.625rem;
  }

  .stage {
    /* 竖直方向的滑动留给页面滚动，水平方向的交给我们转图 */
    touch-action: pan-y;
    cursor: grab;
    /* 拖动的时候别把页面上的字选中了 */
    user-select: none;
  }
  .stage:active {
    cursor: grabbing;
  }
  .stage:focus-visible {
    outline: 2px dashed var(--accent);
    outline-offset: 2px;
  }
  canvas {
    display: block;
  }
</style>
