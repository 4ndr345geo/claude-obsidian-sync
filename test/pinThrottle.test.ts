import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkPinAttempt, formatWait, pinDelayMs, PIN_BASE_DELAY_MS, PIN_FREE_ATTEMPTS, PIN_MAX_DELAY_MS, recordPinFailure,
} from "../src/pinThrottle";

test("PIN-Sperre: erste Fehlversuche ohne Wartezeit, danach verdoppelt", () => {
  for (let i = 0; i < PIN_FREE_ATTEMPTS; i++) assert.equal(pinDelayMs(i), 0);
  assert.equal(pinDelayMs(PIN_FREE_ATTEMPTS), PIN_BASE_DELAY_MS);
  assert.equal(pinDelayMs(PIN_FREE_ATTEMPTS + 1), 2 * PIN_BASE_DELAY_MS);
  assert.equal(pinDelayMs(PIN_FREE_ATTEMPTS + 2), 4 * PIN_BASE_DELAY_MS);
  assert.equal(pinDelayMs(1000), PIN_MAX_DELAY_MS);
  assert.equal(pinDelayMs(NaN), 0);
});

test("PIN-Sperre: Versuch während der Wartezeit wird abgelehnt", () => {
  let state = { failures: 0, lockedUntil: 0 };
  const now = 1_000_000;
  for (let i = 0; i < PIN_FREE_ATTEMPTS; i++) {
    checkPinAttempt(state, now);
    state = recordPinFailure(state, now);
  }
  assert.equal(state.lockedUntil, now + PIN_BASE_DELAY_MS);
  assert.throws(() => checkPinAttempt(state, now + 1000), /Nächster Versuch in 29 Sekunden/);
  checkPinAttempt(state, now + PIN_BASE_DELAY_MS);
  state = recordPinFailure(state, now + PIN_BASE_DELAY_MS);
  assert.equal(state.lockedUntil, now + PIN_BASE_DELAY_MS + 2 * PIN_BASE_DELAY_MS);
});

test("PIN-Sperre: Wartezeit lesbar formatiert", () => {
  assert.equal(formatWait(30_000), "30 Sekunden");
  assert.equal(formatWait(4 * 60_000), "4 Minuten");
  assert.equal(formatWait(5 * 60 * 60_000), "5 Stunden");
});
