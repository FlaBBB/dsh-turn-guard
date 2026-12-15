/**
 * dsh-turn-guard — completion discipline for DeepSeek Harness.
 *
 * ## The two gaps this closes
 *
 * A turn in `dsh-agent-loop` ends the moment a step produces no tool call
 * (`turn()`'s `if (turnEnds && this.inbox.nextStep.length === 0) break`), and the
 * only veto point, the `agent/turn-stopping` gate, has no listener in
 * `dsh-base`. So "the model stopped" and "the work is done" are the same event,
 * and a model that stops with half the request open is not overruled by anything.
 * oh-my-pi answers this with `todo-tracker.checkCompletion()`: refuse the
 * terminal turn while the agent's own todo list still has open rows, bounded by
 * `todo.remindersMax`. This plugin is that gate for DSH, built on the documented
 * reflection the event's own contract names — "a listener that objects steers
 * (`agent.steer(...)`) and the machine re-reads its inbox".
 *
 * Steering is deliberately *not* touched. `agent.steer()` already delivers the
 * message into the running turn, and the loop re-reads its inbox between steps,
 * so a steer never cancels work in flight. What it must not do is write the
 * plan: oh-my-pi's todo state comes from the model's own tool result
 * (`onTodoResultDetails`), and its only user-text-derived injection is a hidden
 * `role: custom` nudge that asks the model to call the tool. A plan row the
 * user never wrote and the model never agreed to is a lie in the ledger, so this
 * plugin folds `todo/write` and nothing else.
 *
 * ## What it does not do
 *
 * No private state: every listener is a documented `agent/*` or `session/event`
 * event, every injection is a `user/message` with a producer-declared source
 * kind, and the plan is folded from the durable log. Unloading the plugin
 * removes the prompt section and every listener with the effect scope.
 *
 * @module dsh-turn-guard
 */

import z from '@deepseek-ai/schemastery'
import { isAwaitingUserAnswer } from './src/awaiting.js'
import { CONTRACT_ORDER, CONTRACT_SECTION, contractText } from './src/contract.js'
import { TodoLedger } from './src/ledger.js'
import { budgetNoticeMessage, todoReminderMessage } from './src/messages.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'turn-guard'

/** The prompt registry this plugin contributes its contract section to. */
export const inject = ['systemPrompt']

/** Defaults, also used when the plugin is applied without loader validation. */
export const DEFAULTS = Object.freeze({
  contract: true,
  reminders: true,
  remindersMax: 3,
  respectQuestions: true,
  respectJobs: true,
  respectPlanMode: true,
  stepBudget: 0,
  stepWrapUpAt: 0,
})

/** Loader configuration. */
export const Config = z.object({
  /** Register the delivery-contract prompt section. */
  contract: z.boolean().default(true),
  /** Hold an ending turn open while the plan has open rows. */
  reminders: z.boolean().default(true),
  /** Reminders per plan state before the gate lets the turn end. */
  remindersMax: z.natural().min(1).default(3),
  /** Stay silent when the assistant's last line is addressed to the user. */
  respectQuestions: z.boolean().default(true),
  /**
   * Stay silent while a background job owned by the session is running.
   * A settled job re-engages the agent by itself — `dsh-tool-jobs` defaults to
   * `completionDelivery: 'wakeup'` and calls `followup`/`inject` on the owner —
   * so a reminder now is noise on top of a wake that is already coming.
   */
  respectJobs: z.boolean().default(true),
  /**
   * Stay silent while plan mode is in force. Plan mode produces a plan for
   * review and ends the turn by design, so a completion reminder there would
   * demand execution the mode forbids.
   */
  respectPlanMode: z.boolean().default(true),
  /** Hard step limit per turn; `0` disables (the stock composition has no budget). */
  stepBudget: z.natural().default(0),
  /** Step that receives the wrap-up notice; `0` disables. Must stay below `stepBudget`. */
  stepWrapUpAt: z.natural().default(0),
})

/**
 * Whether a background job owned by this session is still running.
 *
 * Optional by design: `jobs` is read through `ctx.get`, which resolves a
 * service without declaring it in `inject`, so a composition without the job
 * registry is unaffected. Any failure reads as "no job", because the cost of a
 * redundant reminder is lower than the cost of never reminding.
 *
 * @param ctx - plugin context.
 * @param session - the agent's session.
 * @returns true when a job of this session is `running` or `stopping`.
 */
function hasPendingJob(ctx, session) {
  try {
    const jobs = typeof ctx.get === 'function' ? ctx.get('jobs') : undefined
    if (jobs === undefined || typeof jobs.list !== 'function') return false
    const views = jobs.list(session?.id)
    if (!Array.isArray(views)) return false
    return views.some(view => view?.status === 'running' || view?.status === 'stopping')
  } catch {
    return false
  }
}

/**
 * Describe a thrown value without assuming it is an Error.
 * @param error - the thrown value.
 * @returns a log-safe message.
 */
