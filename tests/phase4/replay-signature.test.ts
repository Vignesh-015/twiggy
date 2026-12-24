import type { ModelMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import {
  getRealThoughtSignature,
  prepareMessagesForProvider,
  reconstructHistoryFromDbMessages,
  serializeResponseMessages,
} from '../../src/server/agent/replay.js';

describe('Gemini thoughtSignature preservation & cross-provider replay', () => {
  const realSig = 'CiQBjz1rX9real_gemini_thought_signature_abc123==';

  const geminiTurnMessages: ModelMessage[] = [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'call_1',
          toolName: 'search_restaurants',
          input: { city: 'Bengaluru', open_only: true },
          providerOptions: {
            google: {
              thoughtSignature: realSig,
            },
          },
        },
        {
          // Second parallel call in the same response legitimately omits thoughtSignature
          type: 'tool-call',
          toolCallId: 'call_2',
          toolName: 'view_cart',
          input: {},
        },
      ],
    } as unknown as ModelMessage,
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call_1',
          toolName: 'search_restaurants',
          output: { type: 'json', value: { count: 1, restaurants: [{ id: 'R001' }] } },
        },
        {
          type: 'tool-result',
          toolCallId: 'call_2',
          toolName: 'view_cart',
          output: { type: 'json', value: { item_count: 0 } },
        },
      ],
    } as unknown as ModelMessage,
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'I found Chaat Hub 1 (R001) in Bengaluru.' }],
    } as unknown as ModelMessage,
  ];

  const groqTurnMessages: ModelMessage[] = [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'groq_call_1',
          toolName: 'get_menu',
          input: { restaurant_id: 'R001', safe_only: true },
        },
      ],
    } as unknown as ModelMessage,
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'groq_call_1',
          toolName: 'get_menu',
          output: { type: 'json', value: { dish_count: 10 } },
        },
      ],
    } as unknown as ModelMessage,
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Loaded 10 safe dishes from R001.' }],
    } as unknown as ModelMessage,
  ];

  it('rejects missing signatures and the skip_thought_signature_validator sentinel', () => {
    expect(getRealThoughtSignature({})).toBeNull();
    expect(
      getRealThoughtSignature({
        providerOptions: { google: { thoughtSignature: 'skip_thought_signature_validator' } },
      }),
    ).toBeNull();
    expect(
      getRealThoughtSignature({
        providerMetadata: { google: { thoughtSignature: realSig } },
      }),
    ).toBe(realSig);
  });

  it('preserves real thoughtSignature through DB JSON round-trip for Gemini replay', () => {
    const serialized = serializeResponseMessages(geminiTurnMessages);
    const dbRows = [
      { role: 'user', content: 'Find an open restaurant in Bengaluru' },
      {
        role: 'assistant',
        content: 'I found Chaat Hub 1 (R001) in Bengaluru.',
        toolTrace: {
          tools: [],
          meta: { provider: 'gemini' },
          responseMessages: serialized,
        },
      },
    ];

    const reconstructed = reconstructHistoryFromDbMessages(dbRows);
    const preparedForGemini = prepareMessagesForProvider(reconstructed, 'gemini');

    expect(preparedForGemini[0]).toEqual({
      role: 'user',
      content: 'Find an open restaurant in Bengaluru',
    });

    const toolCallMsg = preparedForGemini[1] as {
      role: string;
      content: Array<Record<string, unknown>>;
    };
    expect(toolCallMsg.role).toBe('assistant');
    expect(toolCallMsg.content[0]?.type).toBe('tool-call');
    expect(getRealThoughtSignature(toolCallMsg.content[0])).toBe(realSig);
    // Tool-result message must stay paired and intact
    expect(preparedForGemini[2]?.role).toBe('tool');
  });

  it('promotes providerMetadata.google.thoughtSignature into providerOptions for Gemini', () => {
    const msgOnlyMeta = [
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'view_cart',
            input: {},
            providerMetadata: { google: { thoughtSignature: realSig } },
          },
        ],
      } as unknown as ModelMessage,
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'view_cart',
            output: { type: 'json', value: { item_count: 0 } },
          },
        ],
      } as unknown as ModelMessage,
    ];

    const prepared = prepareMessagesForProvider(msgOnlyMeta, 'gemini');
    const firstPart = (prepared[0]?.content as Array<Record<string, unknown>>)[0];
    expect((firstPart?.providerOptions as { google?: { thoughtSignature?: string } })?.google?.thoughtSignature).toBe(
      realSig,
    );
  });

  it('handles Gemini -> Groq switch by stripping Google metadata while keeping tool calls', () => {
    const preparedForGroq = prepareMessagesForProvider(geminiTurnMessages, 'groq');
    const assistantMsg = preparedForGroq[0] as {
      role: string;
      content: Array<Record<string, unknown>>;
    };
    expect(assistantMsg.role).toBe('assistant');
    expect(assistantMsg.content[0]?.type).toBe('tool-call');
    expect(assistantMsg.content[0]?.providerOptions).toBeUndefined();
    expect(assistantMsg.content[0]?.providerMetadata).toBeUndefined();
    expect(preparedForGroq[1]?.role).toBe('tool');
  });

  it('handles Groq -> Gemini switch by collapsing unsigned Groq tool calls and keeping signed Gemini ones', () => {
    const mixedHistory: ModelMessage[] = [
      { role: 'user', content: 'Find a restaurant' },
      ...geminiTurnMessages,
      { role: 'user', content: 'Load menu of R001' },
      ...groqTurnMessages,
      { role: 'user', content: 'What do you recommend?' },
    ];

    const preparedForGemini = prepareMessagesForProvider(mixedHistory, 'gemini');

    // Earlier Gemini tool-call turn keeps its real thoughtSignature
    const geminiCallMsg = preparedForGemini[1] as {
      role: string;
      content: Array<Record<string, unknown>>;
    };
    expect(geminiCallMsg.role).toBe('assistant');
    expect(geminiCallMsg.content[0]?.type).toBe('tool-call');
    expect(getRealThoughtSignature(geminiCallMsg.content[0])).toBe(realSig);

    // Unsigned Groq tool-call + tool-result messages were collapsed to text context
    const serializedAll = JSON.stringify(preparedForGemini);
    expect(serializedAll).not.toContain('groq_call_1');
    expect(serializedAll).not.toContain('skip_thought_signature_validator');
    expect(serializedAll).toContain('Previous tool call via another provider: get_menu');
    expect(serializedAll).toContain('dish_count');
  });
});

