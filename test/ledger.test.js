import assert from 'node:assert/strict'
import test from 'node:test'
import { isAwaitingUserAnswer } from '../src/awaiting.js'
import { TodoLedger } from '../src/ledger.js'

test('the plan survives turn boundaries', () => {
  const ledger = new TodoLedger()
  ledger.write([{ content: 'write the parser', status: 'in_progress' }])
  // `dsh-tool-todo` resets its projection on turn/start; the fold must not.
  assert.deepEqual(ledger.open().map(todo => todo.content), ['write the parser'])
})

test('plan mode folds from the log and ignores non-boolean noise', () => {
  const ledger = new TodoLedger()
  assert.equal(ledger.planModeActive, false, 'inactive until the log says otherwise')
  ledger.notePlanMode(true)
  assert.equal(ledger.planModeActive, true)
  ledger.notePlanMode('yes')
  assert.equal(ledger.planModeActive, true, 'a non-boolean leaves the state alone')
  ledger.notePlanMode(false)
  assert.equal(ledger.planModeActive, false)
})

test('a fold replaces the whole list and keeps completed rows', () => {
  const ledger = new TodoLedger()
  ledger.write([
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'pending' },
  ])
  ledger.write([
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'completed' },
    { content: 'c', status: 'in_progress' },
  ])
  assert.deepEqual(ledger.snapshot(), [
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'completed' },
    { content: 'c', status: 'in_progress' },
  ])
  assert.deepEqual(ledger.open().map(todo => todo.content), ['c'])
})

test('rows are normalized and unknown statuses degrade to pending', () => {
  const ledger = new TodoLedger()
  ledger.write([
    { content: '  spaced\n\tout  ', status: 'weird' },
    { content: '   ', status: 'pending' },
    null,
    'not an object',
  ])
  assert.deepEqual(ledger.snapshot(), [{ content: 'spaced out', status: 'pending' }])
})

test('signature tracks content and status, not row count alone', () => {
  const ledger = new TodoLedger()
  ledger.write([{ content: 'a', status: 'pending' }])
  const before = ledger.signature()
  ledger.write([{ content: 'a', status: 'completed' }])
  assert.notEqual(ledger.signature(), before)
})

test('the ledger has no mutator beyond the tool snapshot', () => {
  const ledger = new TodoLedger()
  ledger.write([{ content: 'a', status: 'pending' }])
  // The plan is the model's: a caller cannot add, remove, or edit a row.
  assert.equal(typeof ledger.append, 'undefined')
  assert.deepEqual(
    ledger.snapshot().map(todo => todo.content),
    ['a'],
  )
})

test('assistant text is captured for the awaiting-answer check', () => {
  const ledger = new TodoLedger()
  ledger.noteAssistant({
    content: [
      { type: 'text', text: 'first' },
      { type: 'tool-call', name: 'bash' },
      { type: 'text', text: 'second' },
    ],
  })
  assert.equal(ledger.lastAssistantText, 'first\nsecond')
})

test('prose that is not a question does not suppress the reminder', () => {
  assert.equal(isAwaitingUserAnswer('Everything is done.'), false)
  assert.equal(isAwaitingUserAnswer('The build is green.'), false)
  assert.equal(isAwaitingUserAnswer(''), false)
  assert.equal(isAwaitingUserAnswer(undefined), false)
})

test('a question addressed to the user suppresses the reminder', () => {
  assert.equal(isAwaitingUserAnswer('Which file should I change?'), true)
  assert.equal(isAwaitingUserAnswer('Do you want option A?'), true)
  // Plain ASCII in another language carries no marker the heuristic can read;
  // the gate then fires, which is the failure direction this plugin wants.
  assert.equal(isAwaitingUserAnswer('Mana yang kamu mau saya kerjakan lebih dulu?'), false)
  assert.equal(isAwaitingUserAnswer('¿Qué archivo debo cambiar?'), true)
  assert.equal(isAwaitingUserAnswer('- **Question:** pick a branch?'), true)
  assert.equal(isAwaitingUserAnswer('Q: ship it?'), true)
})

test('a response cue suppresses the reminder even without a question mark', () => {
  assert.equal(isAwaitingUserAnswer('Please confirm the layout.'), true)
  assert.equal(isAwaitingUserAnswer('Let me know how it goes'), true)
})
