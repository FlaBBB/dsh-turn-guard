/**
 * "Is the assistant waiting for the user?" — the one condition that must
 * suppress a completion reminder.
 *
 * A turn gate that fires on every stop would fight a genuine question: the agent
 * asks, the gate reminds, the agent re-answers, forever. The heuristic is ported
 * from oh-my-pi (`packages/coding-agent/src/session/todo-tracker.ts`,
 * `isAwaitingUserAnswer`): only the last line is considered, and a trailing
 * question mark is necessary but not sufficient — the line must also open with a
 * question word, address the user directly, carry a `Q:`-style label, or contain
 * non-ASCII text (a non-English conversation is user-directed by construction).
 *
 * One deviation: a bold marker around the label (`**Question:** …`) is unwrapped
 * before the label test, because models habitually emphasize the cue line and the
 * upstream matcher misses it.
 *
 * @module dsh-turn-guard/awaiting
 */

const MARKDOWN_PREFIX = /^(?:>\s*)?(?:(?:[-*+]|\d+[.)])\s+)*/
const PROMPT_LABEL = /^(?:q(?:uestion)?|ask)\s*\d*\s*[:.)-]\s*/i
const QUESTION_OPENER =
  /^(?:what|which|when|where|why|how|who|whom|whose|do|does|did|can|could|would|will|should|is|are|am|may|shall)\b/i
const USER_DIRECTED = /\b(?:you|your|we|our)\b/i
const RESPONSE_CUE =
  /^(?:please\s+)?(?:confirm|reply|choose|pick|decide|advise)\b|^(?:please\s+)?answer\b|^(?:please\s+)?(?:let\s+me\s+know|tell\s+me)\b/i
const NON_ASCII = /[^\x00-\x7F]/
const EMPHASIS = /^(\*\*|__)(.+?)\1\s*/

/**
 * Strip list markers and a `Q:`-style label from one line.
 * @param line - raw line.
 * @returns the bare text and whether a prompt label was present.
 */
function promptLine(line) {
  const withoutMarkdown = line.trim().replace(MARKDOWN_PREFIX, '').replace(EMPHASIS, '$2 ').trim()
  const withoutLabel = withoutMarkdown.replace(PROMPT_LABEL, '').trim()
  return { text: withoutLabel, hadLabel: withoutLabel !== withoutMarkdown }
}

/**
 * Whether the last line of an assistant message is addressed to the user.
 * @param text - the message's text content.
 * @returns true when the gate should stay silent.
 */
export function isAwaitingUserAnswer(text) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (trimmed === '') return false
  const lastLine = trimmed.split(/\r?\n/).at(-1)?.trim()
  if (lastLine === undefined) return false

  const candidate = promptLine(lastLine)
  if (/[?？]\s*$/.test(candidate.text)) {
    if (
      candidate.hadLabel ||
      QUESTION_OPENER.test(candidate.text) ||
      USER_DIRECTED.test(candidate.text) ||
      NON_ASCII.test(candidate.text)
    ) {
      return true
    }
  }

  const cue = candidate.text.replace(/[.!?。！？]+$/, '').trim()
  return RESPONSE_CUE.test(cue)
}
