# dsh-turn-guard

Completion discipline for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): a delivery
contract in the system prompt and a turn gate over the agent's own todo list.

The plan is the model's. This plugin reads `todo/write` and never writes it: a row the user never typed and the
model never agreed to is a lie in the ledger, and every row here is a claim about work someone intends to do.

Stock DSH lets a turn end the moment the model stops calling tools, so "the model stopped" and "the work is
done" are the same event. A model that stops with half the request open is not contradicted by anything: not
the prompt, not `todo_write`, not the loop. This plugin closes that gap with the same shape oh-my-pi uses
(`todo-tracker.checkCompletion`): refuse the terminal turn while the agent's own plan still has open rows,
bounded by a reminder cap, and say so in the agent's own voice.

## The measured gaps

| # | Gap | Evidence |
|---|---|---|
| 1 | A turn ends when a step produces no tool call. | `dsh-agent-loop/lib/index.js` — `turn()`: `if (turnEnds && this.inbox.nextStep.length === 0) break` |
| 2 | The only veto point, `agent/turn-stopping`, is declared but **nothing in `dsh-base` listens to it**. | `dsh-agent/lib/types/runtime-types.d.ts`: *"a listener that objects steers (`agent.steer(...)`) and the machine re-reads its inbox"* |
| 3 | `todo_write` stores a list; nothing reads it at the end of a turn. | `dsh-tool-todo/lib/index.js` registers a tool and a projection and nothing else |
| 4 | The stock system prompt is one line of identity plus per-tool docs: no rule about when work is finished, what "verified" means, or that a phase is not a stop. | `dsh-system-prompt/lib/index.js` (`HARNESS_IDENTITY`) and `dsh-base/cordis.patch.yml` (`personaPrefix: ''`) |
| 5 | `cancel()` discards both pending lists unless `keepInbox` is passed. | `dsh-agent-loop/lib/index.js` — `cancel()` clears the inbox first |

This plugin fixes 1–4 and leaves the rest alone. It does **not** touch 5: `agent/inbox/discarded` is emitted for an interrupt *and* for a
user dequeuing a message, so re-appending from that event would resurrect messages a person deliberately
removed.

## What it installs

| Part | Hook | Effect |
|---|---|---|
| Delivery contract | `ctx.systemPrompt.section({ order: 10150 })` | One prompt section after all tool guidance and before the deployment persona suffix: read before you edit, keep the plan true, verification is part of the task, done means end to end, no stubs or deferrals, report only observed results. |
| Turn gate | `agent/turn-stopping` → `agent.steer(msg)` | An ending turn with open todo rows gets one reminder naming them, then the inbox is re-read and the turn continues. |
| Step budget (opt-in) | `agent/pre-step` | A wrap-up notice at the configured step, then `reject` at the hard limit. Off by default: stock DSH has no budget, and bounding work is not this plugin's job. |

```mermaid
flowchart LR
  A[step ends<br/>no tool call] --> B{agent/turn-stopping}
  B --> C{open todos?<br/>under the cap?<br/>progress since last?}
  C -- yes --> D[agent.steer reminder]
  D --> E[loop re-reads nextStep]
  E --> F[another step, same turn]
  C -- no --> G[turn closes]
```

## Install

```sh
git clone https://github.com/FlaBBB/dsh-turn-guard ~/dev/dsh-turn-guard
~/dev/dsh-turn-guard/install.sh --profile desktop
```

`install.sh` links the checkout into the profile's module root as `dsh-turn-guard` and appends one
marker-guarded block to `$DSH_HOME/profiles/<profile>/cordis.patch.yml`:

```yaml
- insert:
    - id: turn-guard
      name: dsh-turn-guard
      config:
        remindersMax: 3
```

It also declares `"dsh-turn-guard": "link:<this checkout>"` in the profile's `package.json`. That is not
decoration: the desktop application's patch-entry preflight refuses an inserted row whose package is not a
**declared dependency** of the profile, failing the whole boot with

```text
PATCH_LAYER_ENTRY_UNRESOLVED: {"entries":[{"declared":false,"id":"turn-guard","name":"dsh-turn-guard"}]}
```

A symlink in `node_modules` alone is enough for the CLI surfaces and not for the app. `uninstall.sh` removes
both the declaration and the link.

A template profile ships `[]` as its whole patch document, so the script drops that empty array before
appending — a list appended after `[]` is a second YAML document, which the loader rejects with *"end of the
stream or a document separator is expected"*. It then validates the result and prints what it did.
`./uninstall.sh --profile desktop` reverses every step. Restart dsh to load the plugin.

