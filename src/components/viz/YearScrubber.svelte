<script lang="ts">
  /*
    年份拖动条 + 播放按钮。几张图都有「看它一年年长出来」这个玩法，
    所以单拎出来：年份由外面的图持有（bind:year），这里只负责改它。
  */
  let {
    year = $bindable(),
    min,
    max,
    stepMs = 550,
  }: {
    year: number;
    min: number;
    max: number;
    /** 播放时每一年停多久，毫秒 */
    stepMs?: number;
  } = $props();

  let playing = $state(false);

  $effect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (year >= max) playing = false;
      else year++;
    }, stepMs);
    return () => clearInterval(timer);
  });

  function toggle() {
    if (playing) {
      playing = false;
      return;
    }
    // 已经在最后一年了，再按播放就从头来
    if (year >= max) year = min;
    playing = true;
  }
</script>

<div class="scrubber">
  <button type="button" class="viz-btn" onclick={toggle} aria-pressed={playing}>
    {playing ? "暂停" : "播放"}
  </button>
  <label>
    <span>{min}</span>
    <input
      type="range"
      {min}
      {max}
      step="1"
      bind:value={year}
      oninput={() => (playing = false)}
      aria-label="发现年份"
      aria-valuetext={`${year} 年`}
    />
    <span>{max}</span>
  </label>
</div>

<style>
  .scrubber {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }
  button {
    min-width: 4.5rem;
  }
  label {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.5rem;
    color: var(--muted-foreground);
    font-family: var(--font-stack-mono);
    font-size: 0.75rem;
  }
  input {
    flex: 1;
    min-width: 0;
    /* 拖动条本身给足高度，手指才按得住 */
    height: 1.75rem;
    accent-color: var(--accent);
  }
</style>
