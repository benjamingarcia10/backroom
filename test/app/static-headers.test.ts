import { describe, expect, it } from 'vitest'
import headersFile from '../../public/_headers?raw'

/** The headers Workers static assets add to every page and file, read from the `_headers` file vite copies into the build. */
function headersForEveryPath(): Map<string, string> {
  const lines = headersFile.split(/\r?\n/)
  const headers = new Map<string, string>()
  let inBlock = false
  for (const line of lines) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    if (!/^\s/.test(line)) {
      inBlock = line.trim() === '/*'
      continue
    }
    if (!inBlock) continue
    const colon = line.indexOf(':')
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim())
  }
  return headers
}

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((words) => words[0])
      .map(([name = '', ...sources]) => [name, sources]),
  )
}

describe('the static assets', () => {
  const headers = headersForEveryPath()

  it('refuse framing, sniffing and cross-origin openers', () => {
    expect(headers.get('x-frame-options')).toBe('DENY')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
    expect(headers.get('cross-origin-opener-policy')).toBe('same-origin')
    expect(headers.get('referrer-policy'), 'never no-referrer, which would blank the Origin header on the app’s own writes').toBe('same-origin')
  })

  it('run only the app’s own scripts, styles and requests', () => {
    const policy = directives(headers.get('content-security-policy') ?? '')
    expect(policy.get('default-src')).toEqual(["'self'"])
    expect(policy.get('script-src')).toEqual(["'self'"])
    expect(policy.get('style-src')).toEqual(["'self'"])
    expect(policy.get('connect-src')).toEqual(["'self'"])
    expect(policy.get('object-src')).toEqual(["'none'"])
    expect(policy.get('base-uri')).toEqual(["'none'"])
    expect(policy.has('form-action'), 'the sign-in form redirects to Google, which form-action would block').toBe(false)
    expect(policy.get('frame-ancestors')).toEqual(["'none'"])
  })

  it('show Markdown images from https hosts and the stylesheets’ inline icons', () => {
    expect(directives(headers.get('content-security-policy') ?? '').get('img-src')).toEqual(["'self'", 'https:', 'data:'])
  })
})
