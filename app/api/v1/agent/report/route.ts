import * as Sentry from '@sentry/nextjs'
import { rejectUnauthorizedAgent } from '@/lib/agent-api'
import { getAgentReport, REPORT_SENDS_DEFAULT } from '@/lib/agent-report'
import { DEFAULT_SITE_ID as SITE_ID, getSiteConfig } from '@/lib/site-config'

/** Kennzahlen der letzten Ausgaben, nur Summen. ?ausgaben=N wählt, wie viele (1–50). */
export async function GET(request: Request) {
  const rejected = rejectUnauthorizedAgent(request)
  if (rejected) return rejected
  try {
    const raw = new URL(request.url).searchParams.get('ausgaben')
    const sends = raw === null ? REPORT_SENDS_DEFAULT : Number.parseInt(raw, 10)
    if (!Number.isFinite(sends) || sends < 1) {
      return Response.json({ error: 'ausgaben muss eine Zahl ab 1 sein.' }, { status: 400 })
    }
    const site = await getSiteConfig(SITE_ID)
    return Response.json(await getAgentReport(SITE_ID, site.site_url, { sends }))
  } catch (err: unknown) {
    console.error('[agent/report GET]', err)
    Sentry.captureException(err, { tags: { area: 'agent-api', method: 'report' } })
    return Response.json({ error: 'Reporting konnte nicht geladen werden.' }, { status: 500 })
  }
}
