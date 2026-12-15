import type { UserMessage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * A completion reminder or budget notice injected by `dsh-turn-guard`.
     * `MessageSourceMap` is merge-extensible by design: each producer declares
     * its own kind, and consumers fall through kinds they do not know.
     */
    'turn-guard': {
      readonly kind: 'turn-guard'
      readonly reason: 'todo' | 'budget'
      readonly attempt?: number
      readonly maxAttempts?: number
      readonly step?: number
      readonly budget?: number
    }
  }
}

/** Cordis plugin name used by loader diagnostics. */
export declare const name: 'turn-guard'

/** Services this plugin requires before it loads. */
export declare const inject: readonly ['systemPrompt']

/** Loader configuration. */
export interface GuardConfig {
  /** Register the delivery-contract prompt section. Default `true`. */
  contract?: boolean
  /** Hold an ending turn open while the plan has open rows. Default `true`. */
  reminders?: boolean
  /** Reminders per plan state before the gate lets the turn end. Default `3`. */
  remindersMax?: number
  /** Stay silent when the assistant's last line is addressed to the user. Default `true`. */
  respectQuestions?: boolean
  /** Stay silent while plan mode is in force. Default `true`. */
  respectPlanMode?: boolean
  /** Hard step limit per turn; `0` disables. Default `0`. */
  stepBudget?: number
  /** Step that receives the wrap-up notice; `0` disables. Default `0`. */
  stepWrapUpAt?: number
}

/** Defaults applied for every omitted {@link GuardConfig} field. */
export declare const DEFAULTS: Readonly<Required<GuardConfig>>

/** Loader schema for {@link GuardConfig}. */
export declare const Config: unknown

/**
 * Install the contract section, the turn gate, the steer-to-plan fold, and the
 * optional step budget on this context.
 * @param ctx - registrant context carrying `systemPrompt` and the event registry.
 * @param config - deployment configuration.
 */
export declare function apply(ctx: unknown, config?: GuardConfig): void

export type { UserMessage }
