export type ConfirmationReplyKind = 'yes' | 'no' | 'unclear';

export interface SessionConfirmState {
  pendingConfirmationToken: string | null;
  pendingMaxTotal: number | null;
  awaitingFirstConfirm: boolean;
  awaitingHighValueConfirm: boolean;
  firstConfirmDone: boolean;
  highValueConfirmDone: boolean;
  budgetOverrideDone: boolean;
}

export const EMPTY_CONFIRM_STATE: SessionConfirmState = {
  pendingConfirmationToken: null,
  pendingMaxTotal: null,
  awaitingFirstConfirm: false,
  awaitingHighValueConfirm: false,
  firstConfirmDone: false,
  highValueConfirmDone: false,
  budgetOverrideDone: false,
};

const NEGATION_OR_CHANGE_RE =
  /\b(no|nope|nah|not|don't|dont|do not|wait|hold|stop|cancel|never\s*mind|change|swap|replace|remove|delete|add|instead|make\s+it|less|more|different|actually|maybe|perhaps|unsure|think|question|why|what|how|which|who|when|where|\?)\b/i;

const CLEAR_YES_RE =
  /^(yes|yep|yeah|yup|confirm|confirmed|go ahead|place it|place order|place the order|proceed|approved|looks good|sounds good|ok|okay|sure|alright|do it|yes please|yes confirm|yes confirmed|confirm order|i confirm)(\s+(please|confirm|confirmed|go ahead|place it|place the order|order|proceed|override budget|above 2000|yes|it|now|thanks|thank you))*[.!]*$/i;

/**
 * Strict classifier for confirmation replies.
 * Only an unambiguous affirmative message without negations, edits, or questions
 * returns 'yes'. Anything ambiguous keeps place_order LOCKED.
 */
export function classifyConfirmationReply(rawText: string): ConfirmationReplyKind {
  const cleaned = rawText.trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length > 100) {
    return 'unclear';
  }

  // Explicit rejections (not mixed with change instructions? Either way, never 'yes')
  if (/^(no|nope|nah|cancel|stop|don't|do not|never\s*mind|reject|decline)\b/i.test(cleaned)) {
    return 'no';
  }

  if (NEGATION_OR_CHANGE_RE.test(cleaned)) {
    return 'unclear';
  }

  if (CLEAR_YES_RE.test(cleaned)) {
    return 'yes';
  }

  return 'unclear';
}

export interface PendingPreviewMetadata {
  requiresHighValueConfirm: boolean;
  budgetExceeded: boolean;
}

export interface TurnTransitionResult {
  nextState: SessionConfirmState;
  placeOrderUnlocked: boolean;
  shouldCancelDbConfirmation: boolean;
  reason:
    | 'no_pending'
    | 'first_confirm_unlocked'
    | 'high_value_second_confirm_required'
    | 'second_confirm_unlocked'
    | 'rejected'
    | 'unclear_kept_locked'
    | 'already_unlocked';
}

/**
 * Pure state-transition function enforcing:
 * - Turn T (preview_order): place_order is unavailable.
 * - Turn T+1: clear yes unlocks place_order for normal orders, OR moves to
 *   awaitingHighValueConfirm for orders > INR 2,000 (still locked!).
 * - Turn T+2: second clear yes unlocks place_order for orders > INR 2,000.
 * - Any 'no' cancels pending confirmation. Any unclear/change reply keeps it locked.
 */
export function advanceConfirmStateForUserTurn(
  current: SessionConfirmState,
  userText: string,
  preview: PendingPreviewMetadata | null,
): TurnTransitionResult {
  if (!current.pendingConfirmationToken || !preview) {
    return {
      nextState: { ...EMPTY_CONFIRM_STATE },
      placeOrderUnlocked: false,
      shouldCancelDbConfirmation: false,
      reason: 'no_pending',
    };
  }

  const reply = classifyConfirmationReply(userText);

  if (reply === 'no') {
    return {
      nextState: { ...EMPTY_CONFIRM_STATE },
      placeOrderUnlocked: false,
      shouldCancelDbConfirmation: true,
      reason: 'rejected',
    };
  }

  if (current.awaitingFirstConfirm) {
    if (reply !== 'yes') {
      return {
        nextState: { ...current },
        placeOrderUnlocked: false,
        shouldCancelDbConfirmation: false,
        reason: 'unclear_kept_locked',
      };
    }

    if (preview.requiresHighValueConfirm) {
      // Orders above INR 2,000 require a SECOND explicit confirmation turn.
      return {
        nextState: {
          ...current,
          awaitingFirstConfirm: false,
          awaitingHighValueConfirm: true,
          firstConfirmDone: true,
          highValueConfirmDone: false,
          budgetOverrideDone: false,
        },
        placeOrderUnlocked: false,
        shouldCancelDbConfirmation: false,
        reason: 'high_value_second_confirm_required',
      };
    }

    // Normal order (<= INR 2,000): first clear yes unlocks place_order.
    // If budget was exceeded (and clearly disclosed in preview), mark budgetOverrideDone=true.
    return {
      nextState: {
        ...current,
        awaitingFirstConfirm: false,
        awaitingHighValueConfirm: false,
        firstConfirmDone: true,
        highValueConfirmDone: false,
        budgetOverrideDone: preview.budgetExceeded,
      },
      placeOrderUnlocked: true,
      shouldCancelDbConfirmation: false,
      reason: 'first_confirm_unlocked',
    };
  }

  if (current.awaitingHighValueConfirm) {
    if (reply !== 'yes') {
      return {
        nextState: { ...current },
        placeOrderUnlocked: false,
        shouldCancelDbConfirmation: false,
        reason: 'unclear_kept_locked',
      };
    }

    return {
      nextState: {
        ...current,
        awaitingFirstConfirm: false,
        awaitingHighValueConfirm: false,
        firstConfirmDone: true,
        highValueConfirmDone: true,
        budgetOverrideDone: preview.budgetExceeded,
      },
      placeOrderUnlocked: true,
      shouldCancelDbConfirmation: false,
      reason: 'second_confirm_unlocked',
    };
  }

  // Already unlocked from a previous confirmation turn
  if (
    current.firstConfirmDone &&
    (!preview.requiresHighValueConfirm || current.highValueConfirmDone)
  ) {
    if (reply === 'yes') {
      return {
        nextState: { ...current },
        placeOrderUnlocked: true,
        shouldCancelDbConfirmation: false,
        reason: 'already_unlocked',
      };
    }
    return {
      nextState: { ...current },
      placeOrderUnlocked: false,
      shouldCancelDbConfirmation: false,
      reason: 'unclear_kept_locked',
    };
  }

  return {
    nextState: { ...EMPTY_CONFIRM_STATE },
    placeOrderUnlocked: false,
    shouldCancelDbConfirmation: false,
    reason: 'no_pending',
  };
}

