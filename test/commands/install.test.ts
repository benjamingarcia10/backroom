import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { APPLE_TOUCH_ICON, CHROME_LIGHT, MANIFEST_ICONS } from '../../src/shared/appearance.ts'

const root = path.join(import.meta.dirname, '..', '..')
const read = (file: string) => readFile(path.join(root, file), 'utf8')

describe('installing to a home screen', () => {
  it('gives the manifest the same light chrome colour as the page and the tokens', async () => {
    const html = await read('index.html')
    expect(html).toMatch(new RegExp(`name="theme-color" media="\\(prefers-color-scheme: light\\)" content="${CHROME_LIGHT}"`))
    expect(await read('src/app/styles/tokens.css')).toMatch(new RegExp(`--color-chrome-solid: light-dark\\(${CHROME_LIGHT},`))
  })

  it('links the manifest and an apple touch icon, and every icon it names exists', async () => {
    const html = await read('index.html')
    expect(html).toContain('<link rel="manifest" href="/api/manifest" />')
    expect(html).toContain(`<link rel="apple-touch-icon" href="${APPLE_TOUCH_ICON}" />`)
    for (const icon of [...MANIFEST_ICONS.map((entry) => entry.src), APPLE_TOUCH_ICON]) {
      await expect(access(path.join(root, 'public', icon)), icon).resolves.toBeUndefined()
    }
    expect(MANIFEST_ICONS.some((icon) => icon.purpose === 'maskable')).toBe(true)
  })

  it('never lets the page be zoomed out of reach, and lets it run under the notch', async () => {
    const html = await read('index.html')
    expect(html).toContain('viewport-fit=cover')
    expect(html).not.toMatch(/user-scalable=no|maximum-scale/)
  })
})
