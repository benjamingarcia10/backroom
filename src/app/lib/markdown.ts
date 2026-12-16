/**
 * The one way the app turns Markdown typed by a person into something on
 * screen. It never produces an HTML string: Markdown is parsed into tokens
 * and each allowed token becomes a React element. Raw HTML in the source is
 * shown as the text that was typed, so a script tag or an event attribute
 * has nothing to run in. Links keep only the schemes `safeHref` allows, and
 * images only https.
 *
 * It pulls in the Markdown parser, so only lazy pages import it. Never
 * export it from `src/app/ui/index.ts`.
 */
import { createElement as h, Fragment, type ReactNode } from 'react'
import { Lexer, type Token, type Tokens } from 'marked'

export interface Heading {
  /** The element id, also the fragment a contents link points at. */
  id: string
  text: string
  depth: 2 | 3
}

export interface RenderedMarkdown {
  content: ReactNode
  /** The second and third level headings, in order, for an in-page contents list. */
  headings: Heading[]
}

const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:'])
const IMAGE_SCHEMES = new Set(['https:'])

const APP = new URL('https://app.invalid/')

/**
 * The target to put in the attribute, or null. Each form of href has one rule:
 *
 * - `#heading` is kept as typed. A fragment can only move within the page.
 * - An absolute URL is kept as typed when its scheme is allowed.
 * - A rooted path such as `/handbook/x?a=1#b` is kept when it stays on the
 *   app's own origin, in the normalised form that was checked. `//host`,
 *   `/\\host`, `/.//host` and `/%2e//host` all leave the site and are refused.
 * - Anything relative to the current page, such as `?x=1`, `foo/bar` or
 *   `../x`, is refused. The same text shows in the feed, the Today card and
 *   the editor's preview, so such a link would point somewhere different in
 *   each.
 *
 * The URL parser strips tabs and newlines, collapses dot segments and
 * lowercases the scheme the way the browser will when the link is followed,
 * so every check runs on what the browser would see.
 */
function allowed(href: string, schemes: Set<string>, local: boolean): string | null {
  const trimmed = href.trim()
  const cleaned = trimmed.replace(/[\t\n\r]/g, '')
  if (!cleaned) return null
  if (local && cleaned.startsWith('#')) return cleaned
  if (URL.canParse(cleaned)) {
    return schemes.has(new URL(cleaned).protocol) ? trimmed : null
  }
  if (!local || !cleaned.startsWith('/')) return null
  let url: URL
  try {
    url = new URL(cleaned, APP)
  } catch {
    return null
  }
  // `/.//host` stays on the site here but normalises to `//host`, which as an attribute would leave it.
  if (url.origin !== APP.origin || url.pathname.startsWith('//')) return null
  return `${url.pathname}${url.search}${url.hash}`
}

/** The link target when it is http, https, mailto or a path inside the app. Null for anything else. */
export function safeHref(href: string): string | null {
  return allowed(href, LINK_SCHEMES, true)
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
}

/** Markdown lets a person type `&amp;`. React escapes text itself, so entities are decoded once here. */
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match
  })
}

function plainText(tokens: Token[] | undefined): string {
  if (!tokens) return ''
  return tokens
    .map((token) => {
      if ('tokens' in token && token.tokens) return plainText(token.tokens)
      if (token.type === 'codespan' || token.type === 'html') return token.text
      return 'text' in token && typeof token.text === 'string' ? decode(token.text) : ''
    })
    .join('')
}

function slug(text: string): string {
  const base = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `h-${base || 'section'}`
}

class Renderer {
  readonly headings: Heading[] = []
  private readonly used = new Set<string>()

  /** `Steps`, `Steps` and `Steps 2` would all want `h-steps-2`, so each candidate is checked against every id handed out. */
  private uniqueId(text: string): string {
    const base = slug(text)
    let id = base
    for (let count = 2; this.used.has(id); count++) id = `${base}-${count}`
    this.used.add(id)
    return id
  }

  blocks(tokens: Token[]): ReactNode[] {
    return tokens.map((token, index) => this.block(token, index))
  }

