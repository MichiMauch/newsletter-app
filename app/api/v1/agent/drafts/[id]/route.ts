import * as Sentry from '@sentry/nextjs'
import {
  findUnavailableSlugs,
  hasEditorOnlyContent,
  rejectUnauthorizedAgent,
  toAgentDraft,
  validateAgentDraft,
} from '@/lib/agent-api'
import { getDraft, updateDraft } from '@/lib/newsletter-drafts'
import { DEFAULT_SITE_ID as SITE_ID } from '@/lib/site-config'

type Ctx = { params: Promise<{ id: string }> }

export async function GET(request: Request, { params }: Ctx) {
  const rejected = rejectUnauthorizedAgent(request)
  if (rejected) return rejected
  const { id } = await params
  try {
    const draft = await getDraft(id, SITE_ID)
    if (!draft) return Response.json({ error: 'Entwurf nicht gefunden.' }, { status: 404 })
    return Response.json({ draft: toAgentDraft(draft) })
  } catch (err: unknown) {
    console.error('[agent/drafts/:id GET]', err)
    Sentry.captureException(err, { tags: { area: 'agent-api', method: 'get' } })
    return Response.json({ error: 'Entwurf konnte nicht geladen werden.' }, { status: 500 })
  }
}

/** Ersetzt den ganzen Inhalt. `expectedUpdatedAt` schützt Änderungen aus dem Editor. */
export async function PUT(request: Request, { params }: Ctx) {
  const rejected = rejectUnauthorizedAgent(request)
  if (rejected) return rejected
  const { id } = await params
  try {
    const body = await request.json().catch(() => null)
    const input = validateAgentDraft(body)
    if (!input.ok) return Response.json({ error: input.error }, { status: 400 })

    const existing = await getDraft(id, SITE_ID)
    if (!existing) return Response.json({ error: 'Entwurf nicht gefunden.' }, { status: 404 })
    // Nur 'draft': Was im Admin freigegeben ist, darf sich nicht mehr ändern.
    if (existing.status !== 'draft') {
      return Response.json(
        { error: `Entwurf hat den Status '${existing.status}' und kann hier nicht geändert werden.`, code: 'INVALID_STATUS' },
        { status: 409 },
      )
    }
    if (body.expectedUpdatedAt !== existing.updatedAt) {
      return Response.json(
        { error: 'Der Entwurf wurde inzwischen geändert. Zuerst neu laden.', code: 'CONFLICT' },
        { status: 409 },
      )
    }
    if (hasEditorOnlyContent(existing)) {
      return Response.json(
        { error: 'Der Entwurf enthält Einstellungen aus dem Editor, die verloren gingen. Bitte dort bearbeiten.', code: 'EDITOR_ONLY' },
        { status: 409 },
      )
    }

    const missing = await findUnavailableSlugs(SITE_ID, input.value.blocks)
    if (missing.length > 0) {
      return Response.json({ error: `Nicht veröffentlicht oder unbekannt: ${missing.join(', ')}` }, { status: 400 })
    }

    const draft = await updateDraft(id, input.value, SITE_ID)
    return Response.json({ draft: toAgentDraft(draft) })
  } catch (err: unknown) {
    console.error('[agent/drafts/:id PUT]', err)
    Sentry.captureException(err, { tags: { area: 'agent-api', method: 'update' } })
    return Response.json({ error: 'Entwurf konnte nicht geändert werden.' }, { status: 500 })
  }
}
