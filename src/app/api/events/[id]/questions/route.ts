import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { sanitizePublicQuestions } from '@/lib/publicEvents';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const isUuid = (val: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const decodedId = decodeURIComponent(id).trim();

  try {
    const event = await prisma.events.findFirst({
      where: {
        OR: [
          { slug: { equals: decodedId, mode: 'insensitive' } },
          ...(isUuid(decodedId) ? [{ id: decodedId }] : []),
        ],
      },
      select: {
        id: true,
        submission_config: true,
        event_questions: {
          orderBy: { display_order: 'asc' },
          select: {
            id: true,
            question_type: true,
            title: true,
            question_text: true,
            code_snippet: true,
            difficulty: true,
            marks: true,
            display_order: true,
            input_format: true,
            output_format: true,
            constraints: true,
            sample_io_json: true,
            event_question_options: {
              orderBy: { display_order: 'asc' },
              select: {
                id: true,
                option_text: true,
                display_order: true,
              },
            },
          },
        },
      },
    });

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    if (event.event_questions.length > 0) {
      return NextResponse.json({ questions: event.event_questions }, { status: 200 });
    }

    const subConfig =
      event.submission_config && typeof event.submission_config === 'object'
        ? (event.submission_config as Record<string, unknown>)
        : {};
    const assessmentDetails =
      subConfig.assessment_details && typeof subConfig.assessment_details === 'object'
        ? (subConfig.assessment_details as Record<string, unknown>)
        : {};

    const questions = sanitizePublicQuestions(assessmentDetails.questions);
    return NextResponse.json({ questions }, { status: 200 });
  } catch (err) {
    console.error(`[GET /api/events/${id}/questions] Error:`, err);
    return NextResponse.json({ error: 'Failed to retrieve event questions' }, { status: 500 });
  }
}
