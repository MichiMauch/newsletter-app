/**
 * Schnittstelle für den Newsletter-Skill im Kraftwerk ContentCenter.
 *
 * Bewusst eng: Entwürfe lesen, anlegen, ändern und als Testmail an die fest
 * konfigurierte TEST_EMAIL schicken. Es gibt hier KEINE Endpunkte für
 * Freigabe, Versand, Löschen oder Abonnenten — das bleibt im Admin.
 *
 * Eigener Token (AGENT_API_TOKEN) statt CRON_SECRET: Letzteres stösst auch den
 * Automations-Cron an und damit echte Mails an Abonnenten.
 */

import { and, desc, eq, ne } from 'drizzle-orm'
import { getDb } from './db'
import { newsletterSends } from './schema'
import { getContentItems } from './content'
import { listDrafts, type NewsletterDraft } from './newsletter-drafts'
import type { NewsletterBlock } from './newsletter-blocks'
import { sanitizeHtml } from './sanitize'
import { safeEqualStrings } from './timing-safe'

export const AGENT_TOKEN_MIN_LENGTH = 32

const TITLE_MAX = 200
const SUBJECT_MAX = 150
const PREHEADER_MAX = 200
const TEXT_MAX = 10_000
const BLOCKS_MAX = 20
const SLUGS_MAX = 20
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/

/** Gibt eine Fehlerantwort zurück oder `null`, wenn der Aufruf erlaubt ist. */
export function rejectUnauthorizedAgent(request: Request): Response | null {
  const token = process.env.AGENT_API_TOKEN ?? ''
  if (token.length < AGENT_TOKEN_MIN_LENGTH) {
    return Response.json({ error: 'AGENT_API_TOKEN ist nicht konfiguriert.' }, { status: 503 })
  }
  if (!safeEqualStrings(request.headers.get('authorization') ?? '', `Bearer ${token}`)) {
    return Response.json({ error: 'Nicht autorisiert.' }, { status: 401 })
  }
  return null
}

// ─── Validierung ────────────────────────────────────────────────────────

export interface AgentDraftInput {
  title: string
  subject: string
  preheader: string
  blocks: NewsletterBlock[]
}

export type AgentDraftResult =
  | { ok: true; value: AgentDraftInput }
  | { ok: false; error: string }

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error }
}

function readText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  return value.length > 0 && value.length <= max ? value : null
}

/** Prüft den Entwurf und übernimmt nur bekannte Felder. Block-IDs vergibt der Server. */
export function validateAgentDraft(raw: unknown): AgentDraftResult {
  if (!raw || typeof raw !== 'object') return fail('Body muss ein Objekt sein.')
  const r = raw as Record<string, unknown>

  const title = readText(r.title, TITLE_MAX)
  if (!title) return fail(`title fehlt oder ist länger als ${TITLE_MAX} Zeichen.`)
  const subject = readText(r.subject, SUBJECT_MAX)
  if (!subject || /[\r\n]/.test(subject)) {
    return fail(`subject fehlt, hat Zeilenumbrüche oder ist länger als ${SUBJECT_MAX} Zeichen.`)
  }
  const preheader = readText(r.preheader, PREHEADER_MAX)
  if (!preheader) return fail(`preheader fehlt oder ist länger als ${PREHEADER_MAX} Zeichen.`)
  if (!Array.isArray(r.blocks) || r.blocks.length === 0 || r.blocks.length > BLOCKS_MAX) {
    return fail(`blocks muss 1 bis ${BLOCKS_MAX} Einträge haben.`)
  }

  const blocks: NewsletterBlock[] = []
  for (const [i, entry] of r.blocks.entries()) {
    const b = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    const id = crypto.randomUUID()
    if (b.type === 'text') {
      const raw = readText(b.content, TEXT_MAX)
      const content = raw ? sanitizeHtml(raw).trim() : ''
      if (!content) return fail(`Block ${i + 1}: content fehlt oder ist zu lang.`)
      blocks.push({ id, type: 'text', content })
    } else if (b.type === 'hero') {
      if (typeof b.slug !== 'string' || !SLUG_RE.test(b.slug)) return fail(`Block ${i + 1}: ungültiger slug.`)
      blocks.push({ id, type: 'hero', slug: b.slug })
    } else if (b.type === 'link-list') {
      if (!Array.isArray(b.slugs) || b.slugs.length === 0 || b.slugs.length > SLUGS_MAX) {
        return fail(`Block ${i + 1}: slugs muss 1 bis ${SLUGS_MAX} Einträge haben.`)
      }
      if (!b.slugs.every((s): s is string => typeof s === 'string' && SLUG_RE.test(s))) {
        return fail(`Block ${i + 1}: ungültiger slug.`)
      }
      blocks.push({ id, type: 'link-list', slugs: b.slugs })
    } else {
      return fail(`Block ${i + 1}: Typ nicht unterstützt (erlaubt: text, hero, link-list).`)
    }
  }

  const slugs = blockSlugs(blocks)
  if (new Set(slugs).size !== slugs.length) return fail('Ein Post kommt mehrfach vor.')

  return { ok: true, value: { title, subject, preheader, blocks } }
}