  private block(token: Token, key: number): ReactNode {
    switch (token.type) {
      case 'space':
      case 'def':
        return null
      case 'heading': {
        const { depth, tokens } = token as Tokens.Heading
        // The page title is the only h1, so a `#` heading in the text becomes a second level heading.
        const level = Math.max(2, Math.min(depth, 6))
        const text = plainText(tokens)
        const id = this.uniqueId(text)
        if (level <= 3) this.headings.push({ id, text, depth: level as 2 | 3 })
        return h(`h${level}`, { key, id }, this.inline(tokens))
      }
      case 'paragraph':
        return h('p', { key }, this.inline((token as Tokens.Paragraph).tokens))
      case 'text': {
        const text = token as Tokens.Text
        return h('p', { key }, text.tokens ? this.inline(text.tokens) : decode(text.text))
      }
      case 'code':
        return h('pre', { key }, h('code', null, (token as Tokens.Code).text))
      case 'blockquote':
        return h('blockquote', { key }, this.blocks((token as Tokens.Blockquote).tokens))
      case 'hr':
        return h('hr', { key })
      case 'list': {
        const list = token as Tokens.List
        const start = typeof list.start === 'number' && list.start !== 1 ? list.start : undefined
        return h(list.ordered ? 'ol' : 'ul', { key, start }, list.items.map((item, index) => this.listItem(item, index)))
      }
      case 'table':
        return this.table(token as Tokens.Table, key)
      case 'html':
        // Raw HTML is shown as typed. This is what keeps script tags and event attributes inert.
        return h('p', { key }, (token as Tokens.HTML).text.trim())
      default:
        return 'raw' in token && typeof token.raw === 'string' ? h('p', { key }, token.raw) : null
    }
  }

  private listItem(item: Tokens.ListItem, key: number): ReactNode {
    // A tight item holds bare text, which reads as inline content rather than a paragraph.
    // The checkbox is drawn from `item.checked`, so its own token is skipped rather than shown as `[ ]`.
    const children = item.tokens
      .filter((token) => token.type !== 'checkbox')
      .map((token, index) => (token.type === 'text' ? this.inlineText(token as Tokens.Text, index) : this.block(token, index)))
    if (item.task) {
      return h(
        'li',
        { key, className: 'task' },
        h('input', { type: 'checkbox', checked: Boolean(item.checked), disabled: true, readOnly: true }),
        ...children,
      )
    }
    return h('li', { key }, ...children)
  }

  private inlineText(token: Tokens.Text, key: number): ReactNode {
    return token.tokens ? h(Fragment, { key }, this.inline(token.tokens)) : decode(token.text)
  }

  private table(table: Tokens.Table, key: number): ReactNode {
    const style = (index: number) => {
      const align = table.align[index]
      return align ? { textAlign: align } : undefined
    }
    return h(
      'div',
      { key, className: 'table' },
      h(
        'table',
        null,
        h(
          'thead',
          null,
          h('tr', null, table.header.map((cell, index) => h('th', { key: index, scope: 'col', style: style(index) }, this.inline(cell.tokens)))),
        ),
        h(
          'tbody',
          null,
          table.rows.map((row, rowIndex) =>
            h('tr', { key: rowIndex }, row.map((cell, index) => h('td', { key: index, style: style(index) }, this.inline(cell.tokens)))),
          ),
        ),
      ),
    )
  }

  inline(tokens: Token[] | undefined): ReactNode[] {
    if (!tokens) return []
    return tokens.map((token, index) => this.inlineToken(token, index))
  }

  private inlineToken(token: Token, key: number): ReactNode {
    switch (token.type) {
      case 'text': {
        const text = token as Tokens.Text
        return text.tokens ? h(Fragment, { key }, this.inline(text.tokens)) : decode(text.text)
      }
      case 'escape':
        return (token as Tokens.Escape).text
      case 'strong':
        return h('strong', { key }, this.inline((token as Tokens.Strong).tokens))
      case 'em':
        return h('em', { key }, this.inline((token as Tokens.Em).tokens))
      case 'del':
        return h('del', { key }, this.inline((token as Tokens.Del).tokens))
      case 'codespan':
        return h('code', { key }, (token as Tokens.Codespan).text)
      case 'br':
        return h('br', { key })
      case 'link': {
        const link = token as Tokens.Link
        const children = this.inline(link.tokens)
        const href = safeHref(link.href)
        if (!href) return h(Fragment, { key }, children)
        const external = /^https?:/i.test(href)
        return h(
          'a',
          {
            key,
            href,
            target: external ? '_blank' : undefined,
            rel: 'noopener noreferrer',
            title: link.title ?? undefined,
          },
          children,
        )
      }
      case 'image': {
        const image = token as Tokens.Image
        const src = allowed(image.href, IMAGE_SCHEMES, false)
        if (!src) return decode(image.text)
        return h('img', {
          key,
          src,
          alt: decode(image.text),
          title: image.title ?? undefined,
          loading: 'lazy',
          decoding: 'async',
          referrerPolicy: 'no-referrer',
        })
      }
      case 'html':
        return (token as Tokens.HTML).text
      case 'checkbox':
        return null
      default:
        return 'raw' in token && typeof token.raw === 'string' ? token.raw : null
    }
  }
}

/** Markdown as React elements, with every unsafe construct shown as text or dropped. */
export function renderMarkdown(source: string): RenderedMarkdown {
  const tokens = new Lexer({ gfm: true, breaks: true }).lex(source)
  const renderer = new Renderer()
  const content = renderer.blocks(tokens)
  return { content, headings: renderer.headings }
}
