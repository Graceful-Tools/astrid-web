import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { renderMarkdownWithLinks, REFERENCE_CLASS, EXTERNAL_LINK_CLASS } from '@/lib/markdown'

describe('renderMarkdownWithLinks — reference rendering', () => {
  // ─── @mention rendering ──────────────────────────────────
  describe('@mention references', () => {
    it('renders @[Name](userId) as a linked mention in the accent ink chip', () => {
      const html = renderMarkdownWithLinks('@[Alice](user-123)')
      expect(html).toContain('href="/u/user-123"')
      expect(html).toContain('@Alice')
      expect(html).toContain(`class="${REFERENCE_CLASS.mention}"`)
    })

    it('ADEV-837 (DS25): no reference or link draws a fixed Tailwind colour', () => {
      const html = renderMarkdownWithLinks(
        '@[Bob](user-456) #[Work](l1) ![Fix](t1) [site](https://example.com)',
      )
      expect(html).not.toMatch(/(text|bg)-(blue|green|amber)-\d/)
      expect(html).toContain(`class="${EXTERNAL_LINK_CLASS}"`)
    })

    it('ADEV-837 (DS25): the ink classes read tokens in styles/components.css', () => {
      const css = fs.readFileSync(path.join(process.cwd(), 'styles/components.css'), 'utf-8')
      expect(css).toMatch(/\.md-link \{\s*color: rgb\(var\(--astrid-accent-ink\)\)/)
      expect(css).toMatch(/\.md-ref-mention \{\s*color: rgb\(var\(--astrid-accent-ink\)\)/)
      expect(css).toMatch(/\.md-ref-list \{\s*color: rgb\(var\(--astrid-success-ink\)\)/)
      expect(css).toMatch(/\.md-ref-task \{\s*color: rgb\(var\(--astrid-warning-ink\)\)/)
    })
  })

  // ─── #list rendering ─────────────────────────────────────
  describe('#list references', () => {
    it('renders #[ListName](listId) as a linked list reference in the success ink chip', () => {
      const html = renderMarkdownWithLinks('#[Work](list-abc)')
      expect(html).toContain('href="/lists/list-abc"')
      expect(html).toContain('#Work')
      expect(html).toContain(`class="${REFERENCE_CLASS.list}"`)
    })
  })

  // ─── !task rendering ─────────────────────────────────────
  describe('!task references', () => {
    it('renders ![TaskTitle](taskId) as a linked task reference in the warning ink chip', () => {
      const html = renderMarkdownWithLinks('![Buy milk](task-789)')
      expect(html).toContain('href="/?task=task-789"')
      expect(html).toContain('!Buy milk')
      expect(html).toContain(`class="${REFERENCE_CLASS.task}"`)
    })
  })

  // ─── Mixed content ───────────────────────────────────────
  describe('mixed content', () => {
    it('renders text with all three reference types correctly', () => {
      const input = 'Hey @[Alice](u1), check #[Work](l1) for ![Fix bug](t1)'
      const html = renderMarkdownWithLinks(input)

      // Mention
      expect(html).toContain('href="/u/u1"')
      expect(html).toContain('@Alice')

      // List
      expect(html).toContain('href="/lists/l1"')
      expect(html).toContain('#Work')

      // Task
      expect(html).toContain('href="/?task=t1"')
      expect(html).toContain('!Fix bug')

      // Surrounding text preserved
      expect(html).toContain('Hey')
      expect(html).toContain('check')
      expect(html).toContain('for')
    })
  })

  // ─── References processed before safeLinkify ─────────────
  describe('references processed before safeLinkify', () => {
    it('reference [Name](id) is NOT treated as a markdown link', () => {
      const html = renderMarkdownWithLinks('@[Alice](user-123)')
      // Should be rendered as mention, not as a generic markdown link
      expect(html).toContain('href="/u/user-123"')
      expect(html).toContain('@Alice')
      // Should NOT have target="_blank" (that is for external links)
      // The mention link should use the mention-specific classes
      expect(html).toContain(`class="${REFERENCE_CLASS.mention}"`)
    })

    it('#[Name](id) is NOT treated as a markdown link', () => {
      const html = renderMarkdownWithLinks('#[Groceries](list-1)')
      expect(html).toContain('href="/lists/list-1"')
      expect(html).toContain('#Groceries')
      expect(html).toContain(`class="${REFERENCE_CLASS.list}"`)
    })
  })

  // ─── Plain markdown still works ──────────────────────────
  describe('plain markdown alongside references', () => {
    it('renders **bold** text', () => {
      const html = renderMarkdownWithLinks('**bold text** and @[Alice](u1)')
      expect(html).toContain('<strong>bold text</strong>')
      expect(html).toContain('@Alice')
    })

    it('renders *italic* text', () => {
      const html = renderMarkdownWithLinks('*italic* and #[Work](l1)')
      expect(html).toContain('<em>italic</em>')
      expect(html).toContain('#Work')
    })

    it('renders `code` text', () => {
      const html = renderMarkdownWithLinks('`code` and ![Task](t1)')
      expect(html).toContain('<code>code</code>')
      expect(html).toContain('!Task')
    })
  })

  // ─── HTML escaping ───────────────────────────────────────
  describe('HTML escaping', () => {
    it('escapes <script> in reference name', () => {
      const html = renderMarkdownWithLinks('@[<script>alert(1)</script>](user-evil)')
      expect(html).not.toContain('<script>')
      expect(html).toContain('&lt;script&gt;')
    })

    it('escapes HTML entities in list name', () => {
      const html = renderMarkdownWithLinks('#[List & <b>Friends</b>](list-esc)')
      expect(html).toContain('&amp;')
      expect(html).toContain('&lt;b&gt;')
      expect(html).not.toContain('<b>Friends</b>')
    })
  })

  // ─── Regular markdown links still work ───────────────────
  describe('regular markdown links', () => {
    it('[Google](https://google.com) is still linkified', () => {
      const html = renderMarkdownWithLinks('Visit [Google](https://google.com)')
      expect(html).toContain('href="https://google.com"')
      expect(html).toContain('>Google</a>')
      expect(html).toContain('target="_blank"')
    })

    it('regular links coexist with references', () => {
      const input = '@[Alice](u1) shared [Link](https://example.com) on #[Work](l1)'
      const html = renderMarkdownWithLinks(input)
      expect(html).toContain('href="/u/u1"')
      expect(html).toContain('href="https://example.com"')
      expect(html).toContain('href="/lists/l1"')
    })
  })

  // ─── Edge cases ──────────────────────────────────────────
  describe('edge cases', () => {
    it('returns empty string for empty input', () => {
      expect(renderMarkdownWithLinks('')).toBe('')
    })

    it('encodes special characters in IDs', () => {
      const html = renderMarkdownWithLinks('@[User](id with spaces)')
      expect(html).toContain('href="/u/id%20with%20spaces"')
    })

    it('handles newlines as <br>', () => {
      const html = renderMarkdownWithLinks('line1\nline2')
      expect(html).toContain('<br>')
    })
  })
})
