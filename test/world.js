/**
 * A root-context stand-in: records listener and section registrations, and
 * delivers events the way `dsh-scope` dispatch does (every handler, then the
 * last return value for waterfall callers).
 *
 * @module test/world
 */

import { apply } from '../index.js'

/**
 * @param {object} [config] - plugin configuration.
 * @param {object} [services] - optional services resolvable through `ctx.get`.
 * @returns a small world: registrations, an emitter, and message factories.
 */
export function createWorld(config, services = {}) {
  /** @type {Map<string, Function[]>} */
  const listeners = new Map()
  const sections = []
  const warnings = []

  const ctx = {
    logger: {
      debug() {},
      info() {},
      warn(message) {
        warnings.push(String(message))
      },
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {}
    },
    systemPrompt: {
      section(section) {
        sections.push(section)
        return () => {}
      },
    },
    // Cordis resolves a service without an `inject` declaration through this
    // accessor; an absent service reads as undefined, as it does in production.
    get(name) {
      return services[name]
    },
  }

  apply(ctx, config)

  /**
   * Deliver one event to every registered listener.
   * @param event - event name.
   * @param args - listener arguments.
   * @returns the last listener's value, awaited.
   */
  const emit = (event, ...args) =>
    Promise.all((listeners.get(event) ?? []).map(listener => listener(...args))).then(values => values.at(-1))

  /**
   * A session whose `append` re-enters the event registry, as the real one does.
   * @returns the fake session.
   */
  const createSession = () => {
    /** @type {{type: string, data: any}[]} */
    const appended = []
    const session = {
      appended,
      append(type, data) {
        appended.push({ type, data })
        emit('session/event', session, { type, data })
      },
    }
    return session
  }

  /**
   * @param session - the agent's session.
   * @param [options] - status and id overrides.
   * @returns the fake agent.
   */
  const createAgent = (session, options = {}) => {
    /** @type {any[]} */
    const steered = []
    return {
      id: options.id ?? 'agent-1',
      session,
      status: options.status ?? 'running',
      steered,
      steer(message) {
        steered.push(message)
      },
    }
  }

  return {
    sections,
    warnings,
    emit,
    createSession,
    createAgent,
    listenerCount: event => (listeners.get(event) ?? []).length,
  }
}

/** A live, un-aborted turn signal. */
export const liveSignal = () => new AbortController().signal

/**
 * Flatten a message's text blocks.
 * @param message - any message.
 * @returns the joined text.
 */
export const textOf = message =>
  message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
