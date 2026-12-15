import assert from 'node:assert/strict'
import test from 'node:test'
import { CONTRACT_ORDER, CONTRACT_SECTION } from '../src/contract.js'
import { createWorld, liveSignal, textOf } from './world.js'

/** A plan with one open row, folded into the session's ledger. */
function planWithOpenWork(session) {
  session.append('todo/write', {
    todos: [
      { content: 'wire the counter', status: 'in_progress' },
      { content: 'regenerate the pdf', status: 'pending' },
    ],
  })
}

test('the contract section lands before the deployment persona suffix', () => {
  const world = createWorld({})
  assert.equal(world.sections.length, 1)
  const [section] = world.sections
  assert.equal(section.name, CONTRACT_SECTION)
  assert.equal(section.order, CONTRACT_ORDER)
  assert.equal(section.interpolate, false)
  assert.match(section.text, /Never yield while\s+actionable work remains/)
  assert.equal(section.complete, undefined)
})

test('turning the contract off registers no section', () => {
  const world = createWorld({ contract: false })
  assert.equal(world.sections.length, 0)
})

test('a stop with open work steers exactly one reminder', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })

  assert.equal(agent.steered.length, 1)
  const [reminder] = agent.steered
  assert.equal(reminder.role, 'user')
  assert.equal(reminder.source.kind, 'turn-guard')
  assert.equal(reminder.source.attempt, 1)
  assert.match(textOf(reminder), /2 incomplete todo item\(s\)/)
  assert.match(textOf(reminder), /wire the counter/)
  assert.match(textOf(reminder), /Reminder 1\/3/)
})

test('an unchanged plan is not nagged twice', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })

  assert.equal(agent.steered.length, 1)
})

test('progress buys another reminder, up to the cap', async () => {
  const world = createWorld({ remindersMax: 2 })
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  session.append('todo/write', {
    todos: [
      { content: 'wire the counter', status: 'completed' },
      { content: 'regenerate the pdf', status: 'in_progress' },
    ],
  })
  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  session.append('todo/write', {
    todos: [
      { content: 'wire the counter', status: 'completed' },
      { content: 'regenerate the pdf', status: 'pending' },
    ],
  })
  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })

  assert.equal(agent.steered.length, 2)
  assert.equal(agent.steered[1].source.attempt, 2)
})

test('a completed plan closes the gate and resets the budget', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)
  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 1)

  session.append('todo/write', {
    todos: [
      { content: 'wire the counter', status: 'completed' },
      { content: 'regenerate the pdf', status: 'completed' },
    ],
  })
  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 1)

  // A fresh plan after the reset gets a fresh first reminder.
  planWithOpenWork(session)
  await world.emit('agent/turn-stopping', { agent, turn: 2, signal: liveSignal() })
  assert.equal(agent.steered.length, 2)
  assert.equal(agent.steered[1].source.attempt, 1)
})

test('no plan means no gate: the plugin never invents work', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 0)
})

test('a question to the user suppresses the reminder', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)
  session.append('assistant/message', {
    turn: 1,
    step: 2,
    message: { content: [{ type: 'text', text: 'Which file should I change?' }] },
    stream: [],
  })

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 0)
})

test('a running background job suppresses the reminder, because its wake is coming', async () => {
  const views = [{ status: 'running', id: 'job-1' }]
  const world = createWorld({}, { jobs: { list: () => views } })
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 0)

  // The same plan, once the job settles, earns its reminder again.
  views[0].status = 'completed'
  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 1)
})

test('stop-pending jobs also hold the gate quiet', async () => {
  const world = createWorld({}, { jobs: { list: () => [{ status: 'stopping' }] } })
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 0)
})

test('respectJobs can be turned off, and a missing registry stays quiet-free', async () => {
  const off = createWorld({ respectJobs: false }, { jobs: { list: () => [{ status: 'running' }] } })
  const offSession = off.createSession()
  const offAgent = off.createAgent(offSession)
  planWithOpenWork(offSession)
  await off.emit('agent/turn-stopping', { agent: offAgent, turn: 1, signal: liveSignal() })
  assert.equal(offAgent.steered.length, 1)

  // No jobs service at all: the gate behaves as before.
  const bare = createWorld({})
  const bareSession = bare.createSession()
  const bareAgent = bare.createAgent(bareSession)
  planWithOpenWork(bareSession)
  await bare.emit('agent/turn-stopping', { agent: bareAgent, turn: 1, signal: liveSignal() })
  assert.equal(bareAgent.steered.length, 1)
})

test('an ASCII foreign-language question is not detected, so the gate fires', async () => {
  // Documented gap, and the safe failure direction: a redundant reminder is
  // capped, while a missed one lets the premature stop through.
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)
  session.append('assistant/message', {
    turn: 1,
    step: 2,
    message: { content: [{ type: 'text', text: 'Mana yang kamu mau saya kerjakan lebih dulu?' }] },
    stream: [],
  })

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 1)
})

