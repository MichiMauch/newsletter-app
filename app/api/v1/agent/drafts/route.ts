import * as Sentry from '@sentry/nextjs'
import {
  findUnavailableSlugs,
  rejectUnauthorizedAgent,
  toAgentDraft,
  validateAgentDraft,
} from '@/lib/agent-api'
import { createDraft } from '@/lib/newsletter-drafts'
import { DEFAULT_SITE_ID as SITE_ID } from '@/lib/site-config'

export async function POST(request: Request) {
  const rejected = rejectUnauthorizedAgent(request)
  if (rejected) return rejected
  try {
    const input = validateAgentDraft(await request.json().catch(() => null))
    if (!input.ok) return Response.json({ error: input.error }, { status: 400 })

    const missing = await findUnavailableSlugs(SITE_ID, input.value.blocks)
    if (missing.length > 0) {
      return Response.json({ error: `Nicht veröffentlicht oder unbekannt: ${missing.join(', ')}` }, { status: 400 })
    }

    const draft = await createDraft({ siteId: SITE_ID, ...input.value })
    return Response.json({ draft: toAgentDraft(draft) }, { status: 201 })
  } catch (err: unknown) {
    console.error('[agent/drafts POST]', err)
    Sentry.captureException(err, { tags: { area: 'agent-api', method: 'create' } })
    return Response.json({ error: 'Entwurf konnte nicht erstellt werden.' }, { status: 500 })
  }
}
