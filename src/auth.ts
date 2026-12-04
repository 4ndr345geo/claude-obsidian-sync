import { Platform, requestUrl } from "obsidian";
import type { Credentials } from "./drive";
import { PIN_WORDS } from "./pinWords";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export type DriveScope = "drive" | "drive.file";

/** Sees all files in Google Drive, including files/folders created directly in Drive or by tools like Claude. */
export const SCOPE_DRIVE = "https://www.googleapis.com/auth/drive";
/** Only files created by this plugin are visible to it – external Drive files remain invisible. */
export const SCOPE_DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
/** Default scope used for desktop OAuth authorization. */
export const SCOPE = SCOPE_DRIVE;

export function scopeUrl(mode: DriveScope): string {
	return mode === "drive.file" ? SCOPE_DRIVE_FILE : SCOPE_DRIVE;
}

function base64url(bytes: Uint8Array): string {
	let s = "";
	bytes.forEach((b) => (s += String.fromCharCode(b)));
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Desktop OAuth flow: opens the browser, receives the code on a temporary
 * local web server (127.0.0.1) and exchanges it for a refresh token.
 */
export async function authorizeDesktop(
	clientId: string,
	clientSecret: string,
	scope: string = SCOPE_DRIVE
): Promise<string> {
	if (!Platform.isDesktopApp) {
		throw new Error("Die Anmeldung ist nur am Computer möglich. Nutze auf dem Handy den Verbindungscode.");
	}
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	const http = require("http") as typeof import("http");

	const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
	const challenge = base64url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
	);
	const state = base64url(crypto.getRandomValues(new Uint8Array(16)));

	const { code, redirectUri } = await new Promise<{ code: string; redirectUri: string }>(
		(resolve, reject) => {
			const server = http.createServer((req, res) => {
				const url = new URL(req.url ?? "/", "http://127.0.0.1");
				if (url.pathname !== "/callback") {
					res.writeHead(404).end();
					return;
				}
				// Requests without our random state do not come from the login we
				// started: answer them, but keep waiting for the real one.
				if (req.method !== "GET" || url.searchParams.get("state") !== state) {
					res.writeHead(400).end();
					return;
				}
				const ok = !!url.searchParams.get("code");
				res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
				res.end(
					ok
						? "<h2>Verbunden ✓</h2><p>Du kannst dieses Fenster schließen und zu Obsidian zurückkehren.</p>"
						: "<h2>Anmeldung fehlgeschlagen</h2><p>Bitte in Obsidian erneut versuchen.</p>"
				);
				clearTimeout(timer);
				server.close();
				if (ok) resolve({ code: url.searchParams.get("code")!, redirectUri });
				else reject(new Error(url.searchParams.get("error") ?? "Anmeldung abgebrochen"));
			});
			let redirectUri = "";
			const timer = setTimeout(() => {
				server.close();
				reject(new Error("Zeitüberschreitung bei der Anmeldung."));
			}, 5 * 60_000);
			server.listen(0, "127.0.0.1", () => {
				const addr = server.address();
				const port = typeof addr === "object" && addr ? addr.port : 0;
				redirectUri = `http://127.0.0.1:${port}/callback`;
				const params = new URLSearchParams({
					client_id: clientId,
					redirect_uri: redirectUri,
					response_type: "code",
					scope,
					access_type: "offline",
					prompt: "consent",
					code_challenge: challenge,
					code_challenge_method: "S256",
					state,
				});
				window.open(`${AUTH_URL}?${params.toString()}`);
			});
			server.on("error", (err) => {
				clearTimeout(timer);
				reject(err);
			});
		}
	);

	const res = await requestUrl({
		url: TOKEN_URL,
		method: "POST",
		contentType: "application/x-www-form-urlencoded",
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: clientSecret,
			code,
			code_verifier: verifier,
			grant_type: "authorization_code",
			redirect_uri: redirectUri,
		}).toString(),
		throw: false,
	});
	if (res.status !== 200 || !res.json.refresh_token) {
		throw new Error(`Token-Austausch fehlgeschlagen (${res.status}).`);
	}
	return res.json.refresh_token;
}

const CODE_PREFIX_V1 = "ODS1:";
const SALT_BYTES = 16;
const IV_BYTES = 12;

/**
 * Encrypted code formats. New codes are always ODS3; ODS2 codes from older
 * plugin versions can still be imported.
 *
 * - ODS2: 6-digit PIN, PBKDF2-SHA256 with 150,000 iterations
 * - ODS3: word PIN like "HUTofenRADmais4721!" (see generatePairingPin, about 54.8 bits),
 *         PBKDF2-SHA256 with 600,000 iterations
 */