test('respectQuestions: false keeps the gate armed', async () => {
  const world = createWorld({ respectQuestions: false })
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)
  session.append('assistant/message', {
    turn: 1,
    step: 2,
    message: { content: [{ type: 'text', text: 'Which file should I change?' }] },
    stream: [],
  })

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: liveSignal() })
  assert.equal(agent.steered.length, 1)
})

test('an aborted turn is never steered', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)
  const aborted = new AbortController()
  aborted.abort()

  await world.emit('agent/turn-stopping', { agent, turn: 1, signal: aborted.signal })
  assert.equal(agent.steered.length, 0)
})

test('a steer joins the existing plan as a pending row', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)

  await world.emit('agent/inbox/inserted', {
    agent,
    message: { content: [{ type: 'text', text: 'also fix the page header numbering' }], source: { kind: 'user' } },
  })

  const last = session.appended.at(-1)
  assert.equal(last.type, 'todo/write')
  assert.deepEqual(
    last.data.todos.map(todo => todo.content),
    ['wire the counter', 'regenerate the pdf', 'also fix the page header numbering'],
  )
  assert.equal(last.data.todos.at(-1).status, 'pending')
})

test('the message that opens a turn is not folded into the plan', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session, { status: 'idle' })
  planWithOpenWork(session)
  const before = session.appended.length

  await world.emit('agent/inbox/inserted', {
    agent,
    message: { content: [{ type: 'text', text: 'do the whole thing' }], source: { kind: 'user' } },
  })

  assert.equal(session.appended.length, before)
})

test('plugin context and goal rounds are not folded into the plan', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)
  const before = session.appended.length

  for (const source of [{ kind: 'goal', goalId: 'g', revision: 1, round: 1 }, { kind: 'runtime-context' }, { kind: 'turn-guard' }]) {
    await world.emit('agent/inbox/inserted', {
      agent,
      message: { content: [{ type: 'text', text: 'injected' }], source },
    })
  }

  assert.equal(session.appended.length, before)
})

test('steering without a plan leaves the session alone', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  const before = session.appended.length

  await world.emit('agent/inbox/inserted', {
    agent,
    message: { content: [{ type: 'text', text: 'new instruction' }], source: { kind: 'user' } },
  })

  assert.equal(session.appended.length, before)
})

test('a steered row is capped to one line of the message', async () => {
  const world = createWorld({})
  const session = world.createSession()
  const agent = world.createAgent(session)
  planWithOpenWork(session)

  await world.emit('agent/inbox/inserted', {
    agent,
    message: {
      content: [{ type: 'text', text: `\n\n${'x'.repeat(300)}\nsecond line` }],
      source: { kind: 'user' },
    },
  })

  const added = session.appended.at(-1).data.todos.at(-1).content
  assert.equal(added.endsWith('…'), true)
  assert.equal(added.includes('second line'), false)
  assert.ok(added.length <= 120)
})

test('the step budget is off by default', () => {
  const world = createWorld({})
  assert.equal(world.listenerCount('agent/pre-step'), 0)
})

test('the wrap-up notice is admitted once, and the hard limit rejects', async () => {
  const world = createWorld({ stepBudget: 4, stepWrapUpAt: 3 })
  const session = world.createSession()
  const agent = world.createAgent(session)
  const next = async () => ({ kind: 'enter', messages: [] })

  const wrap = await world.emit(
    'agent/pre-step',
    { agent, turn: 1, step: 3, messages: [], signal: liveSignal(), modelSelection: {} },
    next,
  )
  assert.equal(wrap.kind, 'enter')
  assert.equal(wrap.messages.length, 1)
  assert.equal(wrap.messages[0].source.reason, 'budget')

  const mid = await world.emit(
    'agent/pre-step',
    { agent, turn: 1, step: 2, messages: [], signal: liveSignal(), modelSelection: {} },
    next,
  )
  assert.deepEqual(mid, { kind: 'enter', messages: [] })

  const hard = await world.emit(
    'agent/pre-step',
    { agent, turn: 1, step: 4, messages: [], signal: liveSignal(), modelSelection: {} },
    next,
  )
  assert.deepEqual(hard, { kind: 'reject' })
})

test('a downstream rejection is preserved', async () => {
  const world = createWorld({ stepBudget: 4, stepWrapUpAt: 3 })
  const session = world.createSession()
  const agent = world.createAgent(session)
  const rejected = async () => ({ kind: 'reject' })

  const decision = await world.emit(
    'agent/pre-step',
    { agent, turn: 1, step: 3, messages: [], signal: liveSignal(), modelSelection: {} },
    rejected,
  )
  assert.deepEqual(decision, { kind: 'reject' })
})

test('a wrap-up above the hard limit fails at load', () => {
  assert.throws(() => createWorld({ stepBudget: 3, stepWrapUpAt: 3 }), /must be below stepBudget/)
})
