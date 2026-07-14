// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { App, DEN_BOS_FIXTURE, HERO_PROMPT, replayTransport } from '@x402-flight-scaffold/client';

afterEach(() => {
  cleanup();
});

describe('App smoke (DEN→BOS fixture)', () => {
  it('renders landing, then streams the recommendation, candidate, and allowance meter', async () => {
    const user = userEvent.setup();
    render(<App transport={replayTransport(DEN_BOS_FIXTURE)} />);

    // Landing: composer is reachable by its accessible label + a submit button.
    const input = screen.getByRole('textbox', { name: /flight search prompt/i });
    expect(input).toBeDefined();
    expect(screen.getByRole('button', { name: /search/i })).toBeDefined();
    // Suggested prompts present (hero chip first).
    expect(screen.getByRole('button', { name: /DEN→BOS/i })).toBeDefined();

    // Submit the hero prompt.
    await user.type(input, HERO_PROMPT);
    await user.click(screen.getByRole('button', { name: /search/i }));

    // The recommended card: scope to the card carrying the "Recommended"
    // affordance, then assert JetBlue + $214 live inside it.
    const recPill = await screen.findByText('Recommended');
    expect(recPill).toBeDefined();
    const recCard = recPill.closest('.card') as HTMLElement;
    expect(recCard).not.toBeNull();
    expect(within(recCard).getByText(/JetBlue/i)).toBeDefined();
    expect(within(recCard).getByText('$214')).toBeDefined();

    // A candidate (un-enriched) card shows "price not confirmed".
    expect((await screen.findAllByText(/price not confirmed/i)).length).toBeGreaterThan(0);

    // Allowance meter shows the FORMATTED figure "$0.05", never atomic "50000".
    const meter = await screen.findByLabelText(/agent allowance/i);
    expect(within(meter).getByText('$0.05')).toBeDefined();
    expect(within(meter).queryByText(/50000/)).toBeNull();
  });
});