interface EncryptedFormat {
	prefix: string;
	iterations: number;
	aad: Uint8Array;
	/** Brings the typed PIN into the form that was used for encryption. */
	normalizePin(pin: string): string;
}
const FORMAT_V2: EncryptedFormat = {
	prefix: "ODS2:",
	iterations: 150_000,
	aad: new TextEncoder().encode("ODS2"),
	normalizePin: (pin) => pin.trim(),
};
const FORMAT_V3: EncryptedFormat = {
	prefix: "ODS3:",
	iterations: 600_000,
	aad: new TextEncoder().encode("ODS3"),
	normalizePin: (pin) => normalizePairingPin(pin),
};
const ENCRYPTED_FORMATS = [FORMAT_V3, FORMAT_V2];

function encryptedFormatOf(code: string): EncryptedFormat | undefined {
	return ENCRYPTED_FORMATS.find((f) => code.startsWith(f.prefix));
}

/** Number of random words in a pairing PIN. */
export const PIN_WORD_COUNT = 4;
/** The words of one PIN have at most this many letters together, so a PIN has at most 20 characters. */
export const PIN_MAX_WORD_LETTERS = 15;
/** Number of random digits after the words. */
export const PIN_DIGITS = 4;
/** Special characters at the end of a PIN: on the first symbol page of phone keyboards. */
export const PIN_SPECIALS = "!?&@";

/**
 * The case pattern of a PIN (words 1 and 3 in capitals, 2 and 4 in small
 * letters) only shows where words begin; it is fixed and therefore adds no
 * security. Typed PINs are compared in small letters without spaces and
 * dashes, so "hut ofen rad mais 4721!" works just like "HUTofenRADmais4721!".
 */
export function normalizePairingPin(pin: string): string {
	return pin.toLowerCase().replace(/[\s-]+/g, "");
}

function decodeBase64Url(input: string): Uint8Array {
	if (!/^[A-Za-z0-9_-]+$/.test(input)) {
		throw new Error("Ungültiger Verbindungscode.");
	}
	const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
	const bin = atob(padded);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function validateCredentialsTuple(parsed: unknown): Credentials {
	if (!Array.isArray(parsed) || parsed.length !== 3 || parsed.some((v) => typeof v !== "string")) {
		throw new Error("Ungültiger Verbindungscode.");
	}
	const [clientId, clientSecret, refreshToken] = parsed as string[];
	// eslint-disable-next-line no-control-regex
	const hasControl = (v: string) => /[\u0000-\u001f\u007f]/.test(v);
	if (!clientId || !refreshToken || hasControl(clientId) || hasControl(clientSecret) || hasControl(refreshToken)) {
		throw new Error("Ungültiger Verbindungscode.");
	}
	return { clientId, clientSecret, refreshToken };
}

/** Uniformly distributed random integer in [0, n) from WebCrypto (rejection sampling, no modulo bias). */
function randomBelow(n: number): number {
	const limit = Math.floor(0x1_0000_0000 / n) * n;
	const buf = new Uint32Array(1);
	for (;;) {
		crypto.getRandomValues(buf);
		if (buf[0] < limit) return buf[0] % n;
	}
}

/**
 * Generates a pairing PIN like "HUTofenRADmais4721!" with at most 20 characters:
 * 4 random words from PIN_WORDS with at most 15 letters together (about 770
 * billion combinations, all equally likely), 4 random digits and one of
 * PIN_SPECIALS – about 54.8 bits, all from WebCrypto's CSPRNG.
 */
export function generatePairingPin(): string {
	let words: string[];
	do {
		words = Array.from({ length: PIN_WORD_COUNT }, () => PIN_WORDS[randomBelow(PIN_WORDS.length)]);
		// Rejecting too long combinations keeps every allowed combination equally likely.
	} while (words.join("").length > PIN_MAX_WORD_LETTERS);
	const text = words.map((w, i) => (i % 2 === 0 ? w.toUpperCase() : w)).join("");
	const digits = String(randomBelow(10 ** PIN_DIGITS)).padStart(PIN_DIGITS, "0");
	return text + digits + PIN_SPECIALS[randomBelow(PIN_SPECIALS.length)];
}

async function deriveAesKey(
	pin: string,
	salt: Uint8Array,
	iterations: number,
	usage: "encrypt" | "decrypt"
): Promise<CryptoKey> {
	const keyMaterial = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(pin),
		"PBKDF2",
		false,
		["deriveKey"]
	);
	return crypto.subtle.deriveKey(
		{ name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
		keyMaterial,
		{ name: "AES-GCM", length: 256 },
		false,
		[usage]
	);
}

/**
 * The code is well-formed, but decrypting it with the given PIN failed. AES-GCM
 * cannot tell a wrong PIN from a damaged ciphertext, so both end up here; every
 * other problem with the code (wrong prefix, bad encoding, wrong lengths) is a
 * plain Error and does not count as a wrong PIN.
 */
export class WrongPinError extends Error {
	constructor() {
		super("Falscher Kopplungs-PIN oder beschädigter Verbindungscode.");
		this.name = "WrongPinError";
	}
}

/** Returns true if the string is an encrypted (ODS2/ODS3) pairing code requiring a PIN. */
export function isEncryptedConnection(code: string): boolean {
	return encryptedFormatOf(code.trim()) !== undefined;
}

/**
 * Encrypts Google credentials with AES-256-GCM using a key derived from a one-time PIN (PBKDF2-SHA256).
 * Safe to render as QR code or copy to clipboard as long as the PIN stays separate.
 */
export async function exportEncryptedConnection(
	c: Credentials,
	pin?: string
): Promise<{ code: string; pin: string }> {
	const format = FORMAT_V3;
	// The PIN is shown as generated ("HUTofenRADmais4721!"); the key uses its normalised form.
	const displayPin = (pin ?? generatePairingPin()).trim();
	const resolvedPin = format.normalizePin(displayPin);
	if (resolvedPin.length < 4) {
		throw new Error("Kopplungs-PIN muss mindestens 4 Zeichen lang sein.");
	}
	const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const key = await deriveAesKey(resolvedPin, salt, format.iterations, "encrypt");
	const plaintext = new TextEncoder().encode(JSON.stringify([c.clientId, c.clientSecret, c.refreshToken]));
	const cipherBuf = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: format.aad as BufferSource },
		key,
		plaintext
	);
	const cipherBytes = new Uint8Array(cipherBuf);
	const code = `${format.prefix}${base64url(salt)}.${base64url(iv)}.${base64url(cipherBytes)}`;
	return { code, pin: displayPin };
}

