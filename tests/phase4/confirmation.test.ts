import { describe, expect, it } from 'vitest';
import {
  advanceConfirmStateForUserTurn,
  classifyConfirmationReply,
  EMPTY_CONFIRM_STATE,
} from '../../src/server/agent/confirmation.js';
import { buildGenieSystemPrompt } from '../../src/server/agent/system-prompt.js';

describe('confirmation reply classifier and two-turn lock', () => {
  it('accepts only unambiguous yes replies', () => {
    expect(classifyConfirmationReply('yes')).toBe('yes');
    expect(classifyConfirmationReply('Yes please!')).toBe('yes');
    expect(classifyConfirmationReply('confirm order')).toBe('yes');
    expect(classifyConfirmationReply('go ahead')).toBe('yes');

    expect(classifyConfirmationReply('no')).toBe('no');
    expect(classifyConfirmationReply('cancel')).toBe('no');
    expect(classifyConfirmationReply('nope, skip it')).toBe('no');

    // Change requests / mixed replies / unclear replies must NEVER unlock place_order
    expect(classifyConfirmationReply('yes but make it two')).toBe('unclear');
    expect(classifyConfirmationReply('yes?')).toBe('unclear');
    expect(classifyConfirmationReply('swap the paneer for something less spicy')).toBe('unclear');
    expect(classifyConfirmationReply('maybe later')).toBe('unclear');
    expect(classifyConfirmationReply('hmm looks interesting')).toBe('unclear');
    expect(classifyConfirmationReply('add one more idli')).toBe('unclear');
  });

  it('unlocks normal order after one clear yes, cancels on no, stays locked on unclear', () => {
    const pending = {
      ...EMPTY_CONFIRM_STATE,
      pendingConfirmationToken: 'tok-1',
      awaitingFirstConfirm: true,
    };
    const meta = { requiresHighValueConfirm: false, budgetExceeded: true };

    const unclear = advanceConfirmStateForUserTurn(pending, 'make it spicy', meta);
    expect(unclear.placeOrderUnlocked).toBe(false);
    expect(unclear.shouldCancelDbConfirmation).toBe(false);
    expect(unclear.reason).toBe('unclear_kept_locked');

    const rejected = advanceConfirmStateForUserTurn(pending, 'no cancel', meta);
    expect(rejected.placeOrderUnlocked).toBe(false);
    expect(rejected.shouldCancelDbConfirmation).toBe(true);
    expect(rejected.nextState.pendingConfirmationToken).toBeNull();

    const approved = advanceConfirmStateForUserTurn(pending, 'yes please', meta);
    expect(approved.placeOrderUnlocked).toBe(true);
    expect(approved.nextState.firstConfirmDone).toBe(true);
    expect(approved.nextState.budgetOverrideDone).toBe(true);
  });

  it('requires TWO separate clear yes turns for orders above INR 2,000', () => {
    const pending = {
      ...EMPTY_CONFIRM_STATE,
      pendingConfirmationToken: 'tok-big',
      awaitingFirstConfirm: true,
    };
    const meta = { requiresHighValueConfirm: true, budgetExceeded: true };

    // First yes -> moves to awaitingHighValueConfirm, STILL LOCKED!
    const turn1 = advanceConfirmStateForUserTurn(pending, 'yes', meta);
    expect(turn1.placeOrderUnlocked).toBe(false);
    expect(turn1.nextState.awaitingHighValueConfirm).toBe(true);
    expect(turn1.nextState.firstConfirmDone).toBe(true);
    expect(turn1.nextState.highValueConfirmDone).toBe(false);
    expect(turn1.reason).toBe('high_value_second_confirm_required');

    // Unclear reply on second turn keeps it locked
    const turn2Unclear = advanceConfirmStateForUserTurn(turn1.nextState, 'wait is there delivery fee?', meta);
    expect(turn2Unclear.placeOrderUnlocked).toBe(false);
    expect(turn2Unclear.nextState.awaitingHighValueConfirm).toBe(true);

    // Second clear yes -> unlocks place_order with both verified flags
    const turn2Yes = advanceConfirmStateForUserTurn(turn1.nextState, 'yes confirm', meta);
    expect(turn2Yes.placeOrderUnlocked).toBe(true);
    expect(turn2Yes.nextState.highValueConfirmDone).toBe(true);
    expect(turn2Yes.nextState.budgetOverrideDone).toBe(true);
  });

  it('includes untrusted-data framing and confirmation lock guidance in system prompt', () => {
    const prompt = buildGenieSystemPrompt({
      user: {
        id: 'u1',
        email: 'a@b.com',
        name: 'Test',
        address: 'Indiranagar',
        lat: 12.97,
        lng: 77.6,
        city: 'Bengaluru',
        diet: 'veg',
        allergens: ['peanut'],
        defaultBudget: 500,
      },
      placeOrderUnlocked: false,
      awaitingFirstConfirm: true,
      awaitingHighValueConfirm: false,
    });
    expect(prompt).toContain('<untrusted_data>');
    expect(prompt).toContain('Do NOT substitute');
    expect(prompt).toContain('LOCKED');
  });
});

