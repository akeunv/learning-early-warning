import Anthropic from '@anthropic-ai/sdk';
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/messages/messages.js';
import {
  providerOutputSchema,
  WEEKLY_SUMMARY_PROMPT,
  type WeeklySummaryInput,
} from './weekly-summary-contract.js';

/**
 * 400 characters of English fit in about 100 tokens. The limit also counts the
 * model's thinking, which stays on at low effort, so it leaves room for that.
 */
const MAX_OUTPUT_TOKENS = 1024;

/** One call waits this long at most; the SDK retries a timed-out call. */
const CALL_TIMEOUT_MS = 30_000;

/** SDK retries of a rate limit, overload, timeout or connection error before the call throws. */
const CALL_RETRIES = 2;

/** Tokens that the provider counted for one call. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * What the provider answered for one input. `answered` carries the response
 * text unchecked: the summary job checks it against the contract (ADR 0033).
 */
export type WeeklySummaryResponse =
  | { status: 'answered'; text: string; model: string; usage: TokenUsage }
  | { status: 'refused'; model: string; usage: TokenUsage };

/**
 * Writes the summary of one risk prediction with an LLM (ADR 0031). A failed
 * call throws, so that the job runs again; a refusal is an answer.
 */
export interface WeeklySummaryWriter {
  write(input: WeeklySummaryInput): Promise<WeeklySummaryResponse>;
}

/** The part of the SDK client that the writer calls, so that tests can give a fake. */
export interface MessagesClient {
  messages: {
    create(params: MessageCreateParamsNonStreaming): Promise<Message>;
  };
}

/** A client with the timeout and retries of the summary job. */
export function createAnthropicClient(apiKey: string): Anthropic {
  return new Anthropic({
    apiKey,
    timeout: CALL_TIMEOUT_MS,
    maxRetries: CALL_RETRIES,
  });
}

/** The writer that calls the Anthropic Messages API with structured output. */
export class AnthropicWeeklySummaryWriter implements WeeklySummaryWriter {
  constructor(
    private readonly client: MessagesClient,
    private readonly model: string,
  ) {}

  async write(input: WeeklySummaryInput): Promise<WeeklySummaryResponse> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: WEEKLY_SUMMARY_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify(input) }],
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: providerOutputSchema() },
      },
    });
    const usage: TokenUsage = {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };
    if (response.stop_reason === 'refusal') {
      return { status: 'refused', model: response.model, usage };
    }
    // A response cut at max_tokens is returned as it is: its text breaks the
    // contract, and the job counts it as malformed.
    const text = response.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
    return { status: 'answered', text, model: response.model, usage };
  }
}
