// Usage:
//   node render.mjs                                  render every scene in both languages
//   node render.mjs --scene 01-architecture --lang en
//   node render.mjs --preview --times 2,5,11         write PNG frames to .preview/ instead of GIFs
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import gifenc from 'gifenc';
import { PNG } from 'pngjs';

const { GIFEncoder, quantize } = gifenc;

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const SCENES = ['01-architecture', '02-user-journey', '03-credential-resolution', '04-metering-quota', '05-release-rollback'];
const LANGS = ['zh', 'en'];
const WIDTH = 1200;
const HEIGHT = 675;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Large flat areas must keep their exact color; the quantizer otherwise merges
// white with tinted near-whites and the cards come out grey-green.
// gifenc's applyPalette caches per rgb565 bucket, which maps pure white to
// whichever near-white hit the bucket first, so colors are mapped exactly below.
const ANCHOR_COLORS = [
  [255, 255, 255], [246, 247, 251], [15, 23, 42], [30, 41, 59], [51, 65, 85], [100, 116, 139],
  [148, 163, 184], [226, 232, 240], [229, 231, 235], [241, 245, 249], [37, 99, 235], [124, 58, 237],
  [13, 148, 136], [217, 119, 6], [71, 85, 105], [22, 163, 74], [220, 38, 38], [234, 241, 255],
  [242, 236, 255], [227, 246, 243], [255, 244, 224], [238, 242, 246],
];

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const preview = args.includes('--preview');
const scenes = opt('scene') ? [opt('scene')] : SCENES;
const langs = opt('lang') ? [opt('lang')] : LANGS;
const previewTimes = (opt('times') || '').split(',').filter(Boolean).map(Number);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--force-color-profile=srgb', '--hide-scrollbars'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });

  for (const scene of scenes) {
    for (const lang of langs) {
      const url = `${pathToFileURL(join(here, 'scene.html')).href}?scene=${scene}&lang=${lang}`;
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForFunction('window.__ready === true');
      await page.evaluate(() => document.fonts.ready);
      const meta = await page.evaluate(() => Engine.meta());

      const shoot = async (t) => {
        await page.evaluate((tt) => Engine.renderAt(tt), t);
        return Buffer.from(await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } }));
      };

      if (preview) {
        const outDir = join(here, '.preview');
        mkdirSync(outDir, { recursive: true });
        const times = previewTimes.length ? previewTimes : [meta.duration];
        for (const t of times) {
          const file = join(outDir, `${scene}-${lang}-${t}.png`);
          writeFileSync(file, await shoot(t));
          console.log(`preview ${file}`);
        }
        continue;
      }

      const frameCount = Math.round(meta.duration * meta.fps) + 1;
      const pngs = [];
      for (let i = 0; i < frameCount; i++) pngs.push(await shoot(i / meta.fps));

      const sampleStep = Math.max(1, Math.floor(frameCount / 16));
      const samples = [];
      for (let i = 0; i < frameCount; i += sampleStep) samples.push(i);
      samples.push(frameCount - 1);
      const pixelStride = 3;
      const perFrame = Math.ceil((WIDTH * HEIGHT) / pixelStride);
      const sampleData = new Uint8Array(perFrame * 4 * samples.length);
      let o = 0;
      for (const i of samples) {
        const { data } = PNG.sync.read(pngs[i]);
        for (let p = 0; p < WIDTH * HEIGHT; p += pixelStride) {
          sampleData[o++] = data[p * 4];
          sampleData[o++] = data[p * 4 + 1];
          sampleData[o++] = data[p * 4 + 2];
          sampleData[o++] = 255;
        }
      }
      const palette = quantize(sampleData.subarray(0, o), 255 - ANCHOR_COLORS.length);
      palette.push(...ANCHOR_COLORS);
      const transparentIndex = palette.length;
      palette.push([255, 0, 255]);

      const gif = GIFEncoder();
      const frameDelay = Math.round(1000 / meta.fps);
      let shown = null;
      let pending = null;
      const flush = () => {
        if (!pending) return;
        const first = pending.first;
        gif.writeFrame(pending.index, WIDTH, HEIGHT, {
          palette: first ? palette : undefined,
          delay: pending.delay,
          repeat: first ? 0 : undefined,
          transparent: !first,
          transparentIndex,
          dispose: 1,
        });
      };

      const nearest = new Map();
      const mapColors = (data) => {
        const index = new Uint8Array(WIDTH * HEIGHT);
        for (let p = 0; p < index.length; p++) {
          const r = data[p * 4], g = data[p * 4 + 1], b = data[p * 4 + 2];
          const key = (r << 16) | (g << 8) | b;
          let k = nearest.get(key);
          if (k === undefined) {
            let best = Infinity;
            for (let c = 0; c < transparentIndex; c++) {
              const [pr, pg, pb] = palette[c];
              const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
              if (d < best) { best = d; k = c; if (d === 0) break; }
            }
            nearest.set(key, k);
          }
          index[p] = k;
        }
        return index;
      };

      for (let i = 0; i < frameCount; i++) {
        const { data } = PNG.sync.read(pngs[i]);
        const index = mapColors(data);
        if (!shown) {
          pending = { index, delay: frameDelay, first: true };
          shown = index;
          continue;
        }
        const delta = new Uint8Array(index.length);
        let changed = 0;
        for (let p = 0; p < index.length; p++) {
          if (index[p] === shown[p]) {
            delta[p] = transparentIndex;
          } else {
            delta[p] = index[p];
            changed++;
          }
        }
        if (changed === 0) {
          pending.delay += frameDelay;
          continue;
        }
        flush();
        pending = { index: delta, delay: frameDelay, first: false };
        shown = index;
      }
      pending.delay += Math.round(meta.hold * 1000);
      flush();
      gif.finish();

      const outDir = join(repoRoot, 'assets', 'diagrams', lang);
      mkdirSync(outDir, { recursive: true });
      const gifPath = join(outDir, `${scene}.gif`);
      writeFileSync(gifPath, gif.bytes());
      writeFileSync(join(outDir, `${scene}.png`), pngs[pngs.length - 1]);
      const kb = (statSync(gifPath).size / 1024).toFixed(0);
      console.log(`${lang}/${scene}.gif  ${frameCount} frames  ${kb} KB`);
    }
  }
} finally {
  await browser.close();
}
