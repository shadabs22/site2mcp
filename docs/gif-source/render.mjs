// Rebuilds the GIFs in docs/ from their HTML scenes. Run from the site2mcp folder (needs ffmpeg on PATH):
//   node docs/gif-source/render.mjs                       → docs/site2mcp-demo.gif  (scene.html)
//   node docs/gif-source/render.mjs title.html site2mcp-title.gif 15 960 320
//   add a list of seconds at the end (e.g. 1,2.5,6) to save just those frames as PNGs, for a preview
import { chromium } from 'playwright';
import { mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const [scene = 'scene.html', gif = 'site2mcp-demo.gif', fpsArg = '12', w = '960', h = '540', only] = process.argv.slice(2);
const frames = join(here, 'frames'), out = join(here, '..', gif), fps = Number(fpsArg);
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
await page.goto(pathToFileURL(join(here, scene)).href);
if (only) {
  for (const [i, t] of only.split(',').entries()) {
    await page.evaluate(t => window.render(t), Number(t));
    await page.screenshot({ path: join(frames, `preview-${i}.png`) });
  }
  await browser.close();
  console.log(`previews in ${frames}`);
  process.exit(0);
}
const n = Math.ceil((await page.evaluate(() => window.DURATION)) * fps);
for (let i = 0; i < n; i++) {
  await page.evaluate(t => window.render(t), i / fps);
  await page.screenshot({ path: join(frames, `f${String(i).padStart(4, '0')}.png`) });
}
await browser.close();
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(frames, 'f%04d.png'),
  '-vf', 'split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  '-loop', '0', out], { stdio: 'inherit' });
rmSync(frames, { recursive: true, force: true });
console.log(`${n} frames → ${out}`);
