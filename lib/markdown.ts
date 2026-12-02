import DOMPurify from 'dompurify'
import { Marked, marked, type Token } from 'marked'
import { columnLetter, isTradeoffGrid, parseRating, RATING_STYLE, type Rating, type RatingLabels } from '@/lib/comment-formats'
import { replaceIdentifierLinks, type IdentifierLinkContext } from '@/lib/task-identifier-links'

// Allowed URL protocols for links
const SAFE_URL_PROTOCOLS = ['http:', 'https:', 'mailto:']

/**
 * Validate that a URL uses a safe protocol
 * Prevents javascript: and data: URL injection
 */
function isSafeUrl(url: string): boolean {
  try {
    // Add protocol if missing for URL parsing
    const urlWithProtocol = url.startsWith('http') ? url : `https://${url}`
    const parsed = new URL(urlWithProtocol)
    return SAFE_URL_PROTOCOLS.includes(parsed.protocol)
  } catch {
    // If URL parsing fails, it's not a valid URL
    return false
  }
}

/**
 * Escape HTML special characters to prevent injection
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

/** Anchor styling for links that leave the app. */
const EXTERNAL_LINK_CLASS = 'text-blue-600 dark:text-blue-400 hover:underline'

/**
 * Private-use codepoints standing in for an Astrid reference while `marked`
 * runs. They have to survive the parser untouched: `marked` escapes
 * `& < > " '` and leaves everything else alone, and no one types U+E000.
 *
 * A word-like token (`ASTRIDREF0`) would be corrupted by any construct that
 * transforms its text, and could collide with real content.
 */
const REF_OPEN = '\uE000'
const REF_CLOSE = '\uE001'

/**
 * Astrid's three reference forms, in the order they must be extracted.
 *
 * These are NOT standard markdown and must never reach `marked`:
 * `![Title](taskId)` is markdown IMAGE syntax, so the parser turns a task
 * reference into `<img src="taskId">`. `@[…]` and `#[…]` degrade more quietly,
 * into a stray `@`/`#` followed by a link to a raw id.
 */
const REFERENCE_RULES: Array<{
  pattern: RegExp
  render: (label: string, id: string) => string
}> = [
  {
    // @[Name](userId) — links to the user profile
    pattern: /@\[([^\]]+)\]\(([^)]+)\)/g,
    render: (name, userId) =>
      `<a href="/u/${encodeURIComponent(userId)}" class="bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 px-1 rounded font-medium no-underline hover:underline">@${escapeHtml(name)}</a>`,
  },
  {
    // #[ListName](listId) — links to the list view
    pattern: /#\[([^\]]+)\]\(([^)]+)\)/g,
    render: (name, listId) =>
      `<a href="/lists/${encodeURIComponent(listId)}" class="bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 px-1 rounded font-medium no-underline hover:underline">#${escapeHtml(name)}</a>`,
  },
  {
    // ![TaskTitle](taskId) — links to the task detail
    pattern: /!\[([^\]]+)\]\(([^)]+)\)/g,
    render: (title, taskId) =>
      `<a href="/?task=${encodeURIComponent(taskId)}" class="bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 px-1 rounded font-medium no-underline hover:underline">!${escapeHtml(title)}</a>`,
  },
]

/**
 * Swap Astrid references out for sentinels, keeping aside both the pill each one draws as and the
 * text it was typed as (`typed`), which is what it reads as inside code.
 */
function extractReferences(text: string): { text: string; rendered: string[]; typed: string[] } {
  const rendered: string[] = []
  const typed: string[] = []

  const withSentinels = REFERENCE_RULES.reduce(
    (acc, rule) =>
      acc.replace(rule.pattern, (match: string, label: string, id: string) => {
        rendered.push(rule.render(label, id))
        typed.push(match)
        return `${REF_OPEN}${rendered.length - 1}${REF_CLOSE}`
      }),
    text
  )

  return { text: withSentinels, rendered, typed }
}

/**
 * Put the references back once markdown rendering is done: as pills, except inside code, where
 * code is literal and a reference reads as it was typed. That is how the Apple apps draw it
 * through astrid-core (CONTRACTS.md D38, followed since AWTD-1064).
 */
