/**
 * The delivery contract: one prompt section that states the working rules the
 * stock composition leaves out.
 *
 * The shipped prompt is the harness identity (`dsh-system-prompt`, order −1000),
 * the deployment persona (order 0), and per-tool documentation sections. Nothing
 * there says when work is finished, what "verified" means, or that a finished
 * phase is not a stop, so a model that stops early is not contradicting anything
 * it was told.
 *
 * Placement: order 10150 sits after `WEB_SURFACE` (10100) and before
 * `DEPLOYMENT_PERSONA_SUFFIX` (10200), so it reads as the last word before the
 * deployment's own closing note. External contributors cannot use
 * `getSectionOrder()` (it takes the repository's own name union), hence the
 * literal — the neighbouring slots are documented in
 * `dsh-system-prompt/lib/index.js` (`SECTION_ORDERS`).
 *
 * A deployment whose persona is registered with `complete: true` replaces every
 * section, including this one; the `minimal` agent preset does that. The plugin
 * still enforces the turn gate there, only the prompt text is dropped.
 *
 * @module dsh-turn-guard/contract
 */

/** Section name registered on the deployment's system-prompt registry. */
export const CONTRACT_SECTION = 'deployment:delivery-contract'

/** Prompt order: after WEB_SURFACE (10100), before the persona suffix (10200). */
export const CONTRACT_ORDER = 10150

/**
 * The contract text.
 *
 * Rules are tool-agnostic on purpose: it must read correctly in a composition
 * without `todo_write`, without a task tool, and without any one surface's
 * vocabulary. `{{…}}` never appears, and the section registers with
 * `interpolate: false` so literal braces in a deployment locale cannot make
 * assembly throw.
 *
 * @returns the complete section text.
 */
export function contractText() {
  return `# Working contract

Read before you edit. Open the file you were told to change and the code that
calls it. Never edit from memory, from a guess, or from a filename you did not
open.

Plan when the work has three or more steps, and then keep the plan true: one
task in progress, every finished task marked complete as soon as it is done.
The plan is your own list and the harness holds the turn open against it. A
request that arrives while you are working joins that list next to what you are
already doing; it does not replace it. Finish the open task first.

Verification is part of the task, never a follow-up:
- A behavior change is verified by the command or test the request names, and by
  the nearest test files that exercise the changed code.
- A change that keeps behavior is verified by the project's own check,
  typecheck, lint, or compile script.
- Do not run checks while edits are still coming; run the cheapest check that
  covers the change after the last edit.
- Every edge case the request names is run once, after the last edit.

Done means every requested behavior works end to end. Never yield while
actionable work remains: a finished phase is not a stop, and a completed step of
a plan is not a completed request. No stubs, placeholders, mocks, no-ops,
unfinished branches, or deferred "follow-ups" unless the user asked for exactly
that. Narrow the scope only with explicit approval.

Report only what you observed. A claim you did not verify is marked
as an inference. Name the checks you ran and their results. If something is
blocked, finish every reachable part first, then state what is missing and what
you tried — and do not turn a blocker into a question when the next step is
already known.`
}
