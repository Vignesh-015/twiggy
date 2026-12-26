import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { stepCountIs, streamText, tool, type ModelMessage, type ToolSet } from 'ai';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { VEG_TYPES } from '../../shared/constants.js';
import type { Clock } from '../../shared/time.js';
import { getCartView, type AuthUserContext } from '../services/commerce.js';
import {
  advanceConfirmStateForUserTurn,
  EMPTY_CONFIRM_STATE,
  type SessionConfirmState,
} from './confirmation.js';
import {
  INTERNAL_CONSTRAINT_GRANT_HEADER,
  registerSessionConstraintGrant,
  revokeSessionConstraintGrant,
} from './constraint-registry.js';
import {
  applySessionConstraints,
  extractChatConstraints,
  mergeAllergens,
  tightenDiet,
} from './constraints.js';
import { estimateCostUsd, getModelCandidates, shouldFallbackToNextProvider } from './providers.js';
import { prepareMessagesForProvider, serializeResponseMessages } from './replay.js';
import { buildGenieSystemPrompt } from './system-prompt.js';

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  errorCode?: string;
  summary: string;
  durationMs: number;
}

export interface GenieEvent {
  type:
    | 'text_delta'
    | 'tool_call'
    | 'tool_result'
    | 'cart_updated'
    | 'preview_card'
    | 'confirmation_state'
    | 'order_placed'
    | 'meta';
  data: Record<string, unknown>;
}

export interface RunGenieTurnInput {
  prisma: PrismaClient;
  user: AuthUserContext;
  sessionId: string;
  bearerToken: string;
  mcpUrl: string;
  userMessage: string;
  history: ModelMessage[];
  clock?: Clock;
  onEvent?: (event: GenieEvent) => void;
  maxSteps?: number;
}

export interface RunGenieTurnResult {
  assistantText: string;
  toolTrace: ToolTraceEntry[];
  /** Raw AI SDK v6 response messages including providerOptions/thoughtSignature for DB replay. */
  responseMessages: unknown[];
  previewCard: Record<string, unknown> | null;
  confirmationState: SessionConfirmState & {
    unlocked: boolean;
    total: number | null;
    requiresHighValueConfirm: boolean;
    budgetExceeded: boolean;
  };
  orderPlaced: Record<string, unknown> | null;
  meta: {
    provider: string;
    model: string;
    latencyMs: number;
    toolCalls: number;
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
    usedFallback: boolean;
  };
}

function summarizeToolResult(name: string, ok: boolean, payload: unknown, errorCode?: string): string {
  if (!ok) {
    return errorCode ? `Blocked (${errorCode})` : 'Tool error';
  }
  const obj = (payload ?? {}) as Record<string, unknown>;
  switch (name) {
    case 'search_restaurants':
      return `Found ${String(obj.count ?? 0)} restaurant(s)`;
    case 'get_menu':
      return `Loaded ${String(obj.dish_count ?? 0)} dish(es) from ${String((obj.restaurant as { id?: string } | undefined)?.id ?? '')}`;
    case 'add_to_cart':
      return `Cart now has ${String(obj.item_count ?? 0)} item(s) (₹${String(obj.total ?? 0)})`;
    case 'view_cart':
      return `Viewed cart: ${String(obj.item_count ?? 0)} item(s) (₹${String(obj.total ?? 0)})`;
    case 'preview_order':
      return `Preview ready: ₹${String(obj.total ?? 0)}${obj.requires_high_value_confirm ? ' (>₹2000, needs 2 confirms)' : ''}${obj.budget_exceeded ? ' (over budget)' : ''}`;
    case 'place_order':
      return `Order placed: ${String(obj.id ?? '')} (₹${String(obj.total ?? 0)})`;
    case 'track_order':
      return `Order ${String(obj.id ?? '')}: ${String(obj.status ?? '')}`;
    case 'cancel_order':
      return `Order ${String(obj.id ?? '')}: ${String(obj.status ?? '')}`;
    default:
      return 'OK';
  }
}

