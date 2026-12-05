/**
 * Agent-Schnittstelle gegen eine echte SQLite-DB. Geprüft werden vor allem die
 * Grenzen: kein Zugriff ohne Token, kein Überschreiben fremder Änderungen,
 * Testmails nur an TEST_EMAIL.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { sql } from 'drizzle-orm'

process.env.TURSO_DB_URL = ':memory:'
process.env.TURSO_DB_TOKEN = ''
process.env.SITE_URL = 'https://newsletter.example.com/'

const sendMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/resend-client', () => ({ getResendClient: () => ({ emails: { send: sendMock } }) }))

const { getDb } = await import('@/lib/db')
const { migrate } = await import('drizzle-orm/libsql/migrator')
const { validateAgentDraft } = await import('@/lib/agent-api')
const { createDraft, finalizeDraft, getDraft, updateDraft } = await import('@/lib/newsletter-drafts')
const contextRoute = await import('@/app/api/v1/agent/context/route')
const draftsRoute = await import('@/app/api/v1/agent/drafts/route')
const draftRoute = await import('@/app/api/v1/agent/drafts/[id]/route')
const testSendRoute = await import('@/app/api/v1/agent/drafts/[id]/test-send/route')
const refreshRoute = await import('@/app/api/v1/agent/content-refresh/route')

const db = getDb()
const TOKEN = 'a'.repeat(40)
const VALID = {
  title: 'Newsletter Dezember',
  subject: 'Der fünfte Winter',
  preheader: 'Wie wir heizen',
  blocks: [
    { type: 'text', content: '<p>Hallo zusammen</p>' },
    { type: 'hero', slug: 'post-neu' },
  ],
}

function req(method: string, body?: unknown, token: string | null = TOKEN) {
  return new Request('http://localhost/api/v1/agent', {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

async function createViaApi() {
  const res = await draftsRoute.POST(req('POST', VALID))
  expect(res.status).toBe(201)
  return (await res.json()).draft as { id: string; updatedAt: string; editUrl: string }
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: 'drizzle' })
})

beforeEach(async () => {
  process.env.AGENT_API_TOKEN = TOKEN
  process.env.TEST_EMAIL = 'test@example.com'
  sendMock.mockReset()
  sendMock.mockResolvedValue({ data: { id: 'mail-1' }, error: null })
  for (const t of ['newsletter_drafts', 'newsletter_sends', 'content_items', 'rate_limits', 'sites']) {
    await db.run(sql.raw(`DELETE FROM ${t}`))
  }
  await db.run(sql`
    INSERT INTO sites (id, name, site_url, from_email, from_name, allowed_origin)
    VALUES ('kokomo', 'KOKOMO', 'https://www.example.com', 'hallo@example.com', 'KOKOMO', 'https://www.example.com')
  `)
  await db.run(sql`
    INSERT INTO content_items (site_id, slug, title, date, published) VALUES
      ('kokomo', 'post-neu', 'Neu', '2026-11-28', 1),
      ('kokomo', 'post-alt', 'Alt', '2026-10-01', 1),
      ('kokomo', 'post-geplant', 'Geplant', '2026-12-05', 0)
  `)
})

describe('Zugriff', () => {
  const calls: [string, (token: string | null) => Promise<Response>][] = [
    ['context', (t) => contextRoute.GET(req('GET', undefined, t))],
    ['create', (t) => draftsRoute.POST(req('POST', VALID, t))],
    ['get', (t) => draftRoute.GET(req('GET', undefined, t), ctx('x'))],
    ['update', (t) => draftRoute.PUT(req('PUT', VALID, t), ctx('x'))],
    ['test-send', (t) => testSendRoute.POST(req('POST', {}, t), ctx('x'))],
    ['content-refresh', (t) => refreshRoute.POST(req('POST', undefined, t))],
  ]

  it.each(calls)('%s verlangt den richtigen Token', async (_name, call) => {
    expect((await call(null)).status).toBe(401)
    expect((await call('falsch')).status).toBe(401)
  })

  it.each(calls)('%s ist ohne ausreichend langen Token abgeschaltet', async (_name, call) => {
    delete process.env.AGENT_API_TOKEN
    expect((await call('')).status).toBe(503)
    process.env.AGENT_API_TOKEN = 'kurz'
    expect((await call('kurz')).status).toBe(503)
  })
})

describe('validateAgentDraft', () => {
  it('vergibt eigene IDs, bereinigt HTML und übernimmt nur bekannte Felder', () => {
    const result = validateAgentDraft({
      ...VALID,
      status: 'ready_to_send',
      blocks: [
        { id: 'fremd', type: 'text', content: '<p>Hi<script>alert(1)</script></p>' },
        { type: 'hero', slug: 'post-neu', titleOverride: 'X' },
      ],
    })
    if (!result.ok) throw new Error(result.error)
    expect(result.value).not.toHaveProperty('status')
    expect(result.value.blocks[0]).toMatchObject({ type: 'text', content: '<p>Hi</p>' })
    expect(result.value.blocks[0].id).not.toBe('fremd')
    expect(result.value.blocks[1]).not.toHaveProperty('titleOverride')
  })

  it.each([
    ['kein Objekt', null],
    ['leerer Betreff', { ...VALID, subject: ' ' }],
    ['Zeilenumbruch im Betreff', { ...VALID, subject: 'a\nb' }],
    ['ohne Preheader', { ...VALID, preheader: undefined }],
    ['ohne Blöcke', { ...VALID, blocks: [] }],
    ['unbekannter Typ', { ...VALID, blocks: [{ type: 'last_newsletter' }] }],
    ['leerer Block', { ...VALID, blocks: [null] }],
    ['ungültiger Slug', { ...VALID, blocks: [{ type: 'hero', slug: '../x' }] }],
    ['doppelter Post', { ...VALID, blocks: [{ type: 'hero', slug: 'a' }, { type: 'link-list', slugs: ['a'] }] }],
  ])('lehnt ab: %s', (_name, body) => {
    expect(validateAgentDraft(body).ok).toBe(false)
  })
})

describe('context', () => {
  it('zeigt veröffentlichte Posts und wann sie zuletzt verschickt wurden', async () => {
    const blocks = JSON.stringify([
      { id: '0', type: 'text', content: '<p>Hallo</p>' },
      { id: '1', type: 'link-list', slugs: ['post-alt.md'] },
    ])
    await db.run(sql`
      INSERT INTO newsletter_sends (site_id, post_slug, post_title, subject, blocks_json, sent_at, status) VALUES
        ('kokomo', '', 'T', 'Oktober', ${blocks}, '2026-10-10 08:00:00', 'sent'),
        ('kokomo', 'post-neu', 'T', 'Abgebrochen', NULL, '2026-11-29 08:00:00', 'cancelled')
    `)
    const body = await (await contextRoute.GET(req('GET'))).json()
    const bySlug = Object.fromEntries(body.posts.map((p: { slug: string }) => [p.slug, p]))
    expect(Object.keys(bySlug).sort()).toEqual(['post-alt', 'post-neu'])
    expect(bySlug['post-alt'].lastSentAt).toBe('2026-10-10')
    expect(bySlug['post-neu'].lastSentAt).toBeNull()
    expect(body.recentSends.map((s: { subject: string }) => s.subject)).toEqual(['Oktober'])
    expect(body.recentSends[0]).toMatchObject({ slugs: ['post-alt'], texts: ['<p>Hallo</p>'] })
  })
})

describe('Entwürfe', () => {
  it('legt einen Entwurf im Status draft an', async () => {
    const draft = await createViaApi()
    expect((await getDraft(draft.id))?.status).toBe('draft')
    expect(draft.editUrl).toBe(`https://newsletter.example.com/admin/newsletter/compose/${draft.id}`)
  })

  it('lehnt unveröffentlichte und unbekannte Posts ab', async () => {
    for (const slug of ['post-geplant', 'gibt-es-nicht']) {
      const res = await draftsRoute.POST(req('POST', { ...VALID, blocks: [{ type: 'hero', slug }] }))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain(slug)
    }
  })

  it('ändert nur auf Basis des aktuellen Stands', async () => {
    const draft = await createViaApi()
    const change = { ...VALID, subject: 'Neuer Betreff' }

    for (const expectedUpdatedAt of [undefined, '2000-01-01 00:00:00']) {
      const res = await draftRoute.PUT(req('PUT', { ...change, expectedUpdatedAt }), ctx(draft.id))
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('CONFLICT')
    }
    expect((await getDraft(draft.id))?.subject).toBe(VALID.subject)

    const ok = await draftRoute.PUT(req('PUT', { ...change, expectedUpdatedAt: draft.updatedAt }), ctx(draft.id))
    expect(ok.status).toBe(200)
    expect((await getDraft(draft.id))?.subject).toBe('Neuer Betreff')
  })

  it('lässt freigegebene Entwürfe in Ruhe', async () => {
    const draft = await createViaApi()
    const ready = await finalizeDraft(draft.id)
    const put = await draftRoute.PUT(req('PUT', { ...VALID, expectedUpdatedAt: ready.updatedAt }), ctx(draft.id))
    expect((await put.json()).code).toBe('INVALID_STATUS')
    expect((await testSendRoute.POST(req('POST'), ctx(draft.id))).status).toBe(409)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('verwirft keine Einstellungen, die es nur im Editor gibt', async () => {
    const draft = await createDraft({
      siteId: 'kokomo',
      blocks: [{ id: '1', type: 'hero', slug: 'post-neu', titleOverride: 'Eigener Titel' }],
    })
    const res = await draftRoute.PUT(req('PUT', { ...VALID, expectedUpdatedAt: draft.updatedAt }), ctx(draft.id))
    expect((await res.json()).code).toBe('EDITOR_ONLY')
  })
})

describe('Testmail', () => {
  it('geht nur an TEST_EMAIL, egal was im Request steht', async () => {
    const draft = await createViaApi()
    const res = await testSendRoute.POST(
      req('POST', { testEmail: 'fremd@example.com', email: 'fremd@example.com' }),
      ctx(draft.id),
    )
    expect(res.status).toBe(200)
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock.mock.calls[0][0]).toMatchObject({ to: 'test@example.com', subject: `[TEST] ${VALID.subject}` })
    expect((await getDraft(draft.id))?.lastTestedTo).toBe('test@example.com')
  })

  it('verschickt nichts ohne TEST_EMAIL', async () => {
    delete process.env.TEST_EMAIL
    const draft = await createViaApi()
    expect((await testSendRoute.POST(req('POST'), ctx(draft.id))).status).toBe(503)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('verschickt nichts, wenn ein Post zurückgezogen wurde', async () => {
    const draft = await createViaApi()
    await updateDraft(draft.id, { blocks: [{ id: '1', type: 'hero', slug: 'post-geplant' }] })
    expect((await testSendRoute.POST(req('POST'), ctx(draft.id))).status).toBe(400)
    expect(sendMock).not.toHaveBeenCalled()
  })
})

describe('Posts auffrischen', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    process.env.CRON_SECRET = 'cron-geheim'
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stösst den Sync auf der Website mit dem CRON_SECRET an', async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: true, synced: 12, total_posts: 12 }))
    const res = await refreshRoute.POST(req('POST'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ synced: 12, totalPosts: 12 })

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://www.example.com/api/sync-newsletter-content')
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer cron-geheim' },
    })
  })

  it('gibt den CRON_SECRET nie in der Antwort zurück', async () => {
    fetchMock.mockResolvedValue(new Response('Bearer cron-geheim', { status: 401 }))
    const res = await refreshRoute.POST(req('POST'))
    expect(res.status).toBe(502)
    expect(await res.text()).not.toContain('cron-geheim')
  })

  it('meldet, wenn die Website nicht erreichbar ist', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const res = await refreshRoute.POST(req('POST'))
    expect(res.status).toBe(502)
  })

  it('ruft ohne CRON_SECRET nichts auf', async () => {
    delete process.env.CRON_SECRET
    expect((await refreshRoute.POST(req('POST'))).status).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