function restoreReferences(html: string, rendered: string[], typed: string[]): string {
  if (rendered.length === 0) return html
  const sentinel = new RegExp(`${REF_OPEN}(\\d+)${REF_CLOSE}`, 'g')
  const literalInCode = html.replace(
    /(<code\b[^>]*>)([\s\S]*?)(<\/code>)/g,
    (_whole, open: string, body: string, close: string) =>
      open +
      body.replace(sentinel, (match, index: string) => {
        const original = typed[Number(index)]
        return original === undefined ? match : escapeHtml(original)
      }) +
      close
  )
  return literalInCode.replace(sentinel, (match, index: string) => rendered[Number(index)] ?? match)
}

/**
 * Give anchors that leave the app a new tab and the link styling.
 *
 * Runs on `marked`'s output only — reference pills are injected afterwards, so
 * they keep their own classes and stay in-tab, which is what they should do:
 * they point at other pages of this app.
 */
function decorateExternalLinks(html: string): string {
  return html.replace(/<a href="([^"]*)"([^>]*)>/g, (match, href: string, rest: string) => {
    // GFM autolinks a bare `www.` host with an http:// scheme. The old
    // hand-rolled linkifier upgraded these to https; keep that.
    const target = /^http:\/\/www\./i.test(href)
      ? href.replace(/^http:\/\//i, 'https://')
      : href

    // Leave relative/in-app hrefs alone — only outbound links get a new tab.
    if (!/^(https?:|mailto:)/i.test(target)) return match
    if (!isSafeUrl(target)) return '<a>'

    return `<a href="${target}"${rest} target="_blank" rel="noopener noreferrer" class="${EXTERNAL_LINK_CLASS}">`
  })
}

// Configure marked for secure rendering
marked.setOptions({
  gfm: true,       // GitHub Flavored Markdown (tables, strikethrough, etc.)
  breaks: true,    // Convert \n to <br>
})

/**
 * Securely render markdown text to HTML using the `marked` library
 * Supports all standard markdown: headings, lists, tables, code blocks, links, etc.
 * Uses DOMPurify to prevent XSS attacks
 */
export function renderMarkdown(text: string): string {
  if (!text) return ""

  const html = marked.parse(text, { async: false }) as string

  // Sanitize the HTML to prevent XSS
  // DOMPurify's defaults already block scripts, event handlers, and iframes
  // while allowing standard HTML elements (headings, lists, tables, links, etc.)
  if (typeof window !== 'undefined') {
    return DOMPurify.sanitize(html)
  }

  return serverFallback(text)
}

/**
 * What the markdown renderers return where there is no DOM to sanitise in: the text, escaped, with
 * its line breaks. No markup from the text survives.
 *
 * Nothing renders markdown on the server today. Every caller is a client component, and their
 * content arrives after hydration. A server render of one would be the server-side rendering pass
 * with no data. This used to be a regex "sanitiser" (strip `<script>…</script>`, `on…=`,
 * `<iframe`) that let through `<img src=x onerror=…>` split across lines, `javascript:` hrefs,
 * `<svg>`, `<object>` and so on. If a server path ever needs rich text, ask astrid-core's
 * `renderMarkdown` rule (as lib/core-rules/ does for permissions and search). Do not grow this.
 */
function serverFallback(text: string): string {
  return escapeHtml(text).replace(/\n/g, '<br>')
}

/**
 * Tags the reference-aware renderer emits. This is the full GFM set agreed for
 * task descriptions, comments and chat (task 0a54e46f) — the same constructs
 * `renderMarkdown` already gave the editor preview.
 *
 * Keep this in step with what `marked` produces. A construct missing here
 * parses correctly and is then STRIPPED, so the symptom is "the fix did
 * nothing" rather than an error.
 */
const RICH_TEXT_TAGS = [
  'p', 'br', 'span',
  'strong', 'em', 'del', 'code', 'pre',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li',
  'blockquote', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div',
  'a',
  'input', // GFM task list checkboxes
]

