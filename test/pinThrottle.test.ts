import { test } from "node:test";
import assert from "node:assert/strict";
import { WrongPinError } from "../src/auth";
import {
  decryptWithPinThrottle,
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

test("PIN-Sperre: zurückgestellte Uhr verlängert die Wartezeit nicht über das Maximum", () => {
  const now = 1_000_000_000;
  // Gesperrt bis "jetzt + Maximum"; dann wird die Uhr um 10 Tage zurückgestellt.
  const state = { failures: 50, lockedUntil: now + PIN_MAX_DELAY_MS };
  const earlier = now - 10 * 24 * 60 * 60_000;
  assert.throws(() => checkPinAttempt(state, earlier), /Nächster Versuch in 24 Stunden/);
  assert.throws(() => checkPinAttempt(state, now + PIN_MAX_DELAY_MS - 1));
  checkPinAttempt(state, now + PIN_MAX_DELAY_MS);
});

test("PIN-Sperre: nur falsche PINs zählen, kaputte Codes nicht; Erfolg setzt zurück", async () => {
  let state = { failures: 0, lockedUntil: 0 };
  const save = async (next: typeof state) => { state = next; };
  const now = () => 5_000_000;
  // Kaputter Code: Fehler wird durchgereicht, Zähler bleibt bei 0.
  for (let i = 0; i < 10; i++) {
    await assert.rejects(decryptWithPinThrottle(state, async () => { throw new Error("Ungültiger Verbindungscode."); }, save, now),
      /Ungültiger Verbindungscode/);
  }
  assert.deepEqual(state, { failures: 0, lockedUntil: 0 });
  // Falsche PINs zählen; ab der vierten wird gesperrt.
  for (let i = 0; i < PIN_FREE_ATTEMPTS; i++) {
    await assert.rejects(decryptWithPinThrottle(state, async () => { throw new WrongPinError(); }, save, now), /Falscher Kopplungs-PIN/);
  }
  assert.equal(state.failures, PIN_FREE_ATTEMPTS);
  assert.equal(state.lockedUntil, now() + PIN_BASE_DELAY_MS);
  await assert.rejects(decryptWithPinThrottle(state, async () => "ok", save, now), /Zu viele falsche PINs/);
  // Nach Ablauf: richtige PIN klappt und setzt den Zähler zurück.
  const later = () => now() + PIN_BASE_DELAY_MS;
  assert.equal(await decryptWithPinThrottle(state, async () => "ok", save, later), "ok");
  assert.deepEqual(state, { failures: 0, lockedUntil: 0 });
});
