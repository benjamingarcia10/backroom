import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { renderMarkdown, safeHref } from '../../src/app/lib/markdown.ts'

const html = (source: string) => renderToStaticMarkup(renderMarkdown(source).content)

describe('renderMarkdown', () => {
  it('renders the usual Markdown', () => {
    const out = html('## Opening\n\nUnlock the **front** door, then _count_ the till.\n\n1. Lights\n2. Music\n\n- [Supplier](https://example.com/order)')
    expect(out).toContain('<h2 id="h-opening">Opening</h2>')
    expect(out).toContain('<strong>front</strong>')
    expect(out).toContain('<em>count</em>')
    expect(out).toMatch(/<ol><li>Lights<\/li><li>Music<\/li><\/ol>/)
    expect(out).toContain('href="https://example.com/order"')
  })

  it('shows a script tag as text and never as an element', () => {
    const out = html('Before\n\n<script>alert(1)</script>\n\nAfter <script>alert(2)</script>')
    expect(out).not.toMatch(/<script/i)
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(out).toContain('&lt;script&gt;alert(2)')
  })

  it('drops event attributes by never passing raw HTML through', () => {
    const out = html('<img src=x onerror="alert(1)">\n\nInline <b onclick="alert(2)">bold</b> and <a href="#" onmouseover="alert(3)">a</a>')
    expect(out).not.toMatch(/<img/i)
    expect(out).not.toMatch(/<b[\s>]/i)
    expect(out, 'no element carries an event attribute').not.toMatch(/<[a-z][^>]*\son\w+=/i)
    expect(out).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
  })

  it('removes javascript and data links but keeps their text', () => {
    for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', ' javascript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x']) {
      const out = html(`[click me](<${href}>)`)
      expect(out, href).not.toMatch(/href=/)
      expect(out, href).toContain('click me')
    }
    expect(html('<javascript:alert(1)>')).not.toMatch(/href=/)
  })

  it('opens web links safely and keeps mail links', () => {
    expect(html('[site](https://example.com)')).toContain(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>',
    )
    expect(html('[mail](mailto:team@example.com)')).toContain('href="mailto:team@example.com"')
  })

  it('shows images only from the web, and drops script sources', () => {
    expect(html('![logo](https://example.com/logo.png)')).toMatch(/<img src="https:\/\/example.com\/logo.png" alt="logo"/)
    const blocked = html('![x](javascript:alert(1))')
    expect(blocked).not.toMatch(/<img/)
    expect(blocked).toContain('x')
  })

  it('drops plain http images, which would load over a connection anyone on the network can read and change', () => {
    const out = html('![logo](http://example.com/logo.png)')
    expect(out).not.toMatch(/<img/)
    expect(out).toContain('logo')
    expect(html('[site](http://example.com)'), 'links keep http').toContain('href="http://example.com"')
  })

  it('decodes entities once, so text reads as typed', () => {
    expect(html('Fish &amp; chips &lt;3 &#169;')).toContain('Fish &amp; chips &lt;3 ©')
  })

  it('lists the headings with the ids the page uses, made unique, with a # heading under the page title', () => {
    const { headings } = renderMarkdown('# Title\n\n## Steps\n\n### First step\n\n## Steps\n\n#### Deep')
    expect(headings).toEqual([
      { id: 'h-title', text: 'Title', depth: 2 },
      { id: 'h-steps', text: 'Steps', depth: 2 },
      { id: 'h-first-step', text: 'First step', depth: 3 },
      { id: 'h-steps-2', text: 'Steps', depth: 2 },
    ])
    expect(html('## Steps\n\n## Steps')).toContain('id="h-steps-2"')
  })

  it('never gives two headings the same id, even when one title looks like a numbered repeat', () => {
    const { headings } = renderMarkdown('## Steps\n\n## Steps\n\n## Steps 2\n\n## Steps 2')
    const ids = headings.map((heading) => heading.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids[0]).toBe('h-steps')
  })

  it('shows a task list as checkboxes with no stray brackets', () => {
    const out = html('- [ ] Count the float\n- [x] Lock the door')
    expect(out).not.toContain('[ ]')
    expect(out).not.toContain('[x]')
    expect(out).toMatch(/<li class="task"><input type="checkbox" disabled=""[^>]*\/>Count the float<\/li>/)
    expect(out).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Lock the door/)
  })

  it('renders a 20 kB page without catastrophic slowness', () => {
    const section = '## Section\n\nSome **bold** text with a [link](https://example.com) and a list:\n\n- one\n- two\n- three\n\n'
    const source = section.repeat(Math.ceil(20_000 / section.length))
    const started = performance.now()
    html(source)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('safeHref', () => {
  it('keeps http, https, mailto and paths inside the app', () => {
    expect(safeHref('http://example.com')).toBe('http://example.com')
    expect(safeHref('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c')
    expect(safeHref('mailto:a@example.com')).toBe('mailto:a@example.com')
    expect(safeHref('/handbook')).toBe('/handbook')
  })

  it('normalises a path inside the app to the path the browser will follow', () => {
    expect(safeHref('/handbook/../people?x=1#a')).toBe('/people?x=1#a')
    expect(safeHref('/handbook/x?a=1#frag')).toBe('/handbook/x?a=1#frag')
  })

  it('keeps a link to a heading on the same page as typed', () => {
    expect(safeHref('#top')).toBe('#top')
    expect(safeHref('#h-steps')).toBe('#h-steps')
    expect(html('[jump](#h-steps)')).toContain('<a href="#h-steps" rel="noopener noreferrer">jump</a>')
  })

  it('drops links relative to the current page, whose meaning changes with where the text is shown', () => {
    for (const href of ['?x=1', 'foo/bar', './x', '../x', 'x']) {
      expect(safeHref(href), href).toBeNull()
    }
    expect(html('[rel](foo/bar)')).toBe('<p>rel</p>')
  })

  it('refuses relative links that leave the app', () => {
    for (const href of [
      '//evil.example.com/x',
      '/\\evil.example.com',
      '\\\\evil.example.com',
      '/.//evil.example.com',
      '/..//evil.example.com',
      '/\t/evil.example.com',
      '/\n/evil.example.com',
      '\\/evil.example.com',
      '/a/..//evil.example.com',
      '/%2e//evil.example.com',
      '/%2E%2E//evil.example.com',
      './/evil.example.com',
      '..//evil.example.com',
      'x/..//evil.example.com',
      '\t//evil.example.com',
      '/\r\n/evil.example.com',
      '?//evil.example.com',
    ]) {
      expect(safeHref(href), JSON.stringify(href)).toBeNull()
    }
    expect(html('[x](//evil.example.com/x)')).not.toMatch(/href=/)
  })

  it('keeps a fragment on the page whatever follows the #', () => {
    for (const href of ['#//evil.example.com', '#/\\evil.example.com', '#javascript:alert(1)']) {
      const kept = safeHref(href)
      expect(kept, href).toBe(href)
      expect(new URL(kept ?? '', 'https://app.invalid/handbook/page').origin, href).toBe('https://app.invalid')
    }
  })

  it('refuses every other scheme', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://example.com', 'tel:123', '']) {
      expect(safeHref(href), href).toBeNull()
    }
  })
})
