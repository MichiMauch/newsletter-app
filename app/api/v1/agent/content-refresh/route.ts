import * as Sentry from '@sentry/nextjs'
import { refreshContentFromSite, rejectUnauthorizedAgent } from '@/lib/agent-api'
import { checkRateLimit } from '@/lib/rate-limit'
import { DEFAULT_SITE_ID as SITE_ID, getSiteConfig } from '@/lib/site-config'

const REFRESHES_PER_HOUR = 30

/** Holt die Posts frisch von der Website, bevor der Agent eine Ausgabe zusammenstellt. */
export async function POST(request: Request) {
  const rejected = rejectUnauthorizedAgent(request)
  if (rejected) return rejected
  try {
    const { allowed } = await checkRateLimit('agent-content-refresh', REFRESHES_PER_HOUR, 60 * 60 * 1000)
    if (!allowed) return Response.json({ error: 'Zu viele Aufrufe. Bitte später nochmals.' }, { status: 429 })

    const site = await getSiteConfig(SITE_ID)
    const result = await refreshContentFromSite(site.site_url)
    if (!result.ok) {
      Sentry.captureMessage(`agent content-refresh: ${result.error}`, { level: 'warning', tags: { area: 'agent-api' } })
      return Response.json({ error: result.error }, { status: result.status })
    }
    return Response.json({ synced: result.synced, totalPosts: result.totalPosts })
  } catch (err: unknown) {
    console.error('[agent/content-refresh POST]', err)
    Sentry.captureException(err, { tags: { area: 'agent-api', method: 'content-refresh' } })
    return Response.json({ error: 'Posts konnten nicht aufgefrischt werden.' }, { status: 500 })
  }
}
