/**
 * Reporting für den Newsletter-Skill im Kraftwerk ContentCenter.
 *
 * Nur Summen und Raten: keine E-Mail-Adressen, keine Empfänger-IDs, keine
 * Tokens. Abmeldelinks tragen einen persönlichen Token in der Adresse, darum
 * zählen sie hier nicht als Link und alle Links verlieren ihren Query-String.
 */

import { and, count, eq, gte, isNotNull } from 'drizzle-orm'
import { getDb } from './db'
import { newsletterLinkClicks, newsletterSubscribers } from './schema'
import { computeSendRates, getNewsletterSendsWithStats, type NewsletterSendStats } from './newsletter-sends'

export const REPORT_SENDS_DEFAULT = 10
export const REPORT_SENDS_MAX = 50
const LINKS_PER_SEND = 10
const GROWTH_MONTHS = 12

/** Ohne Query-String und Fragment, damit Tracking-Parameter und Tokens wegfallen. */
export function cleanUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return `${url.origin}${url.pathname}`
  } catch {
    return null
  }
}

/** Slug eines Posts auf der Website, sonst null. */
export function postSlugFromUrl(url: string, siteUrl: string): string | null {
  try {
    const u = new URL(url)
    const site = new URL(siteUrl)
    const bare = (h: string) => h.replace(/^www\./, '')
    if (bare(u.hostname) !== bare(site.hostname)) return null
    return u.pathname.match(/^\/tiny-house\/([a-z0-9][a-z0-9-]*)\/?$/)?.[1] ?? null
  } catch {
    return null
  }
}

/** Versände mit echten Zahlen: abgebrochene und Alt-Sends ohne Webhook-Daten fallen weg. */
function isTracked(send: NewsletterSendStats): boolean {
  return send.status === 'sent' && (send.delivered_count > 0 || send.bounced_count > 0)
}

async function linkClicks(sendId: number, siteUrl: string) {
  const rows = await getDb()
    .select({ url: newsletterLinkClicks.url, recipientId: newsletterLinkClicks.recipientId })
    .from(newsletterLinkClicks)
    .where(and(
      eq(newsletterLinkClicks.sendId, sendId),
      eq(newsletterLinkClicks.isBot, 0),
      eq(newsletterLinkClicks.isUnsubscribe, 0),
    ))

  const byUrl = new Map<string, { clicks: number; people: Set<number | null> }>()
  for (const row of rows) {
    const url = cleanUrl(row.url)
    if (!url) continue
    const entry = byUrl.get(url) ?? { clicks: 0, people: new Set() }
    entry.clicks++
    entry.people.add(row.recipientId)
    byUrl.set(url, entry)
  }
  return [...byUrl.entries()]
    .map(([url, e]) => ({ url, postSlug: postSlugFromUrl(url, siteUrl), clicks: e.clicks, uniqueClickers: e.people.size }))
    .sort((a, b) => b.clicks - a.clicks)
}

