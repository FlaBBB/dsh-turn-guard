/**
 * The two messages this plugin admits into a turn.
 *
 * Both are `user/message`s with a producer-declared `source.kind`, which is the
 * documented way to inject content (`MessageSourceMap` is merge-extensible and
 * "there is no shared catch-all plugin kind"; unknown kinds fall through). The
 * kind matters to consumers: the UI's steering history only attributes
 * `source.kind === 'user'` messages to the human, so a reminder is never rendered
 * as something the user typed.
 *
 * Models are trained on `<system-reminder>` framing and the harness escapes a
 * literal closing tag inside message text, so the wrapper is presentation, not a
 * privilege boundary.
 *
 * @module dsh-turn-guard/messages
 */

import { createUserMessage } from '@deepseek-ai/dsh-llm'

/** Producer kind for every message this plugin injects. */
export const GUARD_SOURCE_KIND = 'turn-guard'

/**
 * @param text - complete message text.
 * @param source - additional source fields.
 * @returns a frozen, identified user message.
 */
function message(text, source) {
  return createUserMessage({ content: [{ type: 'text', text }], source })
}

/**
 * The completion reminder: the agent stopped with its own plan still open.
 *
 * Wording follows the gate's contract, not the user's voice — it states the
 * facts (which rows are open, which attempt this is) and the two legal moves
 * (continue, or mark the row complete), and names the one move that is not legal
 * midway (substituting a new task for an open one).
 *
 * @param options.open - rows that are not complete.
 * @param options.attempt - 1-based reminder number.
 * @param options.max - the configured cap.
 * @returns a ready-to-steer user message.
 */
export function todoReminderMessage({ open, attempt, max }) {
  const list = open.map(todo => `- ${todo.content}`).join('\n')
  return message(
    `<system-reminder>\n` +
      `You stopped with ${open.length} incomplete todo item(s):\n${list}\n\n` +
      `Continue working on these tasks, or mark them complete with todo_write if ` +
      `they are actually finished. The list is your own plan; do not substitute a ` +
      `new task for an open one, and do not hand the work back to the user while a ` +
      `step you can take remains.\n` +
      `(Reminder ${attempt}/${max})\n` +
      `</system-reminder>`,
    { kind: GUARD_SOURCE_KIND, reason: 'todo', attempt, maxAttempts: max },
  )
}

/**
 * The wrap-up notice: the step budget is about to end the turn.
 * @param options.step - the step that triggered it.
 * @param options.budget - the configured hard limit.
 * @returns a ready-to-admit user message.
 */
export function budgetNoticeMessage({ step, budget }) {
  return message(
    `<system-interrupt reason="step_budget">\n` +
      `This turn is at step ${step} of a ${budget}-step budget. Stop starting new ` +
      `work: finish the change in flight, run the check that covers it, and report ` +
      `what is done, what is verified, and what is left.\n` +
      `</system-interrupt>`,
    { kind: GUARD_SOURCE_KIND, reason: 'budget', step, budget },
  )
}
