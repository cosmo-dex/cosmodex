import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getEventUserSession } from '@/lib/eventAuth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const isUuid = (val: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; questionId: string }> },
) {
  const { id, questionId } = await params;
  const decodedId = decodeURIComponent(id).trim();
  const decodedQuestionId = decodeURIComponent(questionId).trim();

  try {
    const [session, body, event] = await Promise.all([
      getEventUserSession(req),
      req.json().catch(() => ({})) as Promise<Record<string, unknown>>,
      prisma.events.findFirst({
        where: {
          OR: [
            { slug: { equals: decodedId, mode: 'insensitive' } },
            ...(isUuid(decodedId) ? [{ id: decodedId }] : []),
          ],
        },
        select: { id: true, status: true },
      }),
    ]);

    if (!session?.userId) {
      return NextResponse.json({ error: 'Please log in to submit response' }, { status: 401 });
    }

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const registration = await prisma.event_registrations.findFirst({
      where: {
        event_id: event.id,
        user_id: session.userId,
        status: 'registered',
      },
      select: { id: true },
    });

    if (!registration) {
      return NextResponse.json(
        { error: 'You must be registered for this event to respond' },
        { status: 403 },
      );
    }

    if (!isUuid(decodedQuestionId)) {
      return NextResponse.json({ error: 'Invalid question ID' }, { status: 400 });
    }

    const question = await prisma.event_questions.findFirst({
      where: { id: decodedQuestionId, event_id: event.id },
      include: { event_question_options: true },
    });

    if (!question) {
      return NextResponse.json({ error: 'Question not found' }, { status: 404 });
    }

    const optionId =
      typeof body.option_id === 'string' && isUuid(body.option_id) ? body.option_id : null;
    const selectedOption =
      typeof body.selected_option === 'string' ? body.selected_option : null;
    const codeText = typeof body.code_text === 'string' ? body.code_text : null;
    const languageCode = typeof body.language_code === 'string' ? body.language_code : null;

    let isCorrect = false;
    let scoreAwarded = 0;

    if (optionId) {
      const matchedOpt = question.event_question_options.find((o) => o.id === optionId);
      if (matchedOpt?.is_correct) {
        isCorrect = true;
        scoreAwarded = question.marks;
      }
    }

    const responseRecord = await prisma.event_user_responses.upsert({
      where: {
        event_id_question_id_user_id: {
          event_id: event.id,
          question_id: question.id,
          user_id: session.userId,
        },
      },
      create: {
        event_id: event.id,
        question_id: question.id,
        user_id: session.userId,
        option_id: optionId,
        selected_option: selectedOption,
        code_text: codeText,
        language_code: languageCode,
        is_correct: isCorrect,
        score_awarded: scoreAwarded,
      },
      update: {
        option_id: optionId,
        selected_option: selectedOption,
        code_text: codeText,
        language_code: languageCode,
        is_correct: isCorrect,
        score_awarded: scoreAwarded,
        submitted_at: new Date(),
      },
    });

    return NextResponse.json({ success: true, response: responseRecord }, { status: 200 });
  } catch (err) {
    console.error(`[POST /api/events/${id}/questions/${questionId}/respond] Error:`, err);
    return NextResponse.json({ error: 'Failed to save response' }, { status: 500 });
  }
}