function reason(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Install the contract section, the turn gate, and the optional step budget on
 * this context.
 * @param ctx - registrant context carrying `systemPrompt` and the event registry.
 * @param config - deployment configuration; omitted fields fall back to {@link DEFAULTS}.
 */
export function apply(ctx, config = {}) {
  const settings = { ...DEFAULTS, ...config }

  if (settings.stepBudget > 0 && settings.stepWrapUpAt >= settings.stepBudget) {
    throw new Error(
      `turn-guard: stepWrapUpAt (${settings.stepWrapUpAt}) must be below stepBudget (${settings.stepBudget})`,
    )
  }

  /** Session → folded plan. */
  const ledgers = new WeakMap()
  /** Session → reminder bookkeeping. */
  const gates = new WeakMap()

  /**
   * The plan for one session, created on first use.
   * @param session - the owning session.
   * @returns its ledger.
   */
  const ledgerFor = session => {
    let ledger = ledgers.get(session)
    if (ledger === undefined) {
      ledger = new TodoLedger()
      ledgers.set(session, ledger)
    }
    return ledger
  }

  if (settings.contract) {
    ctx.systemPrompt.section({
      name: CONTRACT_SECTION,
      order: CONTRACT_ORDER,
      text: contractText(),
      // The text is literal: a deployment locale must not be able to make
      // prompt assembly throw on a brace pair it did not mean as a variable.
      interpolate: false,
    })
  }

  // ── The plan: fold the model's own snapshots, ignoring turn boundaries ──────
  ctx.on('session/event', (session, event) => {
    try {
      switch (event.type) {
        case 'todo/write':
          ledgerFor(session).write(event.data?.todos)
          break
        case 'assistant/message':
          ledgerFor(session).noteAssistant(event.data?.message)
          break
        case 'user/message':
          // A fresh human request starts a fresh reminder budget; the plan
          // itself survives, because unfinished work does not become finished.
          if (event.data?.source?.kind === 'user') gates.delete(session)
          break
        case 'plan/mode':
          // Plan mode is refining a plan for review, not executing it: the same
          // reason oh-my-pi's `checkCompletion` returns early when
          // `planModeEnabled()`. Folded from the log, so a resume restores it.
          ledgerFor(session).notePlanMode(event.data?.active)
          break
        default:
          break
      }
    } catch (error) {
      ctx.logger?.warn?.(`turn-guard: could not fold ${event?.type}: ${reason(error)}`)
    }
  })

  // ── The gate: an ending turn with open work is not an ending turn ───────────
  if (settings.reminders) {
    ctx.on('agent/turn-stopping', ({ agent, signal }) => {
      if (signal?.aborted) return
      // Serial dispatch: a throw here closes the turn as an error, so this
      // listener never propagates one.
      try {
        if (typeof agent?.steer !== 'function') return
        const session = agent.session
        const plan = ledgers.get(session)
        if (plan === undefined) return

        const open = plan.open()
        if (open.length === 0) {
          gates.delete(session)
          return
        }
        if (settings.respectPlanMode && plan.planModeActive) return
        if (settings.respectQuestions && isAwaitingUserAnswer(plan.lastAssistantText)) return
        // Same guard as oh-my-pi's `hasPendingAsyncWake`: a job that will wake
        // the loop makes this reminder redundant.
        if (settings.respectJobs && hasPendingJob(ctx, session)) return

        const gate = gates.get(session) ?? { attempts: 0, signature: '' }
        gates.set(session, gate)
        if (gate.attempts >= settings.remindersMax) return

        // No progress since the last reminder: stay silent instead of nagging
        // on an unchanged plan (the same rule as oh-my-pi's
        // `reminderAwaitingProgress`).
        const signature = plan.signature()
        if (gate.signature === signature) return

        gate.attempts += 1
        gate.signature = signature
        agent.steer(
          todoReminderMessage({ open, attempt: gate.attempts, max: settings.remindersMax }),
        )
        ctx.logger?.debug?.(
          `turn-guard: reminded agent "${agent.id}" (${gate.attempts}/${settings.remindersMax}) ` +
            `about ${open.length} open todo item(s)`,
        )
      } catch (error) {
        ctx.logger?.warn?.(`turn-guard: turn gate failed: ${reason(error)}`)
      }
    })
  }

  // ── Optional budget: the stock composition has none ────────────────────────
  if (settings.stepBudget > 0 || settings.stepWrapUpAt > 0) {
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      try {
        if (settings.stepWrapUpAt > 0 && payload.step === settings.stepWrapUpAt) {
          return {
            ...decision,
            messages: [
              ...decision.messages,
              budgetNoticeMessage({ step: payload.step, budget: settings.stepBudget }),
            ],
          }
        }
        if (settings.stepBudget > 0 && payload.step >= settings.stepBudget) {
          ctx.logger?.warn?.(
            `turn-guard: agent "${payload.agent?.id}" hit its ${settings.stepBudget}-step budget at turn ${payload.turn}`,
          )
          return { kind: 'reject' }
        }
      } catch (error) {
        ctx.logger?.warn?.(`turn-guard: step budget failed: ${reason(error)}`)
      }
      return decision
    })
  }
}