async function subscribers(siteId: string, today: Date) {
  const db = getDb()
  const [active] = await db
    .select({ n: count() })
    .from(newsletterSubscribers)
    .where(and(eq(newsletterSubscribers.siteId, siteId), eq(newsletterSubscribers.status, 'active')))

  const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (GROWTH_MONTHS - 1), 1))
  const fromIso = from.toISOString().slice(0, 10)
  const [confirmed, blocked] = await Promise.all([
    db.select({ at: newsletterSubscribers.confirmedAt })
      .from(newsletterSubscribers)
      .where(and(
        eq(newsletterSubscribers.siteId, siteId),
        isNotNull(newsletterSubscribers.confirmedAt),
        gte(newsletterSubscribers.confirmedAt, fromIso),
      )),
    db.select({ at: newsletterSubscribers.blockedAt, reason: newsletterSubscribers.blockedReason })
      .from(newsletterSubscribers)
      .where(and(
        eq(newsletterSubscribers.siteId, siteId),
        eq(newsletterSubscribers.status, 'blocked'),
        isNotNull(newsletterSubscribers.blockedAt),
        gte(newsletterSubscribers.blockedAt, fromIso),
      )),
  ])

  const months = Array.from({ length: GROWTH_MONTHS }, (_, i) =>
    new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1)).toISOString().slice(0, 7),
  )
  const perMonth = new Map(months.map((m) => [m, { month: m, new: 0, unsubscribed: 0, bounced: 0 }]))
  for (const row of confirmed) {
    const m = perMonth.get((row.at ?? '').slice(0, 7))
    if (m) m.new++
  }
  for (const row of blocked) {
    const m = perMonth.get((row.at ?? '').slice(0, 7))
    if (!m) continue
    if (row.reason === 'unsubscribed') m.unsubscribed++
    else if (row.reason === 'bounced' || row.reason === 'suppressed' || row.reason === 'complained') m.bounced++
  }

  return { active: active?.n ?? 0, perMonth: [...perMonth.values()] }
}

/** Kennzahlen der letzten Ausgaben und der Abonnenten. */
export async function getAgentReport(
  siteId: string,
  siteUrl: string,
  options: { sends?: number; today?: Date } = {},
) {
  const limit = Math.min(Math.max(options.sends ?? REPORT_SENDS_DEFAULT, 1), REPORT_SENDS_MAX)
  const tracked = (await getNewsletterSendsWithStats(siteId)).filter(isTracked)
  const recent = tracked.slice(0, limit)

  const sends = await Promise.all(recent.map(async (s) => {
    const links = await linkClicks(s.id, siteUrl)
    return {
      date: (s.scheduled_for ?? s.sent_at).slice(0, 10),
      subject: s.subject,
      preheader: s.preheader,
      recipients: s.recipient_count,
      delivered: s.delivered_count,
      clickers: s.clicked_count,
      bounced: s.bounced_count,
      complaints: s.complained_count,
      unsubscribed: s.unsubscribed_count,
      rates: computeSendRates(s),
      topLinks: links.slice(0, LINKS_PER_SEND),
    }
  }))

  // Posts über alle gezeigten Ausgaben: welche Themen ziehen.
  const byPost = new Map<string, { slug: string; clicks: number; uniqueClickers: number; sends: number }>()
  for (const send of sends) {
    for (const link of send.topLinks) {
      if (!link.postSlug) continue
      const entry = byPost.get(link.postSlug) ?? { slug: link.postSlug, clicks: 0, uniqueClickers: 0, sends: 0 }
      entry.clicks += link.clicks
      entry.uniqueClickers += link.uniqueClickers
      entry.sends++
      byPost.set(link.postSlug, entry)
    }
  }

  const totals = recent.reduce(
    (t, s) => ({
      recipient_count: t.recipient_count + s.recipient_count,
      delivered_count: t.delivered_count + s.delivered_count,
      clicked_count: t.clicked_count + s.clicked_count,
      bounced_count: t.bounced_count + s.bounced_count,
      complained_count: t.complained_count + s.complained_count,
      unsubscribed_count: t.unsubscribed_count + s.unsubscribed_count,
    }),
    { recipient_count: 0, delivered_count: 0, clicked_count: 0, bounced_count: 0, complained_count: 0, unsubscribed_count: 0 },
  )

  return {
    // Öffnungen misst die App nicht. Klicks sind das verlässliche Signal.
    note: 'Öffnungen werden nicht gemessen. Klickrate = Personen mit Klick / zugestellt. Scanner- und Abmeldeklicks zählen nicht.',
    sendsShown: sends.length,
    sendsTotal: tracked.length,
    average: { ...computeSendRates(totals), sends: recent.length },
    sends,
    topPosts: [...byPost.values()].sort((a, b) => b.clicks - a.clicks).slice(0, 10),
    subscribers: await subscribers(siteId, options.today ?? new Date()),
  }
}
