/**
 * Content-Sync gegen eine echte SQLite-DB: Gelöschte Posts dürfen nur bei
 * einem ausdrücklich vollständigen Sync zurückgezogen werden.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'

process.env.TURSO_DB_URL = ':memory:'
process.env.TURSO_DB_TOKEN = ''

const { getDb } = await import('@/lib/db')
const { migrate } = await import('drizzle-orm/libsql/migrator')
const { getContentItems } = await import('@/lib/content')
const syncRoute = await import('@/app/api/v1/content-sync/route')

const db = getDb()
const SECRET = 'cron-geheim'

function sync(body: unknown) {
  return syncRoute.POST(new Request('http://localhost/api/v1/content-sync', {
    method: 'POST',
    headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}
const item = (slug: string) => ({ slug, title: slug, date: '2026-12-01', published: true })
const publishedSlugs = async () => (await getContentItems('kokomo')).map((p) => p.slug).sort()

beforeAll(async () => {
  await migrate(db, { migrationsFolder: 'drizzle' })
})

beforeEach(async () => {
  process.env.CRON_SECRET = SECRET
  await db.run(sql.raw('DELETE FROM content_items'))
  await db.run(sql`
    INSERT INTO content_items (site_id, slug, title, date, published) VALUES
      ('kokomo', 'bleibt', 'Bleibt', '2026-11-01', 1),
      ('kokomo', 'geloescht', 'Gelöscht', '2026-10-01', 1),
      ('andere', 'geloescht', 'Fremde Site', '2026-10-01', 1)
  `)
})

describe('content-sync', () => {
  it('zieht bei einem vollständigen Sync fehlende Posts zurück', async () => {
    const res = await sync({ siteId: 'kokomo', complete: true, items: [item('bleibt'), item('neu')] })
    expect(await res.json()).toMatchObject({ ok: true, synced: 2, unpublished: 1 })
    expect(await publishedSlugs()).toEqual(['bleibt', 'neu'])

    const rows = await db.all<{ site_id: string; slug: string; published: number }>(
      sql`SELECT site_id, slug, published FROM content_items WHERE slug = 'geloescht' ORDER BY site_id`,
    )
    // Die Zeile bleibt für alte Ausgaben, andere Sites bleiben unberührt.
    expect(rows).toEqual([
      { site_id: 'andere', slug: 'geloescht', published: 1 },
      { site_id: 'kokomo', slug: 'geloescht', published: 0 },
    ])
  })

  it('zieht ohne complete nichts zurück', async () => {
    const res = await sync({ siteId: 'kokomo', items: [item('neu')] })
    expect(await res.json()).toMatchObject({ synced: 1, unpublished: 0 })
    expect(await publishedSlugs()).toEqual(['bleibt', 'geloescht', 'neu'])
  })

  it('zieht bei einer leeren Liste nichts zurück', async () => {
    const res = await sync({ siteId: 'kokomo', complete: true, items: [] })
    expect(await res.json()).toMatchObject({ synced: 0, unpublished: 0 })
    expect(await publishedSlugs()).toEqual(['bleibt', 'geloescht'])
  })

  it('bringt einen wieder aufgetauchten Post zurück', async () => {
    await sync({ siteId: 'kokomo', complete: true, items: [item('bleibt')] })
    await sync({ siteId: 'kokomo', complete: true, items: [item('bleibt'), item('geloescht')] })
    expect(await publishedSlugs()).toEqual(['bleibt', 'geloescht'])
  })
})