/**
 * `type`/`checked`/`disabled` are for checkboxes; `align` for table cells; `role`/`tabindex` for a
 * trade-off grid's full-screen control (AWTD-1534); `start` for an ordered
 * list that does not begin at 1 (`3. three` is numbered 3, as on iOS — CONTRACTS.md D38). DOMPurify
 * checks a value only for URI attributes, so `start` takes whatever `marked` wrote, which is the
 * list's number.
 */
const RICH_TEXT_ATTRS = ['href', 'target', 'rel', 'class', 'type', 'checked', 'disabled', 'align', 'start', 'role', 'tabindex']

const RICH_TEXT_TAG_SET = new Set(RICH_TEXT_TAGS)

/**
 * HTML typed into a description reads as its text, as iOS draws it through astrid-core
 * (CONTRACTS.md D38, followed since AWTD-1064). `marked` passes typed HTML through, and DOMPurify
 * would KEEP the tags this renderer's own output needs (`<strong>`, `<a>`, `<input>`, …). So in
 * typed HTML those tags are renamed to one no allowlist names. DOMPurify then removes the tag and
 * keeps its text, which is what it already does for every other tag (`<b>`, `<div>`). Typed
 * `<script>`, `<style>`, `<img>` and the rest are left exactly as they were, for DOMPurify to drop
 * with their content as before. The change only ever narrows what passes.
 */
function typedHtmlAsText(html: string): string {
  return html.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/g, (whole, slash: string, name: string) =>
    RICH_TEXT_TAG_SET.has(name.toLowerCase()) ? `<${slash}astrid-typed-${name}` : whole
  )
}

/**
 * The reader's rating names for the parse in progress. `richText` is one shared instance and its
 * renderer takes no per-call options, so `renderMarkdownWithLinks` sets this around its synchronous
 * parse (AWTD-1529).
 */
let activeRatingLabels: RatingLabels | undefined

function ratingLabel(style: (typeof RATING_STYLE)[Rating]): string {
  return escapeHtml(activeRatingLabels?.[style.labelKey] || style.label)
}

/**
 * A rated cell's inline tokens with the leading rating removed. Works on the parsed tokens rather
 * than re-lexing the text, so reference links defined elsewhere in the comment still resolve.
 */
function withoutLeadingRating(tokens: Token[], rating: string): Token[] {
  const [first, ...rest] = tokens
  if (!first || first.type !== 'text' || !first.raw.trimStart().startsWith(rating)) return tokens
  const strip = (t: string) => t.trimStart().slice(rating.length).trimStart()
  const text = strip(first.text)
  return text ? [{ ...first, raw: strip(first.raw), text } as Token, ...rest] : rest
}

const BARE_MARKER = /^\s*(?:[A-Za-z]|\d{1,2})[.):]?\s*$/
const PUNCTUATED_MARKER = /^\s*(?:[A-Za-z]|\d{1,2})[.):](?:\s+|$)/

/**
 * A grid row's option cell without its writer's marker, on the parsed tokens like
 * `withoutLeadingRating`; the grid numbers rows itself (AWTD-1533). As AstridCore's
 * `droppingMarker`: a marker followed by more words needs its punctuation ("A. Lisbon",
 * "**2)** Cabin"), and a bare one ("B") goes only when it is the whole cell, so "I **am** here"
 * keeps its "I". Text after the marker keeps its own spacing.
 */
function withoutRowMarker(tokens: Token[]): Token[] {
  const [first, ...rest] = tokens
  if (!first || (first.type !== 'text' && first.type !== 'strong')) return tokens
  const whole = tokens.length === 1
  if (whole && BARE_MARKER.test(first.text)) return []
  if (first.type === 'strong') {
    if (!PUNCTUATED_MARKER.test(first.text) || first.text.trim().length > 3) return tokens
    const [next, ...after] = rest
    if (next?.type !== 'text') return rest
    const text = next.text.trimStart()
    return text ? [{ ...next, raw: next.raw.trimStart(), text } as Token, ...after] : after
  }
  const m = PUNCTUATED_MARKER.exec(first.text)
  if (!m) return tokens
  const text = first.text.slice(m[0].length)
  const raw = first.raw.replace(PUNCTUATED_MARKER, '')
  return text ? [{ ...first, raw, text } as Token, ...rest] : rest
}

