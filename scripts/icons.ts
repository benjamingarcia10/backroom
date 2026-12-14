/**
 * Draws the home screen icons in public/icons/ from public/icon.svg, so a
 * business gets working icons without supplying artwork. Run it again after
 * changing icon.svg: `node scripts/icons.ts`.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from '@playwright/test'

const root = path.join(import.meta.dirname, '..')
const svg = await readFile(path.join(root, 'public', 'icon.svg'), 'utf8')
const glyph = svg.match(/<path[^>]*\/>/)?.[0]
const fill = svg.match(/<rect[^>]*fill="([^"]+)"/)?.[1]
if (!glyph || !fill) throw new Error('public/icon.svg needs a <rect fill> background and one <path> glyph')

/** The glyph on a full square, scaled to `scale` of the side and centred. */
function square(scale: number): string {
  const offset = (64 - 64 * scale) / 2
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${fill}"/><g transform="translate(${offset} ${offset}) scale(${scale})">${glyph}</g></svg>`
}

const icons = [
  // Rounded corners of its own, for browsers that show the icon as it is.
  { file: 'icon-192.png', size: 192, source: svg },
  { file: 'icon-512.png', size: 512, source: svg },
  // Full bleed with the glyph inside the safe circle, for Android's masks.
  { file: 'maskable-512.png', size: 512, source: square(0.7) },
  // iOS rounds the corners itself and shows transparency as black.
  { file: 'apple-touch-icon.png', size: 180, source: square(0.85) },
]

const browser = await chromium.launch()
try {
  for (const icon of icons) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size } })
    await page.setContent(`<html><body style="margin:0;background:transparent">${icon.source.replace('<svg ', `<svg width="${icon.size}" height="${icon.size}" `)}</body></html>`)
    await page.screenshot({ path: path.join(root, 'public', 'icons', icon.file), omitBackground: true })
    await page.close()
    console.log(`public/icons/${icon.file}`)
  }
} finally {
  await browser.close()
}
