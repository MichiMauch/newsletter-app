import * as Sentry from '@sentry/nextjs'
import { getAgentContext, rejectUnauthorizedAgent } from '@/lib/agent-api'
import { DEFAULT_SITE_ID as SITE_ID } from '@/lib/site-config'

export async function GET(request: Request) {
  const rejected = rejectUnauthorizedAgent(request)
  if (rejected) return rejected
  try {
    return Response.json(await getAgentContext(SITE_ID))
  } catch (err: unknown) {
    console.error('[agent/context GET]', err)
    Sentry.captureException(err, { tags: { area: 'agent-api', method: 'context' } })
    return Response.json({ error: 'Daten konnten nicht geladen werden.' }, { status: 500 })
  }
}
