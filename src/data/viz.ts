/*
  站上有哪些图。/viz/ 的列表和各图表页的标题都从这里取，
  加一张图就在这里加一条 —— 路径是 /viz/<slug>/，页面文件是
  src/pages/viz/<slug>.astro。
*/
export const VIZ_PAGES = [
  {
    slug: "exoplanets",
    title: "系外行星图谱",
    desc: "三十多年里找到的每一颗系外行星，按公转周期和个头摆在一张图上。",
  },
  {
    slug: "exoplanet-map",
    title: "系外行星在哪儿",
    desc: "把有行星的恒星放回银河系里的真实位置，一张能拖着转的三维星图。",
  },
] as const;

export type VizSlug = (typeof VIZ_PAGES)[number]["slug"];

export function vizPage(slug: VizSlug) {
  // VizSlug 就是从这张表里推出来的，所以一定找得到
  return VIZ_PAGES.find(page => page.slug === slug)!;
}
