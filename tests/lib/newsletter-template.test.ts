import { describe, it, expect } from 'vitest'
import {
  escapeHtml,
  sanitizeColor,
  sanitizeFontFamily,
  buildMultiBlockNewsletterHtml,
} from '@/lib/newsletter-template'
import type { SiteConfig } from '@/lib/site-config'
import type { NewsletterBlock, PostRef } from '@/lib/newsletter-blocks'

const SITE: SiteConfig = {
  id: 'kokomo',
  name: 'Kokomo',
  site_url: 'https://example.com',
  logo_url: null,
  primary_color: '#017734',
  accent_color: '#05DE66',
  gradient_end: '#01ABE7',
  font_family: 'Poppins',
  from_email: 'a@b.c',
  from_name: 'A',
  footer_text: null,
  social_links: {},
  allowed_origin: 'https://example.com',
  turnstile_site_key: null,
  locale: 'de-CH',
}

const POST: PostRef = {
  slug: 'hello',
  title: 'Hello',
  summary: 'Sum',
  image: null,
  date: '2026-04-01',
}

describe('escapeHtml', () => {
  it('escapes &, <, >, "', () => {
    expect(escapeHtml('a & <b> "c"')).toBe('a &amp; &lt;b&gt; &quot;c&quot;')
  })
})

describe('sanitizeColor', () => {
  it('passes valid hex colors through', () => {
    expect(sanitizeColor('#017734')).toBe('#017734')
    expect(sanitizeColor('#fff')).toBe('#fff')
  })

  it('passes simple named colors', () => {
    expect(sanitizeColor('red')).toBe('red')
  })

  it('falls back to black on injection attempts', () => {
    expect(sanitizeColor('red; background:url(evil)')).toBe('#000000')
    expect(sanitizeColor('javascript:1')).toBe('#000000')
  })
})

describe('sanitizeFontFamily', () => {
  it('strips quotes, semicolons, brackets', () => {
    expect(sanitizeFontFamily('Poppins')).toBe('Poppins')
    expect(sanitizeFontFamily('Poppins"; background:red;')).toBe('Poppins background:red')
    expect(sanitizeFontFamily("''")).toBe('system-ui')
  })

  it('falls back to system-ui on empty input', () => {
    expect(sanitizeFontFamily('')).toBe('system-ui')
  })
})

describe('buildMultiBlockNewsletterHtml', () => {
  const blocks: NewsletterBlock[] = [{ id: 'h', type: 'hero', slug: 'hello' }]
  const postsMap: Record<string, PostRef> = { hello: POST }

  it('renders hero block with site branding', () => {
    const html = buildMultiBlockNewsletterHtml(SITE, blocks, postsMap, 'https://x/u?t=1')
    expect(html).toContain('Hello')
    expect(html).toContain('https://example.com/tiny-house/hello/')
    expect(html).toContain('Newsletter abbestellen')
    expect(html).toContain('https://x/u?t=1')
  })

  it('omits preheader markup when not provided', () => {
    const html = buildMultiBlockNewsletterHtml(SITE, blocks, postsMap, '#')
    expect(html).not.toMatch(/display:none[^>]*>[^<]+<\/div>/)
  })

  it('renders hidden preheader markup when provided', () => {
    const html = buildMultiBlockNewsletterHtml(SITE, blocks, postsMap, '#', 'Vorschau-Text')
    expect(html).toMatch(/display:none[^>]*>Vorschau-Text<\/div>/)
  })

  it('escapes preheader content', () => {
    const html = buildMultiBlockNewsletterHtml(SITE, blocks, postsMap, '#', '<script>x</script>')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;')
  })

  it('treats whitespace-only preheader as empty', () => {
    const html = buildMultiBlockNewsletterHtml(SITE, blocks, postsMap, '#', '   ')
    expect(html).not.toContain('display:none')
  })

  it('applies hero block titleOverride and summaryOverride', () => {
    const heroWithOverride: NewsletterBlock[] = [
      {
        id: 'h',
        type: 'hero',
        slug: 'hello',
        titleOverride: 'Custom Headline',
        summaryOverride: 'Custom teaser text',
      },
    ]
    const html = buildMultiBlockNewsletterHtml(SITE, heroWithOverride, postsMap, '#')
    expect(html).toContain('Custom Headline')
    expect(html).toContain('Custom teaser text')
    expect(html).not.toContain('>Hello<')
    expect(html).not.toContain('Sum')
  })

  it('falls back to original when override is empty/whitespace', () => {
    const heroWithBlankOverride: NewsletterBlock[] = [
      { id: 'h', type: 'hero', slug: 'hello', titleOverride: '   ', summaryOverride: '' },
    ]
    const html = buildMultiBlockNewsletterHtml(SITE, heroWithBlankOverride, postsMap, '#')
    expect(html).toContain('Hello')
    expect(html).toContain('Sum')
  })

  it('applies link-list per-slug overrides', () => {
    const POST2: PostRef = { slug: 'world', title: 'World', summary: 'Sum2', image: null, date: '2026-04-02' }
    const linkList: NewsletterBlock[] = [
      {
        id: 'll',
        type: 'link-list',
        slugs: ['hello', 'world'],
        overrides: { hello: { title: 'HELLO-OVR' }, world: { summary: 'WORLD-OVR' } },
      },
    ]
    const html = buildMultiBlockNewsletterHtml(SITE, linkList, { hello: POST, world: POST2 }, '#')
    expect(html).toContain('HELLO-OVR')
    expect(html).toContain('WORLD-OVR')
    expect(html).toContain('Sum')
    expect(html).toContain('World')
  })
})

