/**
 * Growing wait time after wrong pairing PINs.
 *
 * The first attempts are free (typos). After that every further wrong PIN
 * doubles the wait until the next attempt is accepted, up to a maximum.
 * The counter is stored in data.json, so restarting Obsidian does not reset it.
 */

/** Wrong PINs that are accepted without any wait. */
export const PIN_FREE_ATTEMPTS = 3;
/** Wait after the first wrong PIN beyond the free attempts. */
export const PIN_BASE_DELAY_MS = 30_000;
/** Longest wait between two attempts. */
export const PIN_MAX_DELAY_MS = 24 * 60 * 60_000;

/** Wait after `failures` wrong PINs in a row. */
export function pinDelayMs(failures: number): number {
	if (!(failures >= PIN_FREE_ATTEMPTS)) return 0;
	const exponent = Math.min(failures - PIN_FREE_ATTEMPTS, 30);
	return Math.min(PIN_MAX_DELAY_MS, PIN_BASE_DELAY_MS * 2 ** exponent);
}

/** "45 Sekunden", "3 Minuten", "2 Stunden" (rounded up). */
export function formatWait(ms: number): string {
	const seconds = Math.ceil(ms / 1000);
	if (seconds < 120) return `${seconds} Sekunden`;
	const minutes = Math.ceil(seconds / 60);
	if (minutes < 120) return `${minutes} Minuten`;
	return `${Math.ceil(minutes / 60)} Stunden`;
}

export interface PinThrottleState {
	failures: number;
	lockedUntil: number;
}

/** Throws if a new attempt is not allowed yet. */
export function checkPinAttempt(state: PinThrottleState, now: number): void {
	const wait = state.lockedUntil - now;
	if (wait > 0) {
		throw new Error(`Zu viele falsche PINs. Nächster Versuch in ${formatWait(wait)} möglich.`);
	}
}

/** Records a wrong PIN and returns the new state. */
export function recordPinFailure(state: PinThrottleState, now: number): PinThrottleState {
	const failures = state.failures + 1;
	const delay = pinDelayMs(failures);
	return { failures, lockedUntil: delay ? now + delay : 0 };
}
