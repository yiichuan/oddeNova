import type { StrudelService } from '../../src/services/strudel';
import { formatPlaybackTime } from '../../src/lib/strudel-timing';

export async function mountPlayer(
  engine: StrudelService,
  initialize: () => Promise<void>,
  check: (code: string) => Promise<{ seconds: number; cycles: number }>,
) {
  const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
  const reload = document.querySelector<HTMLButtonElement>('#reload')!;
  const seek = document.querySelector('input')!;
  const status = document.querySelector('output')!;
  const canvas = document.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  let cycles = 1,
    seconds = 0,
    playing = false;
  const showError = (e: unknown) => {
    status.textContent = String(e);
  };
  function position(fraction: number) {
    seek.value = String(fraction * 1000);
    document.getElementById('elapsed')!.textContent = formatPlaybackTime(fraction * seconds);
  }
  async function load() {
    reload.disabled = toggle.disabled = seek.disabled = true;
    engine.stop();
    status.textContent = '正在读取作品…';
    try {
      const res = await fetch(location.pathname + '/code');
      if (!res.ok) throw Error('无法读取文件，请确认 nova play 仍在运行');
      const code = await res.text();
      ({ cycles, seconds } = await check(code));
      engine.setCode(code);
      position(0);
      document.getElementById('title')!.textContent = code.match(/^\s*\/\/\s*(.+)/)?.[1] || 'music.strudel';
      document.getElementById('duration')!.textContent = formatPlaybackTime(seconds);
      document.getElementById('meta')!.textContent = cycles + ' CYCLES  /  LOOP';
      toggle.disabled = seek.disabled = false;
      status.textContent = '已载入 · 空格键播放或暂停';
    } catch (e) {
      showError(e);
    } finally {
      reload.disabled = false;
    }
  }
  engine.onStateChange((state) => {
    playing = state.isPlaying;
    toggle.textContent = playing ? 'Ⅱ  暂停' : '▶  播放';
    if (state.error) status.textContent = state.error;
  });
  toggle.onclick = async () => {
    if (playing) {
      engine.pause();
      return;
    }
    toggle.disabled = reload.disabled = true;
    try {
      status.textContent = '正在准备声音…';
      if (await engine.play()) status.textContent = '文件修改后，点「重新载入」更新作品';
      else status.textContent = '播放未启动，请重新载入';
    } catch (e) {
      showError(e);
    } finally {
      toggle.disabled = reload.disabled = false;
    }
  };
  reload.onclick = load;
  seek.oninput = () => {
    const fraction = Number(seek.value) / 1000;
    if (engine.seekPlayback(fraction, cycles)) position(fraction);
  };
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !e.repeat && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      toggle.click();
    }
  });
  function frame() {
    const cycle = engine.getPlaybackCycle();
    if (cycle !== null) position((cycle % cycles) / cycles);
    const bins = playing ? engine.sampleAudioSpectrum()?.bins : null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < 108; i++) {
      const level = bins ? bins[Math.floor((bins.length - 1) * Math.pow(i / 108, 2))] / 255 : 0;
      const h = 4 + level * 222;
      ctx.fillStyle = i / 108 < Number(seek.value) / 1000 ? '#d5fb77' : '#858e79';
      ctx.fillRect(10 * i, 120 - h / 2, 6, h);
    }
    requestAnimationFrame(frame);
  }
  try {
    await initialize();
    await load();
    frame();
  } catch (e) {
    showError(e);
  }
}
