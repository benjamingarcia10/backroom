import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '../../src/app')
const stylesheets = Object.fromEntries(
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.css'))
    .map((file) => [file.replaceAll('\\', '/'), readFileSync(path.join(root, file), 'utf8')]),
)

/**
 * Every `:hover` selector in a stylesheet with the at-rules around it. Blocks
 * are matched by their braces, which is enough for stylesheets that hold no
 * braces inside strings.
 */
function hoverRules(css: string): { selector: string; within: string[] }[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: { selector: string; within: string[] }[] = []
  const stack: string[] = []
  let prelude = ''
  for (const char of source) {
    if (char === '{') {
      const block = prelude.trim()
      if (!block.startsWith('@') && block.includes(':hover')) found.push({ selector: block, within: [...stack] })
      stack.push(block)
      prelude = ''
    } else if (char === '}') {
      stack.pop()
      prelude = ''
    } else if (char === ';') {
      prelude = ''
    } else {
      prelude += char
    }
  }
  return found
}

/** A phone keeps a tapped element hovered until the next tap, so a hover style must only reach a real pointer. */
const gated = (within: string[]) => within.some((rule) => /^@media\b.*\(\s*hover\s*:\s*hover\s*\)/.test(rule))

describe('hover styles', () => {
  it('finds the stylesheets', () => {
    expect(Object.keys(stylesheets).length).toBeGreaterThan(10)
  })

  it('reads a hover rule outside a hover media query as ungated', () => {
    const [rule] = hoverRules('.a { color: red; }\n.b:hover { color: blue; }')
    expect(rule && gated(rule.within)).toBe(false)
    const [nested] = hoverRules('@media (hover: hover) and (pointer: fine) { .a { &:hover { color: red; } } }')
    expect(nested && gated(nested.within)).toBe(true)
  })

  it('only apply on a device that can hover', () => {
    const ungated = Object.entries(stylesheets).flatMap(([file, css]) =>
      hoverRules(css)
        .filter((rule) => !gated(rule.within))
        .map((rule) => `${file}: ${rule.selector}`),
    )
    expect(ungated).toEqual([])
  })
})
