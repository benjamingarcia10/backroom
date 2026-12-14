import type { Page } from '@playwright/test'

export interface ContrastFailure {
  text: string
  ratio: number
  required: number
  color: string
  background: string
}

/**
 * Measures every visible piece of text against the background actually
 * painted behind it, and returns the pairs under the WCAG AA ratio. Large
 * text needs 3 to 1, everything else 4.5 to 1. Disabled controls are exempt,
 * as they are in WCAG.
 */
export async function contrastFailures(page: Page): Promise<ContrastFailure[]> {
  return page.evaluate(() => {
    type Rgba = [number, number, number, number]

    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('No 2D canvas in this browser')

    // Painting a colour and reading the pixel back turns any CSS colour syntax into plain sRGB.
    const parse = (color: string): Rgba => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }

    const over = (top: Rgba, bottom: Rgba): Rgba => {
      const alpha = top[3] + bottom[3] * (1 - top[3])
      if (alpha === 0) return [0, 0, 0, 0]
      const channel = (i: 0 | 1 | 2) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha
      return [channel(0), channel(1), channel(2), alpha]
    }

    const luminance = ([r, g, b]: Rgba): number => {
      const linear = (value: number) => {
        const s = value / 255
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    const pageColor = parse(getComputedStyle(document.documentElement).backgroundColor)

    const backgroundBehind = (element: Element): Rgba => {
      let color: Rgba = [0, 0, 0, 0]
      for (let node: Element | null = element; node && color[3] < 0.999; node = node.parentElement) {
        color = over(color, parse(getComputedStyle(node).backgroundColor))
      }
      return over(color, [pageColor[0], pageColor[1], pageColor[2], 1])
    }

    const failures: ContrastFailure[] = []
    const seen = new Set<Element>()
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement
      const text = node.textContent?.trim()
      if (!element || !text || seen.has(element)) continue
      seen.add(element)
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
      if (element.closest('.visually-hidden, [aria-hidden="true"], :disabled, [aria-disabled="true"], script, style')) continue
      const box = element.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue

      const style = getComputedStyle(element)
      const background = backgroundBehind(element)
      const color = over(parse(style.color), background)
      const lighter = Math.max(luminance(color), luminance(background))
      const darker = Math.min(luminance(color), luminance(background))
      const ratio = (lighter + 0.05) / (darker + 0.05)

      const size = Number.parseFloat(style.fontSize)
      const bold = Number.parseInt(style.fontWeight, 10) >= 700
      const required = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5

      if (ratio < required) {
        failures.push({
          text: text.slice(0, 40),
          ratio: Math.round(ratio * 100) / 100,
          required,
          color: style.color,
          background: `rgb(${background.slice(0, 3).map(Math.round).join(' ')})`,
        })
      }
    }
    return failures
  })
}