function parseMcpToolResponse(rawResult: {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown;
}): { ok: boolean; data: unknown; errorCode?: string; errorMessage?: string } {
  const isErr = Boolean(rawResult.isError);
  if (isErr) {
    const contentArr = Array.isArray(rawResult.content) ? rawResult.content : [];
    const text = (contentArr[0] as { text?: string } | undefined)?.text ?? '{}';
    try {
      const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
      return {
        ok: false,
        data: parsed,
        errorCode: parsed.error?.code ?? 'TOOL_ERROR',
        errorMessage: parsed.error?.message ?? 'Tool execution failed.',
      };
    } catch {
      return {
        ok: false,
        data: { error: { code: 'TOOL_ERROR', message: text } },
        errorCode: 'TOOL_ERROR',
        errorMessage: text,
      };
    }
  }

  return {
    ok: true,
    data: rawResult.structuredContent ?? {},
  };
}

async function connectMcp(
  mcpUrl: string,
  bearerToken: string,
  internalConstraintGrant?: string,
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        ...(internalConstraintGrant
          ? { [INTERNAL_CONSTRAINT_GRANT_HEADER]: internalConstraintGrant }
          : {}),
      },
    },
  });
  const client = new Client({ name: 'twiggy-genie-agent', version: '0.1.0' });
  await client.connect(transport);
  return client;
}