export function blockSlugs(blocks: NewsletterBlock[]): string[] {
  return blocks.flatMap((b) => {
    if (b.type === 'hero') return [b.slug]
    if (b.type === 'link-list') return b.slugs
    return []
  })
}

/**
 * Slugs, die es nicht gibt oder die nicht veröffentlicht sind. Die Mailvorlage
 * lässt unbekannte Posts still weg, darum muss das vorher auffallen.
 */
export async function findUnavailableSlugs(siteId: string, blocks: NewsletterBlock[]): Promise<string[]> {
  const slugs = blockSlugs(blocks)
  if (slugs.length === 0) return []
  const published = new Set((await getContentItems(siteId)).map((p) => p.slug))
  return slugs.filter((s) => !published.has(s))
}

/**
 * Im Editor lassen sich Dinge einstellen, die dieses Format nicht kennt. Ein
 * Update würde sie still verwerfen, darum lehnen wir es in diesem Fall ab.
 */
export function hasEditorOnlyContent(draft: NewsletterDraft): boolean {
  if (draft.abTestEnabled) return true
  return draft.blocks.some((b) => {
    if (b.type === 'hero') return Boolean(b.titleOverride || b.summaryOverride)
    if (b.type === 'link-list') return Object.keys(b.overrides ?? {}).length > 0
    return b.type !== 'text'
  })
}

// ─── Ausgabe ────────────────────────────────────────────────────────────

export function toAgentDraft(draft: NewsletterDraft) {
  const base = (process.env.SITE_URL ?? '').replace(/\/+$/, '')
  return {
    id: draft.id,
    status: draft.status,
    title: draft.title,
    subject: draft.subject,
    preheader: draft.preheader,
    blocks: draft.blocks,
    lastTestedAt: draft.lastTestedAt,
    updatedAt: draft.updatedAt,
    editUrl: `${base}/admin/newsletter/compose/${draft.id}`,
  }
}

function parseBlocks(blocksJson: string | null): NewsletterBlock[] {
  try {
    const parsed: unknown = JSON.parse(blocksJson ?? '[]')
    return Array.isArray(parsed) ? (parsed as NewsletterBlock[]) : []
  } catch {
    return [] // Alte oder defekte Zeile: dann zählt nur postSlug.
  }
}

function sendSlugs(blocks: NewsletterBlock[], postSlug: string): string[] {
  const slugs = [postSlug, ...blockSlugs(blocks)].filter(Boolean)
  return [...new Set(slugs.map((s) => s.replace(/\.mdx?$/, '')))]
}