describe('Gruss am Ende', () => {
  const SIGNED: SiteConfig = {
    ...SITE,
    signoff_greeting: 'Herzliche Grüsse',
    signoff_names: 'Sibylle & Michi',
    signoff_image_url: 'https://newsletter.example.com/signoff/kokomo.jpg',
  }
  const blocks: NewsletterBlock[] = [{ id: '1', type: 'text', content: '<p>Hallo</p>' }]

  it('zeigt Gruss, rundes Foto und Namen in dieser Reihenfolge', () => {
    const html = buildMultiBlockNewsletterHtml(SIGNED, blocks, {}, '#')
    const gruss = html.indexOf('Herzliche Grüsse')
    const foto = html.indexOf('signoff/kokomo.jpg')
    const namen = html.indexOf('Sibylle &amp; Michi</p>')
    expect(gruss).toBeGreaterThan(-1)
    expect(foto).toBeGreaterThan(gruss)
    expect(namen).toBeGreaterThan(foto)
    expect(html).toContain('border-radius: 50%')
  })

  it('lässt den Gruss ohne Namen weg', () => {
    const html = buildMultiBlockNewsletterHtml({ ...SIGNED, signoff_names: null }, blocks, {}, '#')
    expect(html).not.toContain('Herzliche Grüsse')
  })

  it('nimmt kein Foto ohne https', () => {
    const html = buildMultiBlockNewsletterHtml({ ...SIGNED, signoff_image_url: 'javascript:alert(1)' }, blocks, {}, '#')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('Sibylle &amp; Michi')
  })
})

describe('Persönlicher Kopf', () => {
  const PERSONAL: SiteConfig = {
    ...SITE,
    header_text: 'Sibylle und Michi aus dem Tiny House KOKOMO',
    signoff_image_url: 'https://newsletter.example.com/signoff/kokomo.jpg',
  }
  const blocks: NewsletterBlock[] = [
    { id: '1', type: 'text', content: '<p>Einstieg</p>' },
    { id: '2', type: 'hero', slug: 'hello' },
    { id: '3', type: 'link-list', slugs: ['other'] },
  ]
  const posts = { hello: POST, other: { ...POST, slug: 'other', title: 'Other' } }
  const separators = (html: string) => html.split('border-top: 1px solid #e5e7eb; margin: 0 0 32px 0;').length - 1

  it('ersetzt den Farbbalken durch die Absenderzeile, ohne Foto oben', () => {
    const html = buildMultiBlockNewsletterHtml({ ...PERSONAL, signoff_names: 'Sibylle & Michi' }, blocks, posts, '#')
    expect(html).toContain('Sibylle und Michi aus dem Tiny House KOKOMO')
    expect(html).not.toContain('linear-gradient')
    // Das Foto steht nur beim Gruss am Ende.
    expect(html.indexOf('signoff/kokomo.jpg')).toBeGreaterThan(html.indexOf('Einstieg'))
  })

  it('setzt die Bildmarke vor die Absenderzeile', () => {
    const html = buildMultiBlockNewsletterHtml({ ...PERSONAL, logo_url: 'https://example.com/brand/logo.png' }, blocks, posts, '#')
    const logo = html.indexOf('brand/logo.png')
    expect(logo).toBeGreaterThan(-1)
    expect(logo).toBeLessThan(html.indexOf('Sibylle und Michi aus dem Tiny House KOKOMO'))
  })

  it('behält den Farbbalken ohne Kopfzeile', () => {
    expect(buildMultiBlockNewsletterHtml(SITE, blocks, posts, '#')).toContain('linear-gradient')
  })

  it('setzt Text in 16 px und zieht Linien nur zwischen Posts', () => {
    const html = buildMultiBlockNewsletterHtml(PERSONAL, blocks, posts, '#')
    expect(html).toContain('font-size: 16px')
    expect(separators(html)).toBe(1)
  })
})
