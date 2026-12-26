import '@fontsource/rajdhani/500.css';
import '@fontsource/rajdhani/600.css';
import '@fontsource/rajdhani/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import './styles.css';
import { App } from './app/App';
import { preloadArenaAssets } from './render/AssetRegistry';

const boot = document.getElementById('boot')!;
const msg = boot.querySelector('.boot-msg')!;
const bar = boot.querySelector<HTMLElement>('.boot-bar i')!;

async function start(): Promise<void> {
  bar.style.width = '8%';
  msg.textContent = 'Loading military assets…';
  await preloadArenaAssets((frac, label) => {
    bar.style.width = `${Math.round(8 + frac * 84)}%`;
    msg.textContent = label;
  });
  bar.style.width = '95%';
  msg.textContent = 'Initializing 128-tick arena…';
  await new Promise((r) => setTimeout(r, 0));
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const app = new App(canvas, document.getElementById('ui')!);
  (window as unknown as { __arena: App }).__arena = app;
  bar.style.width = '100%';
  msg.textContent = 'Ready';
  boot.classList.add('done');
  setTimeout(() => boot.remove(), 600);
}

start().catch((err) => {
  console.error(err);
  msg.textContent = `Failed to start: ${(err as Error).message}. WebGL2 is required.`;
  boot.classList.add('error');
});