/**
 * The renderer for descriptions, comments and chat: GFM, a newline is a line break, and typed HTML
 * is text. Its own instance, so `renderMarkdown` (the editor preview) is unchanged.
 */
/** The most criteria an even grid lays out; app/globals.css defines `tradeoff-cols-1`…`-10`. */
const MAX_EVEN_GRID_CRITERIA = 10

const richText = new Marked({
  gfm: true,
  breaks: true,
  // marked 18.3 puts one more newline at the end of a fenced block's text than 18.2 did, so a
  // trailing blank line drew one line too many. astrid-core's `markdown` rule and the Apple apps
  // match 18.2 (contract fixtures `fenced-code-trailing-blank`, `fenced-code-two-trailing-blanks`,
  // ADEV-521): take that one newline back.
  walkTokens(token) {
    if (token.type === 'code') token.text = token.text.replace(/\n$/, '')
  },
  renderer: {
    html: ({ text }) => typedHtmlAsText(text),
    // A trade-off grid (AWTD-1524) draws each rated cell on its colour; any other table is stock.
    table(token) {
      const plainRows = token.rows.map(row => row.map(cell => cell.text))
      if (!isTradeoffGrid(plainRows)) return false
      const used = new Map<string, (typeof RATING_STYLE)[Rating]>()
      const align = (a: string | null) => (a ? ` align="${a}"` : '')
      // Up to ten criteria lay out as an even CSS grid (AWTD-1536). Its rows use `display:
      // contents`, which drops table semantics in some browsers, so the roles are explicit.
      const criteria = token.header.length - 1
      const even = criteria >= 1 && criteria <= MAX_EVEN_GRID_CRITERIA
      const role = (r: string) => (even ? ` role="${r}"` : '')
      // Criteria columns are lettered A, B, C and rows numbered 1, 2, 3, as on iOS (AWTD-1533).
      const head = token.header
        .map((cell, i) => {
          const letter = i === 0 ? '' : `<span class="tradeoff-col">${columnLetter(i - 1)}</span> `
          return `<th${role('columnheader')}${align(token.align[i])}>${letter}${this.parser.parseInline(cell.tokens)}</th>`
        })
        .join('')
      const body = token.rows
        .map((row, r) => {
          const cells = row.map((cell, i) => {
            if (i === 0) {
              return `<td${role('rowheader')}${align(token.align[i])}>${r + 1}. ${this.parser.parseInline(withoutRowMarker(cell.tokens))}</td>`
            }
            const parsed = parseRating(cell.text)
            if (!parsed) return `<td${role('cell')}${align(token.align[i])}>${this.parser.parseInline(cell.tokens)}</td>`
            const style = RATING_STYLE[parsed.rating]
            used.set(style.className, style)
            // The rating stays readable without colour (AWTD-1529).
            const spoken = `<span class="sr-only">${ratingLabel(style)}. </span>`
            // A rating-only cell shows its token, so it still reads where colours are overridden.
            const reason = parsed.rest
              ? this.parser.parseInline(withoutLeadingRating(cell.tokens, parsed.rating))
              : escapeHtml(parsed.rating)
            return `<td${role('cell')}${align(token.align[i])} class="${style.className}">${spoken}${reason}</td>`
          })
          return `<tr${role('row')}>${cells.join('')}</tr>`
        })
        .join('')
      const key = [...used.values()]
        .sort((a, b) => a.rank - b.rank)
        .map(s => `<span class="tradeoff-key-item"><span class="tradeoff-swatch ${s.className}"></span>${ratingLabel(s)}</span>`)
        .join('')
      // The control opens the grid full screen (AWTD-1534). It is a span, not a button: typed
      // HTML can never produce an allowlisted tag (typedHtmlAsText), so only this renderer emits it.
      const fullScreen = escapeHtml(activeRatingLabels?.fullScreen || 'Full screen')
      const gridClass = even ? `tradeoff-grid tradeoff-even tradeoff-cols-${criteria}` : 'tradeoff-grid'
      const expand = `<span class="tradeoff-expand" role="button" tabindex="0" data-tradeoff-expand>⤢ ${fullScreen}</span>`
      return `<div class="tradeoff">${expand}<div class="tradeoff-scroll"><table${role('table')} class="${gridClass}"><thead${role('rowgroup')}><tr${role('row')}>${head}</tr></thead><tbody${role('rowgroup')}>${body}</tbody></table></div><p class="tradeoff-key">${key}</p></div>`
    },
  },
})