/** Decrypts and validates an ODS2/ODS3 pairing code using the provided PIN. */
export async function importEncryptedConnection(code: string, pin: string): Promise<Credentials> {
	const trimmed = code.trim();
	const format = encryptedFormatOf(trimmed);
	if (!format || trimmed.length > 4000) {
		throw new Error("Ungültiger Verbindungscode.");
	}
	const trimmedPin = format.normalizePin(pin);
	if (!trimmedPin) {
		throw new Error("Bitte Kopplungs-PIN eingeben.");
	}
	const parts = trimmed.slice(format.prefix.length).split(".");
	if (parts.length !== 3) {
		throw new Error("Ungültiger Verbindungscode.");
	}
	let salt: Uint8Array;
	let iv: Uint8Array;
	let cipherBytes: Uint8Array;
	try {
		salt = decodeBase64Url(parts[0]);
		iv = decodeBase64Url(parts[1]);
		cipherBytes = decodeBase64Url(parts[2]);
	} catch {
		throw new Error("Ungültiger Verbindungscode.");
	}
	if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || cipherBytes.length < 17) {
		throw new Error("Ungültiger Verbindungscode.");
	}
	let plainBuf: ArrayBuffer;
	try {
		const key = await deriveAesKey(trimmedPin, salt, format.iterations, "decrypt");
		plainBuf = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: iv as BufferSource, additionalData: format.aad as BufferSource },
			key,
			cipherBytes as BufferSource
		);
	} catch {
		throw new WrongPinError();
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(plainBuf));
	} catch {
		throw new Error("Ungültiger Verbindungscode.");
	}
	return validateCredentialsTuple(parsed);
}

/** Legacy unencrypted connection code format (kept for backward compatibility on import). */
export function exportConnection(c: Credentials): string {
	return CODE_PREFIX_V1 + btoa(JSON.stringify([c.clientId, c.clientSecret, c.refreshToken]));
}

export function importConnection(code: string): Credentials {
	const trimmed = code.trim();
	if (isEncryptedConnection(trimmed)) {
		throw new Error("Für diesen verschlüsselten Verbindungscode ist ein Kopplungs-PIN erforderlich.");
	}
	if (!trimmed.startsWith(CODE_PREFIX_V1)) throw new Error("Ungültiger Verbindungscode.");
	if (trimmed.length > 4000) throw new Error("Ungültiger Verbindungscode.");
	let parsed: unknown;
	try {
		parsed = JSON.parse(atob(trimmed.slice(CODE_PREFIX_V1.length)));
	} catch {
		throw new Error("Ungültiger Verbindungscode.");
	}
	return validateCredentialsTuple(parsed);
}