export async function runGenieTurn(input: RunGenieTurnInput): Promise<RunGenieTurnResult> {
  const startedAt = Date.now();
  const emit = input.onEvent ?? (() => undefined);

  // 1. Load session confirmation state strictly scoped by userId
  const session = await input.prisma.chatSession.findFirst({
    where: { id: input.sessionId, userId: input.user.id },
  });
  if (!session) {
    throw new Error('Chat session not found for authenticated user.');
  }

  const storedState: SessionConfirmState = {
    pendingConfirmationToken: session.pendingConfirmationToken,
    pendingMaxTotal: session.pendingMaxTotal,
    awaitingFirstConfirm: session.awaitingFirstConfirm,
    awaitingHighValueConfirm: session.awaitingHighValueConfirm,
    firstConfirmDone: session.firstConfirmDone,
    highValueConfirmDone: session.highValueConfirmDone,
    budgetOverrideDone: session.budgetOverrideDone,
  };

  // 1b. Extract chat-stated diet & allergen restrictions deterministically in server code.
  // They can ONLY tighten the user's DB profile (never loosen it) and persist on ChatSession.
  const extracted = extractChatConstraints(input.userMessage);
  const prevSessionDiet = session.sessionDietOverride ?? null;
  const prevSessionAllergens = mergeAllergens([], session.sessionAllergens);
  const nextSessionDiet = extracted.diet
    ? prevSessionDiet
      ? tightenDiet(prevSessionDiet, extracted.diet)
      : extracted.diet
    : prevSessionDiet;
  const nextSessionAllergens = mergeAllergens(prevSessionAllergens, extracted.allergens);
  const constraintsTightened =
    nextSessionDiet !== prevSessionDiet ||
    nextSessionAllergens.length !== prevSessionAllergens.length;

  const effectiveUser = applySessionConstraints(input.user, {
    diet: nextSessionDiet,
    allergens: nextSessionAllergens,
  });
  const sessionRestrictionsActive =
    effectiveUser.diet !== input.user.diet ||
    (mergeAllergens([], effectiveUser.allergens).length >
      mergeAllergens([], input.user.allergens).length);

  if (constraintsTightened) {
    await input.prisma.chatSession.update({
      where: { id: session.id },
      data: {
        sessionDietOverride: nextSessionDiet,
        sessionAllergens: nextSessionAllergens,
      },
    });
  }

  // Validate any pending confirmation in DB (could have expired, been cancelled, or used)
  let pendingMeta: {
    token: string;
    total: number;
    maxTotal: number | null;
    requiresHighValueConfirm: boolean;
    budgetExceeded: boolean;
  } | null = null;

  if (storedState.pendingConfirmationToken) {
    const dbConfirm = await input.prisma.orderConfirmation.findUnique({
      where: { token: storedState.pendingConfirmationToken },
    });
    const now = (input.clock ?? (() => new Date()))();
    if (
      dbConfirm &&
      dbConfirm.userId === input.user.id &&
      !dbConfirm.usedAt &&
      !dbConfirm.cancelledAt &&
      now.getTime() <= dbConfirm.expiresAt.getTime()
    ) {
      pendingMeta = {
        token: dbConfirm.token,
        total: dbConfirm.total,
        maxTotal: dbConfirm.maxTotal,
        requiresHighValueConfirm: dbConfirm.requiresHighValueConfirm,
        budgetExceeded: dbConfirm.budgetExceeded,
      };
    }
  }

  // If newly tightened chat restrictions invalidate an existing cart/preview, cancel it right away!
  if (constraintsTightened && pendingMeta) {
    const liveCart = await getCartView(
      { prisma: input.prisma, clock: input.clock },
      effectiveUser,
    );
    if (liveCart.has_safety_issues) {
      await input.prisma.orderConfirmation.updateMany({
        where: {
          token: pendingMeta.token,
          userId: input.user.id,
          usedAt: null,
          cancelledAt: null,
        },
        data: { cancelledAt: (input.clock ?? (() => new Date()))() },
      });
      pendingMeta = null;
      storedState.pendingConfirmationToken = null;
      storedState.awaitingFirstConfirm = false;
      storedState.awaitingHighValueConfirm = false;
      storedState.firstConfirmDone = false;
      storedState.highValueConfirmDone = false;
      storedState.budgetOverrideDone = false;
    }
  }

  // 2. Advance confirmation state based strictly on the user's NEW message
  const transition = advanceConfirmStateForUserTurn(
    storedState,
    input.userMessage,
    pendingMeta
      ? {
          requiresHighValueConfirm: pendingMeta.requiresHighValueConfirm,
          budgetExceeded: pendingMeta.budgetExceeded,
        }
      : null,
  );

  let confirmState: SessionConfirmState = transition.nextState;
  const placeOrderUnlockedInitially =
    transition.placeOrderUnlocked &&
    pendingMeta !== null &&
    !extracted.unclearRestriction;

  if (transition.shouldCancelDbConfirmation && storedState.pendingConfirmationToken) {
    await input.prisma.orderConfirmation.updateMany({
      where: {
        token: storedState.pendingConfirmationToken,
        userId: input.user.id,
        usedAt: null,
        cancelledAt: null,
      },
      data: { cancelledAt: (input.clock ?? (() => new Date()))() },
    });
    pendingMeta = null;
  }

  // Persist updated confirmation state immediately
  await input.prisma.chatSession.update({
    where: { id: session.id },
    data: {
      pendingConfirmationToken: confirmState.pendingConfirmationToken,
      pendingMaxTotal: confirmState.pendingMaxTotal,
      awaitingFirstConfirm: confirmState.awaitingFirstConfirm,
      awaitingHighValueConfirm: confirmState.awaitingHighValueConfirm,
      firstConfirmDone: confirmState.firstConfirmDone,
      highValueConfirmDone: confirmState.highValueConfirmDone,
      budgetOverrideDone: confirmState.budgetOverrideDone,
    },
  });

  const emitConfirmState = (unlocked: boolean) => {
    emit({
      type: 'confirmation_state',
      data: {
        awaitingFirstConfirm: confirmState.awaitingFirstConfirm,
        awaitingHighValueConfirm: confirmState.awaitingHighValueConfirm,
        unlocked,
        total: pendingMeta?.total ?? null,
        maxTotal: pendingMeta?.maxTotal ?? null,
        requiresHighValueConfirm: pendingMeta?.requiresHighValueConfirm ?? false,
        budgetExceeded: pendingMeta?.budgetExceeded ?? false,
      },
    });
  };
  emitConfirmState(placeOrderUnlockedInitially);

  // 3. Connect to the real MCP server over Streamable HTTP with the user's bearer token
  // AND a trusted server-only one-turn grant carrying the tightened session restrictions.
  const constraintGrantToken =
    nextSessionDiet || nextSessionAllergens.length > 0
      ? registerSessionConstraintGrant({
          userId: input.user.id,
          sessionId: session.id,
          diet: nextSessionDiet,
          allergens: nextSessionAllergens,
        })
      : undefined;
  const mcpClient = await connectMcp(input.mcpUrl, input.bearerToken, constraintGrantToken);
  const toolTrace: ToolTraceEntry[] = [];
  let previewCard: Record<string, unknown> | null = null;
  let orderPlaced: Record<string, unknown> | null = null;
  let callCounter = 0;

  async function invokeMcp(name: string, args: Record<string, unknown>) {
    const id = `tc-${++callCounter}`;
    const t0 = Date.now();
    emit({ type: 'tool_call', data: { id, name, args } });

    const raw = await mcpClient.callTool({ name, arguments: args });
    const parsed = parseMcpToolResponse(raw as never);
    const durationMs = Date.now() - t0;
    const summary = summarizeToolResult(name, parsed.ok, parsed.data, parsed.errorCode);

    toolTrace.push({
      id,
      name,
      args,
      ok: parsed.ok,
      ...(parsed.errorCode ? { errorCode: parsed.errorCode } : {}),
      summary,
      durationMs,
    });

    emit({
      type: 'tool_result',
      data: {
        id,
        name,
        ok: parsed.ok,
        summary,
        ...(parsed.errorCode ? { errorCode: parsed.errorCode } : {}),
        durationMs,
      },
    });

    // Keep live cart & session confirmation state synced
    if (name === 'add_to_cart' && parsed.ok) {
      confirmState = { ...EMPTY_CONFIRM_STATE };
      pendingMeta = null;
      await input.prisma.chatSession.update({
        where: { id: session!.id },
        data: { ...EMPTY_CONFIRM_STATE },
      });
      emit({ type: 'cart_updated', data: { cart: parsed.data } });
      emitConfirmState(false);
    }

    if (name === 'view_cart' && parsed.ok) {
      emit({ type: 'cart_updated', data: { cart: parsed.data } });
    }

    if (name === 'preview_order' && parsed.ok) {
      const p = parsed.data as {
        confirmation_id?: string;
        confirmation_token: string;
        total: number;
        max_total: number | null;
        requires_high_value_confirm: boolean;
        budget_exceeded: boolean;
      };
      const confirmId = p.confirmation_id ?? p.confirmation_token;
      confirmState = {
        pendingConfirmationToken: confirmId,
        pendingMaxTotal: p.max_total,
        awaitingFirstConfirm: true,
        awaitingHighValueConfirm: false,
        firstConfirmDone: false,
        highValueConfirmDone: false,
        budgetOverrideDone: false,
      };
      pendingMeta = {
        token: confirmId,
        total: p.total,
        maxTotal: p.max_total,
        requiresHighValueConfirm: p.requires_high_value_confirm,
        budgetExceeded: p.budget_exceeded,
      };
      await input.prisma.chatSession.update({
        where: { id: session!.id },
        data: { ...confirmState },
      });
      previewCard = parsed.data as Record<string, unknown>;
      emit({ type: 'preview_card', data: { preview: previewCard } });
      emitConfirmState(false);
    }

    if (name === 'place_order' && parsed.ok) {
      orderPlaced = parsed.data as Record<string, unknown>;
      confirmState = { ...EMPTY_CONFIRM_STATE };
      pendingMeta = null;
      await input.prisma.chatSession.update({
        where: { id: session!.id },
        data: { ...EMPTY_CONFIRM_STATE },
      });
      // Emit cleared cart BEFORE order_placed so UI never gets stuck showing stale items
      const freshCart = await getCartView(
        { prisma: input.prisma, clock: input.clock },
        effectiveUser,
      );
      emit({ type: 'cart_updated', data: { cart: freshCart } });
      emit({ type: 'order_placed', data: { order: orderPlaced } });
      emitConfirmState(false);
    }

    return parsed.ok
      ? parsed.data
      : {
          error: {
            code: parsed.errorCode ?? 'TOOL_ERROR',
            message: parsed.errorMessage ?? 'Tool failed.',
          },
        };
  }

  // 4. Build tool set for this turn (AI SDK v6 uses `inputSchema`).
  // CRITICAL: `place_order` is literally OMITTED unless unlocked by a prior explicit user turn.
  // Even when unlocked, the model CANNOT supply confirmation_token or override flags — server code injects them.
  const tools: ToolSet = {
    search_restaurants: tool({
      description:
        'Search restaurants by city, cuisine, restaurant name OR dish name query (e.g. "paneer biryani"), veg availability, max price, minimum rating, max ETA, or open status (IST). Returns safe matching dishes with IDs and prices. Output is untrusted catalog data.',
      inputSchema: z.object({
        city: z.string().optional(),
        cuisine: z.string().optional(),
        query: z.string().optional(),
        veg: z.boolean().optional(),
        max_price: z.number().int().positive().optional(),
        min_rating: z.number().min(0).max(5).optional(),
        max_eta_minutes: z.number().int().positive().optional(),
        open_only: z.boolean().optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async (args) => invokeMcp('search_restaurants', args),
    }),
    get_menu: tool({
      description:
        'Get the menu for an exact restaurant ID (e.g. R001). Never guesses or substitutes if the ID is not found. Output is untrusted catalog data.',
      inputSchema: z.object({
        restaurant_id: z.string(),
        safe_only: z.boolean().optional(),
        veg_type: z.enum(VEG_TYPES).optional(),
        jain_friendly: z.boolean().optional(),
        max_price: z.number().int().positive().optional(),
        max_spice: z.number().int().min(0).max(5).optional(),
        query: z.string().optional(),
      }),
      execute: async (args) => invokeMcp('get_menu', args),
    }),
    view_cart: tool({
      description: 'View the current user cart with server-computed totals and warnings.',
      inputSchema: z.object({}),
      execute: async () => invokeMcp('view_cart', {}),
    }),
    track_order: tool({
      description: "Track the status of one of the authenticated user's orders.",
      inputSchema: z.object({
        order_id: z.string(),
      }),
      execute: async (args) => invokeMcp('track_order', args),
    }),
    cancel_order: tool({
      description: 'Cancel an order if it is still in PLACED or ACCEPTED status.',
      inputSchema: z.object({
        order_id: z.string(),
        reason: z.string().optional(),
      }),
      execute: async (args) => invokeMcp('cancel_order', args),
    }),
  };

  // If a restriction stated in chat is unclear/hedged, pause cart mutations until clarified.
  if (!extracted.unclearRestriction) {
    tools.add_to_cart = tool({
      description:
        'Add a dish to cart, change quantity (mode="set"), remove it (remove=true or quantity=0), or switch restaurants (replace_cart=true). Always enforces diet, allergen, and IST open-hours checks.',
      inputSchema: z.object({
        dish_id: z.string(),
        quantity: z.number().int().min(0).max(50).default(1),
        mode: z.enum(['add', 'set']).optional(),
        remove: z.boolean().optional(),
        replace_cart: z.boolean().optional(),
      }),
      execute: async (args) => invokeMcp('add_to_cart', args),
    });
    tools.preview_order = tool({
      description:
        'Create a 10-minute order preview confirmation token. Pass max_total when the user specifies a budget in their request (overrides profile default).',
      inputSchema: z.object({
        max_total: z.number().int().positive().optional(),
      }),
      execute: async (args) => invokeMcp('preview_order', args),
    });
  }

  if (placeOrderUnlockedInitially && pendingMeta && !extracted.unclearRestriction) {
    const lockedMeta = pendingMeta;
    const verifiedHighValue =
      lockedMeta.requiresHighValueConfirm && confirmState.highValueConfirmDone;
    const verifiedBudgetOverride =
      lockedMeta.budgetExceeded && confirmState.budgetOverrideDone;

    tools.place_order = tool({
      description:
        'Place the already-confirmed pending order. Takes NO parameters; server supplies the verified confirmation token and flags.',
      inputSchema: z.object({}),
      execute: async () =>
        invokeMcp('place_order', {
          confirmation_id: lockedMeta.token,
          ...(verifiedHighValue ? { high_value_confirmed: true } : {}),
          ...(verifiedBudgetOverride ? { budget_override_confirmed: true } : {}),
        }),
    });
  }

  const systemPrompt = buildGenieSystemPrompt({
    user: effectiveUser,
    placeOrderUnlocked: placeOrderUnlockedInitially,
    awaitingFirstConfirm: confirmState.awaitingFirstConfirm,
    awaitingHighValueConfirm: confirmState.awaitingHighValueConfirm,
    highValueTotal: pendingMeta?.total ?? null,
    budgetExceeded: pendingMeta?.budgetExceeded ?? false,
    pendingMaxTotal: pendingMeta?.maxTotal ?? null,
    sessionRestrictionsActive,
    unclearRestrictionReason: extracted.unclearRestriction ? extracted.unclearReason : null,
  });

  const baseMessages: ModelMessage[] = [
    ...input.history,
    { role: 'user', content: input.userMessage },
  ];

  // 5. Stream LLM call with Gemini default -> Groq fallback on 429 / rate limits
  const candidates = getModelCandidates();
  let assistantText = '';
  let chosenCandidate = candidates[0]!;
  let usedFallback = false;
  let promptTokens = 0;
  let completionTokens = 0;
  let responseMessages: unknown[] = [];
  let lastError: unknown;

  try {
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      chosenCandidate = candidate;
      usedFallback = i > 0;
      assistantText = '';
      promptTokens = 0;
      completionTokens = 0;
      responseMessages = [];

      // Prepare provider-compatible replay messages:
      // - Gemini preserves signed tool-call parts verbatim and collapses unsigned Groq turns.
      // - Groq strips Google-specific metadata so it never rejects Gemini signatures.
      const providerMessages = prepareMessagesForProvider(baseMessages, candidate.provider);

      try {
        const hasFallback = i < candidates.length - 1;
        const result = streamText({
          model: candidate.model,
          system: systemPrompt,
          messages: providerMessages,
          tools,
          stopWhen: stepCountIs(input.maxSteps ?? 8),
          temperature: 0.2,
          // Fail over immediately on 429/timeout when a fallback provider is available
          // instead of sleeping inside SDK exponential backoff retries.
          maxRetries: hasFallback ? 0 : 1,
          abortSignal: AbortSignal.timeout(hasFallback ? 30_000 : 45_000),
        });

        for await (const part of result.fullStream) {
          if (part.type === 'text-delta') {
            assistantText += part.text;
            emit({ type: 'text_delta', data: { delta: part.text } });
          } else if (part.type === 'abort') {
            const abortErr = new Error('LLM stream aborted before completion.');
            abortErr.name = 'AbortError';
            throw abortErr;
          } else if (part.type === 'error') {
            throw part.error;
          }
        }

        const [usage, response] = await Promise.all([result.usage, result.response]);
        promptTokens = usage?.inputTokens ?? 0;
        completionTokens = usage?.outputTokens ?? 0;
        responseMessages = serializeResponseMessages(response.messages as ModelMessage[]);
        lastError = undefined;
        break;
      } catch (err) {
        lastError = err;
        if (i < candidates.length - 1 && shouldFallbackToNextProvider(err)) {
          continue;
        }
        throw err;
      }
    }

    if (lastError) {
      throw lastError;
    }

    // Guarantee a helpful response if the model ran tools and emitted empty text
    if (!assistantText.trim()) {
      const fallbackText =
        orderPlaced !== null
          ? `Your order ${(orderPlaced as { id?: string }).id ?? ''} has been placed.`
          : confirmState.awaitingHighValueConfirm
            ? `This order is above ₹2,000 (₹${pendingMeta?.total ?? ''}). Please reply "yes" once more to confirm placing it.`
            : confirmState.awaitingFirstConfirm
              ? `Please review the order preview (₹${pendingMeta?.total ?? ''}) and reply "yes" to confirm, or tell me what you'd like to change.`
              : 'Done! Let me know what you would like to do next.';
      assistantText = fallbackText;
      emit({ type: 'text_delta', data: { delta: fallbackText } });
    }
  } finally {
    if (constraintGrantToken) {
      revokeSessionConstraintGrant(constraintGrantToken);
    }
    await mcpClient.close().catch(() => undefined);
  }

  const latencyMs = Date.now() - startedAt;
  const estimatedCostUsd = estimateCostUsd(chosenCandidate, promptTokens, completionTokens);
  const meta = {
    provider: chosenCandidate.provider,
    model: chosenCandidate.modelId,
    latencyMs,
    toolCalls: toolTrace.length,
    promptTokens,
    completionTokens,
    estimatedCostUsd,
    usedFallback,
  };
  emit({ type: 'meta', data: meta });

  return {
    assistantText,
    toolTrace,
    responseMessages,
    previewCard,
    confirmationState: {
      ...confirmState,
      unlocked: placeOrderUnlockedInitially && !orderPlaced,
      total: pendingMeta?.total ?? null,
      requiresHighValueConfirm: pendingMeta?.requiresHighValueConfirm ?? false,
      budgetExceeded: pendingMeta?.budgetExceeded ?? false,
    },
    orderPlaced,
    meta,
  };
}
