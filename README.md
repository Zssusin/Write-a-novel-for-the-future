# clarkebelt

硬科幻爱好者的笔记站：现实科技解读、原创故事、创作工具箱、书目推荐。

线上地址：<https://clarkebelt.org>

## 它是怎么跑起来的

一个纯静态站。文章是仓库里的 Markdown，推进 `main` 之后 Cloudflare 构建、
把 `dist/` 整个当 CDN 发出去。

```
写作 ──► /admin/（后台，浏览器里直接调 GitHub API）
          │
          ├─ 或者直接改 src/content/posts/*.md
          ▼
       commit 到 main
          │
          ▼
   Cloudflare 构建（npm run build）
          │
          ▼
   Workers 静态资源层 ──────────────► 文章、CSS、图片、Pagefind 索引……
          └─ /img/* 仍走 worker/index.js ──► R2 桶（只为老地址兜底）
```

全链路没有数据库，也没有需要盯着的服务器进程。

`/viz/` 下面的图表用的数据走的也是这条路：GitHub Actions 定时去上游取，
有变化就把数据文件提交进 `main`。详见 [docs/数据采集.md](docs/数据采集.md)。

图片 2026-08-26 从 R2 搬回了仓库（`src/content/posts/img/`），由 Astro 在
构建时处理 —— 它自己量尺寸、自己出各档缩略图、自己加内容哈希。
换来的是写文章时不用再管文件名、尺寸和上传，代价是图片进 git（当时 19 张
共 1.2 MB）。

[`worker/index.js`](worker/index.js) 和 R2 桶都**留着没动**，
`/img/...` 那批老地址照常能开 —— 站外可能有人引用过。新图不再往那儿传。

## 上手

需要 Node ≥ 22.12（用 nvm 装）。

```bash
npm install
npm run dev      # http://localhost:4321
```

| 命令                  | 作用                                               |
| :-------------------- | :------------------------------------------------- |
| `npm run dev`         | 本地开发服务器                                     |
| `npm run build`       | 校验 + 类型检查 + 构建 + Pagefind 建索引           |
| `npm run preview`     | 本地预览构建产物                                   |
| `npm run check:posts` | 只跑文章校验（uid 是否重复、系列 part 是否撞车……） |
| `npm run uid`         | 生成一个新的 uid，贴进新文章的 frontmatter         |
| `npm run lint`        | ESLint                                             |
| `npm run format`      | Prettier 格式化                                    |

`npm run build` 是唯一一条构建路径——CI 和 Cloudflare 跑的都是它。
本地过了，线上基本就不会挂。

## 写一篇文章

新文章放 `src/content/posts/<英文短横线名>.md`，文件名就是网址。
frontmatter 的字段和约束定义在 [`src/content.config.ts`](src/content.config.ts)，
跨文件的约束（uid 不重复、同系列 part 不重复）由
[`scripts/check-posts.mjs`](scripts/check-posts.mjs) 在构建前检查。

具体工序见 `docs/`：

| 文档                             | 讲什么                                 |
| :------------------------------- | :------------------------------------- |
| [后台发布](docs/后台发布.md)     | `/admin/` 怎么登录、怎么发、有哪些坑   |
| [图片工作流](docs/图片工作流.md) | 图片放哪、怎么在文章里引用、封面图要求 |
| [翻译工序](docs/翻译工序.md)     | 授权、分篇、译文与注解的写法           |
| [站标](docs/站标.md)             | favicon 的唯一源文件与重新生成步骤     |

## 关于主题

本站基于 [AstroPaper](https://github.com/satnaing/astro-paper) v6.1.0
（作者 [Sat Naing](https://satnaing.dev)，MIT 许可，见 [LICENSE](LICENSE)）。

**这是一次性快照，不跟随上游。** 主题代码是复制进来的，之后按本站需要改过不少
（首页、归档、OG 图生成、字体加载、`src/styles/glass.css` 那套材质、系列导航与
译文出处组件都是自己写的），已经没有机械化的升级路径。上游发新版时，只能人工
挑补丁——所以别指望 `git merge`，也别为了「方便升级」把改动改回去。

## 技术栈

[Astro](https://astro.build/) · [TypeScript](https://www.typescriptlang.org/) ·
[TailwindCSS](https://tailwindcss.com/) · [Pagefind](https://pagefind.app/)（静态搜索） ·
[Svelte](https://svelte.dev/) + [D3](https://d3js.org/)（交互图表） ·
[Sveltia CMS](https://github.com/sveltia/sveltia-cms)（后台） ·
[Satori](https://github.com/vercel/satori) + [Sharp](https://sharp.pixelplumbing.com/)（动态 OG 图） ·
[Cloudflare Workers](https://workers.cloudflare.com/)（部署） ·
[Cloudflare R2](https://developers.cloudflare.com/r2/)（图片）

## 许可

**代码和文章分开授权**，别把这个仓库整体当成 MIT 的。

| 部分                                    | 许可            |                                    |
| :-------------------------------------- | :-------------- | :--------------------------------- |
| 代码（组件、脚本、样式、`docs/`、配置） | MIT             | [LICENSE](LICENSE)                 |
| 文章（`src/content/**`）                | CC BY-NC-SA 4.0 | [LICENSE-content](LICENSE-content) |

代码你随便拿去用。文章可以转载和改写，但要署名、非商业、并以相同许可分享。

两条例外，都写在 [LICENSE-content](LICENSE-content) 里：

- **译文不在 CC 授权范围内。** 带 `source` 字段的文章是外站文章的中文翻译，
  原文的权利属于原作者，本仓库无权代为许可。转载译文请另外取得原作者同意。
- **图片（`src/content/posts/img/`）不在 CC 授权范围内。**
  2026-08-26 起图片存在仓库里，但许可上被明确排除 —— 里面混着公有领域的
  航天照片、按合理使用收录的书影和动画截图、以及本站自制的图表，
  权利状态完全不同，逐张单说。

想做许可之外的事（比如商业转载），来问就是了。