/** Marker standing in for a fenced code block's `<code>` while inline ones are styled. */
const PRE_CODE_SENTINEL = '\uE002'

/**
 * Apply the caller's inline-code class without touching fenced code blocks.
 *
 * `codeClass` is a chip style (`px-1 rounded`) meant for inline `` `code` ``.
 * Putting it on the `<code>` inside a `<pre>` would draw a chip around a whole
 * block, so fenced blocks are masked out first.
 */
function styleInlineCode(html: string, codeClass: string): string {
  if (!codeClass) return html
  return html
    .replace(/<pre><code/g, `<pre>${PRE_CODE_SENTINEL}`)
    .replace(/<code>/g, `<code class="${codeClass}">`)
    .replace(new RegExp(PRE_CODE_SENTINEL, 'g'), '<code')
}

/**
 * Render markdown for task descriptions, comments and chat messages.
 *
 * Full GFM via `marked`, plus Astrid's three reference forms. The references
 * are extracted to sentinels BEFORE parsing and re-injected after: they are not
 * markdown, and `![Title](taskId)` in particular is image syntax that `marked`
 * would render as `<img src="taskId">`.
 */
export function renderMarkdownWithLinks(
  text: string,
  options?: { codeClass?: string; identifiers?: IdentifierLinkContext; ratingLabels?: RatingLabels }
): string {
  if (!text) return ""

  const extracted = extractReferences(text)
  const { rendered, typed } = extracted
  // Task ids (AWTD-12, #12) link to /t/<id> — AFTER references are masked, so
  // an id inside a `![Title](uuid)` title stays text (AWTD-1017). Without a
  // context nothing links: the reader's visible keys are what gate it.
  const withSentinels = options?.identifiers
    ? replaceIdentifierLinks(extracted.text, options.identifiers, link => {
        rendered.push(
          `<a href="${link.href}" class="font-mono text-amber-700 dark:text-amber-300 no-underline hover:underline">${escapeHtml(link.match)}</a>`
        )
        typed.push(link.match)
        return `${REF_OPEN}${rendered.length - 1}${REF_CLOSE}`
      })
    : extracted.text

  activeRatingLabels = options?.ratingLabels
  let html: string
  try {
    html = richText.parse(withSentinels, { async: false }) as string
  } finally {
    activeRatingLabels = undefined
  }
  html = decorateExternalLinks(html)
  html = styleInlineCode(html, options?.codeClass || '')
  html = restoreReferences(html, rendered, typed)

  // Sanitize the HTML to prevent XSS.
  //
  // ALLOW_UNKNOWN_PROTOCOLS is deliberately NOT set. It was safe while every
  // href here was generated in-house, but `marked` now builds anchors out of
  // user text, and the flag would let `javascript:` through. Relative hrefs
  // like /u/<id> are permitted by DOMPurify's defaults regardless.
  if (typeof window !== 'undefined') {
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS: RICH_TEXT_TAGS,
      ALLOWED_ATTR: RICH_TEXT_ATTRS,
    })
  }

  return serverFallback(text)
}

/**
 * Sanitize plain text for safe HTML display (newlines to <br> only)
 */
export function sanitizeTextToHtml(text: string): string {
  if (!text) return ""

  // Escape HTML first, then convert newlines
  let html = escapeHtml(text).replace(/\n/g, "<br>")

  if (typeof window !== 'undefined') {
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ['br'],
      ALLOWED_ATTR: []
    })
  }

  return html
}