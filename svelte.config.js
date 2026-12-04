import { vitePreprocess } from "@astrojs/svelte";

// 让 .svelte 里的 <script lang="ts"> 能用 TypeScript
export default {
  preprocess: vitePreprocess(),
};
