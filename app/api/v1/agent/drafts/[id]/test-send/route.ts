import * as Sentry from '@sentry/nextjs'
import { findUnavailableSlugs, rejectUnauthorizedAgent, toAgentDraft } from '@/lib/agent-api'
import { actionTestSend } from '@/lib/newsletter-actions'
import { getDraft, markDraftTested } from '@/lib/newsletter-drafts'
import { checkRateLimit } from '@/lib/rate-limit'
import { DEFAULT_SITE_ID as SITE_ID, getSiteConfig } from '@/lib/site-config'
import { isValidEmail } from '@/lib/validators'

type Ctx = { params: Promise<{ id: string }> }

const TESTS_PER_HOUR = 20

/** Der Empfänger kommt nur aus TEST_EMAIL, nie aus dem Request. */
export async function POST(request: Request, { params }: Ctx) {
  const rejected = rejectUnauthorizedAgent(request)
  if (rejected) return rejected
  const { id } = await params
  try {
    const testEmail = process.env.TEST_EMAIL
    if (!isValidEmail(testEmail)) {
      return Response.json({ error: 'TEST_EMAIL ist nicht konfiguriert.' }, { status: 503 })
    }

    const draft = await getDraft(id, SITE_ID)
    if (!draft) return Response.json({ error: 'Entwurf nicht gefunden.' }, { status: 404 })
    if (draft.status !== 'draft') {
      return Response.json(
        { error: `Testmail im Status '${draft.status}' nicht möglich.`, code: 'INVALID_STATUS' },
        { status: 409 },
      )
    }
    if (!draft.subject.trim() || draft.blocks.length === 0) {
      return Response.json({ error: 'Betreff oder Inhalt fehlt.' }, { status: 400 })
    }
    const missing = await findUnavailableSlugs(SITE_ID, draft.blocks)
    if (missing.length > 0) {
      return Response.json({ error: `Nicht veröffentlicht oder unbekannt: ${missing.join(', ')}` }, { status: 400 })
    }

    const { allowed } = await checkRateLimit('agent-test-send', TESTS_PER_HOUR, 60 * 60 * 1000)
    if (!allowed) return Response.json({ error: 'Zu viele Testmails. Später nochmals versuchen.' }, { status: 429 })

    const sent = await actionTestSend(
      { subject: draft.subject, preheader: draft.preheader ?? undefined, blocks: draft.blocks, testEmail },
      await getSiteConfig(SITE_ID),
    )
    if (!sent.ok) return sent

    const updated = await markDraftTested(id, testEmail.trim().toLowerCase(), SITE_ID)
    return Response.json({ draft: toAgentDraft(updated) })
  } catch (err: unknown) {
    console.error('[agent/drafts/:id/test-send POST]', err)
    Sentry.captureException(err, { tags: { area: 'agent-api', method: 'test-send' } })
    return Response.json({ error: 'Testmail konnte nicht versendet werden.' }, { status: 500 })
  }
}
