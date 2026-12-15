/**
 * The plan ledger: a pure fold of the model's own `todo/write` snapshots.
 *
 * Why not read the `todos` projection: `dsh-tool-todo`'s unit returns `null` on
 * every `turn/start` event, so the projection is turn-scoped while the work is
 * not. A turn ends whenever the model stops calling tools, and the next user
 * message opens a new turn — reading the projection there would hand the gate an
 * empty plan and let exactly the failure this plugin exists to catch through.
 * Folding `todo/write` and ignoring turn boundaries keeps the plan for as long
 * as the session lives.
 *
 * `todo_write` is whole-list replacement, so a fold is trivial: the last
 * snapshot wins, and completed rows stay in it.
 *
 * @module dsh-turn-guard/ledger
 */

const STATUSES = new Set(['pending', 'in_progress', 'completed'])

/** Longest task line kept. A todo row is a plan line, not a transcript. */
const MAX_CONTENT = 400

function normalizeContent(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CONTENT)
}

/** One session's plan, folded from the durable log. */
export class TodoLedger {
  /** @type {{content: string, status: 'pending'|'in_progress'|'completed'}[]} */
  #todos = []

  /** Last committed assistant text, for the awaiting-answer check. */
  #lastAssistantText = ''

  /** Plan mode as folded from the log; inactive until the log says otherwise. */
  #planModeActive = false

  /**
   * Replace the plan with one `todo/write` snapshot.
   * @param todos - `event.data.todos` as the tool appended it.
   */
  write(todos) {
    if (!Array.isArray(todos)) return
    this.#todos = todos
      .filter(todo => todo !== null && typeof todo === 'object')
      .map(todo => ({
        content: normalizeContent(todo.content),
        status: STATUSES.has(todo.status) ? todo.status : 'pending',
      }))
      .filter(todo => todo.content !== '')
  }

  /**
   * Record the latest assistant text so the gate can tell "stopped" from
   * "asked the user something".
   * @param message - `event.data.message` of an `assistant/message` event.
   */
  noteAssistant(message) {
    const blocks = Array.isArray(message?.content) ? message.content : []
    this.#lastAssistantText = blocks
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
      .trim()
  }

  /** Text of the last assistant message, or `''`. */
  get lastAssistantText() {
    return this.#lastAssistantText
  }

  /**
   * Whether plan mode is in force, folded from `plan/mode`.
   *
   * `dsh-plan-mode` logs the state as a whole-value replace, and its projection
   * restores it on resume and fork; folding the same event gives the gate the
   * same answer without depending on that package being composed.
   * @param active - `event.data.active`, or anything that is not a boolean.
   */
  notePlanMode(active) {
    if (typeof active === 'boolean') this.#planModeActive = active
  }

  /** Whether plan mode is in force. */
  get planModeActive() {
    return this.#planModeActive
  }

  /** Rows that are not `completed`. */
  open() {
    return this.#todos.filter(todo => todo.status !== 'completed')
  }

  /** Detached copy of the whole plan, as the model last wrote it. */
  snapshot() {
    return this.#todos.map(todo => ({ ...todo }))
  }

  /**
   * Identity of the current plan. The gate compares two signatures to decide
   * whether the model made progress since the last reminder; without that it
   * would nag on every stop of an unchanged plan.
   */
  signature() {
    return this.#todos.map(todo => `${todo.status}:${todo.content}`).join('\n')
  }

}