/** Alles, was es zum Zusammenstellen braucht. Enthält keine Abonnentendaten. */
export async function getAgentContext(siteId: string) {
  const [items, drafts, rows] = await Promise.all([
    getContentItems(siteId),
    listDrafts({ siteId, status: ['draft', 'ready_to_send', 'scheduled'] }),
    getDb()
      .select({
        subject: newsletterSends.subject,
        preheader: newsletterSends.preheader,
        postSlug: newsletterSends.postSlug,
        blocksJson: newsletterSends.blocksJson,
        status: newsletterSends.status,
        sentAt: newsletterSends.sentAt,
        scheduledFor: newsletterSends.scheduledFor,
      })
      .from(newsletterSends)
      .where(and(eq(newsletterSends.siteId, siteId), ne(newsletterSends.status, 'cancelled')))
      .orderBy(desc(newsletterSends.sentAt)),
  ])

  const sends = rows
    .map((row) => {
      const blocks = parseBlocks(row.blocksJson)
      return {
        subject: row.subject,
        preheader: row.preheader,
        status: row.status,
        date: (row.scheduledFor ?? row.sentAt).slice(0, 10),
        slugs: sendSlugs(blocks, row.postSlug),
        // Eigene Texte früherer Ausgaben, als Massstab für den Ton.
        texts: blocks.flatMap((b) => (b.type === 'text' ? [b.content] : [])),
      }
    })
    .sort((a, b) => b.date.localeCompare(a.date))

  const lastSentBySlug = new Map<string, string>()
  for (const send of sends) {
    for (const slug of send.slugs) {
      if (!lastSentBySlug.has(slug)) lastSentBySlug.set(slug, send.date)
    }
  }

  return {
    posts: items.map((p) => ({
      slug: p.slug,
      title: p.title,
      summary: p.summary ?? '',
      date: (p.date ?? '').slice(0, 10),
      hasImage: Boolean(p.image),
      lastSentAt: lastSentBySlug.get(p.slug) ?? null,
    })),
    recentSends: sends.slice(0, 5),
    openDrafts: drafts.map(toAgentDraft),
  }
}

// ─── Posts auffrischen ──────────────────────────────────────────────────

export type ContentRefreshResult =
  | { ok: true; synced: number; totalPosts: number }
  | { ok: false; status: number; error: string }

const REFRESH_TIMEOUT_MS = 60_000

/**
 * Lässt die Website ihre Posts neu in die App schieben, damit der Agent nicht
 * auf den letzten Post-Deploy-Hook angewiesen ist. Den CRON_SECRET kennt nur
 * der Server; der Agent sieht ihn nie.
 */
export async function refreshContentFromSite(siteUrl: string): Promise<ContentRefreshResult> {
  const secret = process.env.CRON_SECRET
  if (!secret) return { ok: false, status: 503, error: 'CRON_SECRET ist nicht konfiguriert.' }

  let url: URL
  try {
    url = new URL('/api/sync-newsletter-content', siteUrl)
  } catch {
    return { ok: false, status: 503, error: `Ungültige Website-Adresse: ${siteUrl}` }
  }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    return { ok: false, status: 503, error: 'Die Website-Adresse muss mit https:// beginnen.' }
  }

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      // Ohne Content-Type blockt Astros CSRF-Schutz den Aufruf mit 403.
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      // Das Secret soll nie an eine andere Adresse weitergereicht werden.
      redirect: 'error',
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    })
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : 'unbekannt'
    return { ok: false, status: 502, error: `Website nicht erreichbar oder leitet weiter (${reason}).` }
  }

  const body = (await res.json().catch(() => null)) as { synced?: unknown; total_posts?: unknown } | null
  if (!res.ok || typeof body?.synced !== 'number') {
    return { ok: false, status: 502, error: `Website antwortet mit ${res.status}.` }
  }
  return {
    ok: true,
    synced: body.synced,
    totalPosts: typeof body.total_posts === 'number' ? body.total_posts : body.synced,
  }
}
