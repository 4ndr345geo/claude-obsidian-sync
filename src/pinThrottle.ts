import { WrongPinError } from "./auth";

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

/**
 * Throws if a new attempt is not allowed yet. The wait never exceeds
 * PIN_MAX_DELAY_MS, even if the device clock was set back after a lock.
 */
export function checkPinAttempt(state: PinThrottleState, now: number): void {
	const wait = Math.min(state.lockedUntil - now, PIN_MAX_DELAY_MS);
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

/**
 * Runs one PIN attempt with the throttle: refuses it while locked, counts only
 * a WrongPinError (a malformed or cut-off code is not a guess), resets the
 * counter after success, and reports every change through `save`.
 */
export async function decryptWithPinThrottle<T>(
	state: PinThrottleState,
	decrypt: () => Promise<T>,
	save: (next: PinThrottleState) => Promise<void>,
	now: () => number = Date.now
): Promise<T> {
	checkPinAttempt(state, now());
	let result: T;
	try {
		result = await decrypt();
	} catch (e) {
		if (!(e instanceof WrongPinError)) throw e;
		const next = recordPinFailure(state, now());
		await save(next);
		const wait = next.lockedUntil - now();
		throw new Error(e.message + (wait > 0 ? ` Nächster Versuch in ${formatWait(wait)} möglich.` : ""));
	}
	if (state.failures || state.lockedUntil) await save({ failures: 0, lockedUntil: 0 });
	return result;
}
