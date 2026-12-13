import type {
  ContentBlock,
  Message,
  MessageCreateParamsNonStreaming,
  StopReason,
} from '@anthropic-ai/sdk/resources/messages/messages.js';
import {
  providerOutputSchema,
  WEEKLY_SUMMARY_PROMPT,
  type WeeklySummaryInput,
} from './weekly-summary-contract.js';
import {
  AnthropicWeeklySummaryWriter,
  createAnthropicClient,
  type MessagesClient,
} from './weekly-summary-writer.js';

const input: WeeklySummaryInput = {
  features: {
    days_since_start: 21,
    click_count_total: 12,
    active_day_count: 2,
    click_count_last_7_days: 0,
    days_since_last_activity: 16,
  },
  riskScore: 0.87,
  riskReasons: [
    { feature: 'click_count_last_7_days', value: 0 },
    { feature: 'days_since_last_activity', value: 16 },
  ],
};

/** A message as the Messages API returns it, with the fields the writer reads. */
function message(
  content: ContentBlock[],
  stopReason: StopReason,
  model = 'claude-haiku-5-5-20261201',
): Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 310, output_tokens: 42 },
  } as unknown as Message;
}

function text(value: string): ContentBlock {
  return { type: 'text', text: value, citations: null };
}

/** Answers every call with the given message and keeps the requests. */
class FakeMessagesClient implements MessagesClient {
  readonly requests: MessageCreateParamsNonStreaming[] = [];

  constructor(private readonly answer: Message | Error) {}

  messages = {
    create: (params: MessageCreateParamsNonStreaming): Promise<Message> => {
      this.requests.push(params);
      return this.answer instanceof Error
        ? Promise.reject(this.answer)
        : Promise.resolve(this.answer);
    },
  };
}

describe('AnthropicWeeklySummaryWriter', () => {
  it('sends the prompt, the input and the output format of the contract', async () => {
    const client = new FakeMessagesClient(
      message([text('{"summary":"Quiet for 16 days."}')], 'end_turn'),
    );
    await new AnthropicWeeklySummaryWriter(client, 'claude-haiku-5-5').write(
      input,
    );

    expect(client.requests).toHaveLength(1);
    const [request] = client.requests;
    expect(request).toMatchObject({
      model: 'claude-haiku-5-5',
      system: WEEKLY_SUMMARY_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify(input) }],
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: providerOutputSchema() },
      },
    });
    expect(request?.max_tokens).toBeGreaterThan(0);
  });

  it('returns the text, the model that answered and the tokens', async () => {
    const client = new FakeMessagesClient(
      message([text('{"summary":'), text('"Quiet for 16 days."}')], 'end_turn'),
    );
    const response = await new AnthropicWeeklySummaryWriter(
      client,
      'claude-haiku-5-5',
    ).write(input);

    expect(response).toEqual({
      status: 'answered',
      text: '{"summary":"Quiet for 16 days."}',
      model: 'claude-haiku-5-5-20261201',
      usage: { inputTokens: 310, outputTokens: 42 },
    });
  });

  it('returns a refusal without its text', async () => {
    const client = new FakeMessagesClient(
      message([text('I cannot help with that.')], 'refusal'),
    );
    const response = await new AnthropicWeeklySummaryWriter(
      client,
      'claude-haiku-5-5',
    ).write(input);

    expect(response).toEqual({
      status: 'refused',
      model: 'claude-haiku-5-5-20261201',
      usage: { inputTokens: 310, outputTokens: 42 },
    });
  });

  it('returns a cut-off answer as it is, for the contract check to reject', async () => {
    const client = new FakeMessagesClient(
      message([text('{"summary":"Quiet for')], 'max_tokens'),
    );
    const response = await new AnthropicWeeklySummaryWriter(
      client,
      'claude-haiku-5-5',
    ).write(input);

    expect(response).toMatchObject({
      status: 'answered',
      text: '{"summary":"Quiet for',
    });
  });

  it('lets a failed call throw, so that the job runs again', async () => {
    const failure = new Error('Rate limited.');
    const client = new FakeMessagesClient(failure);
    await expect(
      new AnthropicWeeklySummaryWriter(client, 'claude-haiku-5-5').write(input),
    ).rejects.toBe(failure);
  });
});

describe('createAnthropicClient', () => {
  it('sets a timeout and retries of its own', () => {
    const client = createAnthropicClient('test-key');
    expect(client.apiKey).toBe('test-key');
    expect(client.timeout).toBeLessThanOrEqual(60_000);
    expect(client.maxRetries).toBeGreaterThanOrEqual(1);
  });
});