Using the whole setup rather than this plugin alone?
[dsh-dotfiles](https://github.com/FlaBBB/dsh-dotfiles) installs this plugin together with the profile
compositions that reference it.

## Verify it is live

A one-shot task that is told to stop early is the cheapest proof. Write the plan, then stop:

```sh
dsh --profile headless --patch ./smoke.yml --json \
  'Call todo_write with three pending todos: alpha, beta, gamma. Then reply "stopped early" and end your turn.'
```

The event stream shows an extra `step_start` after the reply. The durable log is the strict evidence:

```sh
zstd -dc ~/.dsh/sessions/--home-<you>-<cwd>--/<session-id>/session.v4.jsonl.zstd |
  jq -c 'select(.type=="user/message") | {kind: .data.source.kind, reason: .data.source.reason}'
# {"kind":"turn-guard","reason":"todo"}
```

And the contract is in the request:

```sh
... | jq -r 'select(.type=="system/message") | .data.message.content[0].text' | grep -A2 'Working contract'
```

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `contract` | `true` | Register the delivery-contract prompt section. |
| `reminders` | `true` | Hold an ending turn open while the plan has open rows. |
| `remindersMax` | `3` | Reminders per distinct plan state before the gate lets the turn end. |
| `respectQuestions` | `true` | Stay silent when the assistant's last line is addressed to the user. |
| `respectJobs` | `true` | Stay silent while a background job owned by the session runs: `dsh-tool-jobs` defaults to `completionDelivery: 'wakeup'`, so the settled job re-engages the agent by itself. |
| `respectPlanMode` | `true` | Stay silent while plan mode is in force. Plan mode produces a plan for review and ends the turn by design, so a completion reminder there would demand execution the mode forbids. Folded from `plan/mode`, which is how `dsh-plan-mode` logs it. |
| `stepBudget` | `0` | Hard step limit per turn; `0` disables. |
| `stepWrapUpAt` | `0` | Step that receives the wrap-up notice; `0` disables. Must stay below `stepBudget`. |

Failures are loud: a `stepWrapUpAt` at or above `stepBudget` throws at load instead of silently meaning
something else.

## Steering is not a todo writer

`agent.steer()` already does the right thing at the transport level: the message is spliced into
`inbox.next-step`, the running turn is not cancelled, and the loop re-reads the inbox between steps. The plan is
a different matter, and oh-my-pi keeps it that way:

| | oh-my-pi | this plugin |
|---|---|---|
| Where todo rows come from | the model's `todo` tool result (`onTodoResultDetails`) | `todo/write` session events only |
| What a user message may inject | a hidden `role: custom` prelude that asks the model to call the tool (`createEagerTodoPrelude`, first turn only) | the delivery contract's rule to keep the plan true |
| Does steering write the plan | no | no |

An earlier revision appended each human steer to the plan as a raw pending row. It looked wrong because it was
wrong: the text of a request is not a task the model agreed to, and the row survived until the model's next
`todo_write` replaced the whole list. The gate never needed it — a steer arrives as a `user/message`, which is
already the plugin's cue to hand out a fresh reminder budget, so the plan stays the model's and the gate can
still speak after it.

## How the gate decides

1. The plan is folded from `todo/write` session events, **not** read from the `todos` projection. The
   projection returns `null` on every `turn/start`, so it is turn-scoped while the work is not; a turn ends
   whenever the model stops, and the next user message opens a new one. Folding the durable log keeps the plan
   for the life of the session.
2. No plan, or every row `completed` → the turn closes and the reminder budget resets. The plugin never invents
   work the model did not plan.
3. `respectQuestions` and the last assistant line: a trailing `?` must also open with a question word, address
   the user, carry a `Q:`-style label, or contain non-ASCII text — otherwise it is a self-check the agent can
   answer by running the step it already planned.
4. One reminder per distinct plan state. If the model stops again with an unchanged plan, the gate stays silent
   rather than nagging; a change (a row completed, a row added) buys the next reminder. `remindersMax` caps the
   total.
5. `respectPlanMode` mirrors oh-my-pi's `checkCompletion` early return on `planModeEnabled()`: the plan is
   being written for review, not executed, so "you stopped with open todos" is the wrong contract while the mode
   is on. The flag is folded from `plan/mode` session events, so a resume restores it without depending on
   `dsh-plan-mode` being composed.
6. `respectJobs` mirrors oh-my-pi's `hasPendingAsyncWake()`: while a job owned by the session is `running` or
   `stopping`, its completion will wake the loop anyway, so the reminder would be noise on top of a wake that
   is already coming. The registry is read through `ctx.get('jobs')` — no `inject` declaration, so a
   composition without job support is unaffected.

## Limits, stated plainly

- A persona registered with `complete: true` replaces every prompt section, including this one. The `minimal`
  agent preset does that; the gate still runs.
- A resumed session starts with an empty ledger (events are not replayed into the plugin), so the gate is
  inert until the agent writes a plan again. It is a heuristic nudge, not a logged invariant.
- A question written in a language that is plain ASCII (Indonesian, for example) carries no marker the
  heuristic can read, so the gate fires on it. That is the safe direction — a capped reminder costs less than a
  premature stop — and `respectQuestions: false` makes it uniform if you prefer.
- The gate cannot make a weak model capable. It only stops a turn from ending while the model's own plan says
  work remains, which is enough to turn "I stopped and listed what is still broken" into "keep going".

## Development

```sh
# one-time: link the harness packages this plugin imports
mkdir -p node_modules/@deepseek-ai
for p in dsh-llm schemastery cordis dsh-session; do
  ln -sfn "$HOME/.dsh/profiles/desktop/node_modules/@deepseek-ai/$p" "node_modules/@deepseek-ai/$p"
done

node --test test/*.test.js
```

The tests drive the plugin through a root-context stand-in (`test/world.js`) that delivers events the way
`dsh-scope` dispatch does, so every behaviour above is exercised without a model.

## License

MIT — see [LICENSE](../../LICENSE).
