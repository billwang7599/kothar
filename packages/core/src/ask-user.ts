import * as z from 'zod'
import type { Answers, Question } from './shared.ts'

export const MAX_QUESTIONS = 4
export const MAX_OPTIONS = 6
const MAX_TEXT = 500

const option = z.object({
  label: z.string().trim().min(1).max(120),
  description: z.string().max(MAX_TEXT).optional(),
})

// What ask_user and host.askUser take: Kothar's Question, with header, description and multiSelect optional.
export const QUESTIONS_SCHEMA = z
  .array(
    z.object({
      question: z.string().trim().min(1).max(MAX_TEXT),
      header: z.string().max(40).optional(),
      options: z.array(option).min(2).max(MAX_OPTIONS),
      multiSelect: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(MAX_QUESTIONS)

/** Checks what an agent or extension asks, filling in the optional parts; throws a readable message when it can't. */
export function questionsFrom(input: unknown): Question[] {
  const parsed = QUESTIONS_SCHEMA.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(`Questions: ${issue?.path.join('.') || 'questions'}: ${issue?.message ?? 'not valid'}`)
  }
  const texts = parsed.data.map((q) => q.question)
  if (new Set(texts).size !== texts.length) throw new Error('Questions: each question needs its own text')
  return parsed.data.map((q) => ({
    header: q.header ?? '',
    question: q.question,
    options: q.options.map((o) => ({ label: o.label, description: o.description ?? '' })),
    multiSelect: q.multiSelect === true,
  }))
}

/** The answers as the agent reads them: one line per question, in the order asked. */
export function answersText(questions: Question[], answers: Answers | undefined): string {
  if (!answers) return "The user didn't answer."
  return questions
    .map(({ question }) => {
      const picked = answers[question]?.filter((text) => text.trim()) ?? []
      return `"${question}" = ${picked.length ? picked.join(', ') : '(no answer)'}`
    })
    .join('\n')
}
