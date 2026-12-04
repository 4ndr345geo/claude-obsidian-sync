import { test } from "node:test";
import assert from "node:assert/strict";
import {
  exportConnection,
  exportEncryptedConnection,
  generatePairingPin,
  normalizePairingPin,
  PIN_SPECIALS,
  importConnection,
  importEncryptedConnection,
  isEncryptedConnection,
  WrongPinError,
} from "../src/auth";
import { makeConfigFilter } from "../src/config";
import { PIN_WORDS } from "../src/pinWords";
import { mergeJson } from "../src/merge";
import { cleanDeviceName, isSafeSyncPath } from "../src/paths";
import { SecretStore } from "../src/secrets";
import { MassDeleteError } from "../src/sync";
import { FakeDrive, buf, device } from "./fakes";

test("Pfadprüfung: normale Pfade sind erlaubt", () => {
  for (const p of ["Notiz.md", "Ordner/Unter ordner/Bild 1.png", "Äöü/日本語.md", ".obsidian/app.json",
    ".obsidian/plugins/dataview/main.js", "v1.2/Notiz.md", "a~b.md", "Notizen~2024.md"]) {
    assert.ok(isSafeSyncPath(p, ".obsidian"), p);
  }
});

test("Pfadprüfung: Ausbruch aus dem Vault und versteckte Ordner werden abgelehnt", () => {
  for (const p of ["", "/etc/passwd", "../x.md", "a/../../x.md", "a/./b.md", "a//b.md", "a\\..\\b.md",
    ".obsidian/../../x", "a/.../b.md", "a/ /b.md", "C:/Windows/x", "a/b.md::$DATA", "a\u0000b.md", "a\nb.md",
    ".Obsidian/plugins/gdrive-vault-sync/main.js", ".OBSIDIAN/app.json", ".obsidian./app.json",
    "OBSIDI~1/plugins/x/main.js", ".git/config", "Ordner/.versteckt/x.md", ".trash/x.md",
    ".obsidian/plugins/x/.git/config", ".obsidian-mobile/app.json", "x".repeat(1001)]) {
    assert.ok(!isSafeSyncPath(p, ".obsidian"), JSON.stringify(p));
  }
});

test("Filter: eigener Plugin-Ordner ist auch in anderer Schreibweise gesperrt", () => {
  const f = makeConfigFilter(".obsidian", "gdrive-vault-sync", { enabled: true, settings: true, appearance: true, plugins: true });
  for (const p of [".obsidian/plugins/GDrive-Vault-Sync/data.json", ".obsidian/Plugins/gdrive-vault-sync/main.js",
    ".obsidian/plugins/gdrive-vault-sync./main.js", ".obsidian/plugins/gdrive-vault-sync /data.json",
    ".obsidian/Workspace.json", ".obsidian/plugins/x/.GIT/config"]) assert.ok(!f(p), p);
  assert.ok(f(".obsidian/plugins/dataview/main.js"));
});

test("Dateien mit unsicherem Pfad in Google Drive werden nicht geschrieben", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop", true);
  for (const p of ["../draussen.md", ".Obsidian/plugins/gdrive-vault-sync/main.js",
    ".obsidian/plugins/GDRIVE-VAULT-SYNC/data.json", ".obsidian/../../x.json", "ok.md"]) {
    await drive.upload("f", p, buf("böse"), "Fremd");
  }
  const r = await a.sync();
  assert.equal(r.downloaded, 1);
  assert.deepEqual([...a.vault.data.keys()], ["ok.md"]);
  assert.deepEqual([...a.vault.hidden.keys()].filter((k) => !k.includes("/base/")), []);
  // … und sie werden auch nicht als "auf dem anderen Gerät gelöscht" behandelt.
  const r2 = await a.sync();
  assert.deepEqual([r2.deleted, r2.errors.length], [0, 0]);
  assert.equal([...drive.files.values()].filter((f) => f.trashed).length, 0);
});

test("Sicherheitsstopp: geleerter Drive-Ordner löscht nicht den ganzen Vault", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  for (let i = 0; i < 30; i++) a.vault.set(`n${i}.md`, buf(`Notiz ${i}`));
  await a.sync();
  for (const f of drive.files.values()) f.trashed = true;
  await assert.rejects(a.sync(), MassDeleteError);
  assert.equal(a.vault.data.size, 30);
  const r = await a.sync(true);
  assert.equal(r.deleted, 30);
  assert.equal(a.vault.data.size, 0);
});

test("Sicherheitsstopp: leerer Vault löscht nicht alles in Google Drive", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  for (let i = 0; i < 30; i++) a.vault.set(`n${i}.md`, buf(`Notiz ${i}`));
  await a.sync();
  for (const p of [...a.vault.data.keys()]) a.vault.remove(p);
  await assert.rejects(a.sync(), MassDeleteError);
  assert.equal([...drive.files.values()].filter((f) => f.trashed).length, 0);
});

test("Sicherheitsstopp greift nicht bei wenigen Löschungen", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  for (let i = 0; i < 30; i++) a.vault.set(`n${i}.md`, buf(`Notiz ${i}`));
  await a.sync();
  for (let i = 0; i < 10; i++) a.vault.remove(`n${i}.md`);
  assert.equal((await a.sync()).deleted, 10);
});

test("Verbindungscode: nur gültige Codes werden angenommen", () => {
  const c = { clientId: "id", clientSecret: "s", refreshToken: "t" };
  assert.deepEqual(importConnection(exportConnection(c)), c);
  const enc = (v: unknown) => "ODS1:" + btoa(JSON.stringify(v));
  for (const bad of ["", "ODS1:###", "ODS1:" + btoa("kein json"), enc({ a: 1 }), enc(["id", "s"]),
    enc(["id", "s", 5]), enc(["id", { x: 1 }, "t"]), enc(["", "s", "t"]), enc(["id", "s", "t", "x"]),
    enc(["id", "s", "t".repeat(5000)])]) {
    assert.throws(() => importConnection(bad), /Ungültiger Verbindungscode/, bad.slice(0, 40));
  }
});

test("Verschlüsselter Verbindungscode (ODS3): AES-GCM Roundtrip und Einmal-PIN", async () => {
  const pin = generatePairingPin();
  assert.match(pin, /^[A-Z]{3,5}[a-z]{3,5}[A-Z]{3,5}[a-z]{3,5}\d{4}[!?&@]$/);
  const c = { clientId: "client-id.apps.googleusercontent.com", clientSecret: "sec-123", refreshToken: "1//ref-tok" };
  const exported = await exportEncryptedConnection(c);
  assert.match(exported.pin, /^[A-Z]{3,5}[a-z]{3,5}[A-Z]{3,5}[a-z]{3,5}\d{4}[!?&@]$/);
  assert.ok(exported.code.startsWith("ODS3:"));
  assert.ok(isEncryptedConnection(exported.code));
  assert.ok(!exported.code.includes(c.refreshToken));
  assert.ok(!exported.code.includes(c.clientSecret));
  const decrypted = await importEncryptedConnection(exported.code, exported.pin);
  assert.deepEqual(decrypted, c);
  assert.throws(() => importConnection(exported.code), /Kopplungs-PIN erforderlich/);
});

test("Verschlüsselter Verbindungscode (ODS3): falscher PIN oder Manipulation wird abgewiesen", async () => {
  const c = { clientId: "id", clientSecret: "sec", refreshToken: "tok" };
  const { code, pin } = await exportEncryptedConnection(c, "654321");
  assert.equal(pin, "654321");
  await assert.rejects(importEncryptedConnection(code, "000000"), /Falscher Kopplungs-PIN/);
  await assert.rejects(importEncryptedConnection(code, ""), /Kopplungs-PIN eingeben/);
  const parts = code.split(".");
  parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA");
  await assert.rejects(importEncryptedConnection(parts.join("."), "654321"), /Falscher Kopplungs-PIN/);
  await assert.rejects(importEncryptedConnection("ODS2:invalid", "654321"), /Ungültiger Verbindungscode/);
  await assert.rejects(importEncryptedConnection("ODS3:invalid", "654321"), /Ungültiger Verbindungscode/);
});

test("Kopplungs-PIN: nur eine falsche PIN ist ein WrongPinError, ein kaputter Code nicht", async () => {
  const c = { clientId: "id", clientSecret: "sec", refreshToken: "tok" };
  const { code, pin } = await exportEncryptedConnection(c);
  await assert.rejects(importEncryptedConnection(code, pin + "x"), (e) => e instanceof WrongPinError);
  // Abgeschnitten, falsches Präfix, kaputte Kodierung, fehlende PIN: kein Rateversuch.
  for (const [bad, p] of [[code.slice(0, 30), pin], ["ODS3:a.b", pin], [code.replace(/\./, ".#"), pin], ["XYZ:" + code, pin], [code, ""]]) {
    await assert.rejects(importEncryptedConnection(bad, p), (e: unknown) => e instanceof Error && !(e instanceof WrongPinError), bad.slice(0, 20));
  }
});

test("Kopplungs-PIN: Groß-/Kleinschreibung, Leerzeichen und Bindestriche sind egal", async () => {
  const c = { clientId: "id", clientSecret: "sec", refreshToken: "tok" };
  const { code, pin } = await exportEncryptedConnection(c);
  const m = pin.match(/^([A-Z]+)([a-z]+)([A-Z]+)([a-z]+)(\d{4}.)$/)!;
  const typed = `${m[1].toLowerCase()} ${m[2].toUpperCase()} - ${m[3]} ${m[4]} ${m[5]}`;
  assert.deepEqual(await importEncryptedConnection(code, typed), c);
  assert.equal(normalizePairingPin(" HUT ofen-RAD mais 4721! "), "hutofenradmais4721!");
});

test("Kopplungs-PIN: Wortliste und Zufall", () => {
  assert.ok(PIN_WORDS.length > 2000);
  assert.equal(new Set(PIN_WORDS).size, PIN_WORDS.length, "keine doppelten Wörter");
  for (const w of PIN_WORDS) assert.match(w, /^[a-z]{3,5}$/, w);
  assert.ok(!PIN_SPECIALS.includes("-") && !/\s/.test(PIN_SPECIALS), "Sonderzeichen überlebt die Normalisierung");
  const words = new Set<string>();
  const specials = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const pin = generatePairingPin();
    for (const w of pin.match(/[A-Z]+|[a-z]+/g)!) {
      assert.ok(PIN_WORDS.includes(w.toLowerCase()), w);
      words.add(w.toLowerCase());
    }
    specials.add(pin.slice(-1));
    assert.ok(pin.length <= 20, pin);
  }
  assert.ok(words.size > 600, "Wörter sind breit gestreut");
  assert.equal(specials.size, PIN_SPECIALS.length);
});

test("Verbindungscode (ODS2) älterer Versionen mit 6-stelliger PIN wird weiterhin angenommen", async () => {
  // So hat Version 1.9.5 Codes erzeugt: PBKDF2-SHA256 mit 150.000 Runden, AAD "ODS2".
  const c = { clientId: "id", clientSecret: "sec", refreshToken: "tok" };
  const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode("123456"), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 150_000, hash: "SHA-256" }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode("ODS2") },
    key, new TextEncoder().encode(JSON.stringify([c.clientId, c.clientSecret, c.refreshToken]))));
  const code = `ODS2:${b64u(salt)}.${b64u(iv)}.${b64u(cipher)}`;
  assert.ok(isEncryptedConnection(code));
  assert.deepEqual(await importEncryptedConnection(code, " 123456 "), c);
  await assert.rejects(importEncryptedConnection(code, "654321"), /Falscher Kopplungs-PIN/);
});

test("Verschlüsselter Verbindungscode (ODS3): zwei Exporte erzeugen unterschiedliche Salze/IVs", async () => {
  const c = { clientId: "id", clientSecret: "sec", refreshToken: "tok" };
  const a = await exportEncryptedConnection(c, "112233");
  const b = await exportEncryptedConnection(c, "112233");
  assert.notEqual(a.code, b.code);
  assert.deepEqual(await importEncryptedConnection(a.code, "112233"), c);
  assert.deepEqual(await importEncryptedConnection(b.code, "112233"), c);
});

test("JSON-Merge: Schlüssel wie __proto__ und constructor bleiben reine Daten", () => {
  const local = '{"a":1,"x":{"k":1}}';
  const remote = '{"a":2,"constructor":"c","toString":"t","__proto__":{"polluted":true},"x":{"k":1,"__proto__":{"p":1}}}';
  const merged = JSON.parse(mergeJson(local, '{"a":1,"x":{"k":1}}', remote, true)!);
  assert.equal(merged.constructor, "c");
  assert.equal(merged.toString, "t");
  assert.ok(Object.prototype.hasOwnProperty.call(merged, "__proto__"));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(merged.a, 2);
});

test("Gerätenamen aus Google Drive werden bereinigt", () => {
  assert.equal(cleanDeviceName("Laptop"), "Laptop");
  assert.equal(cleanDeviceName("a\n> [!danger]\n[[x]] <b>"), "a  !danger x b");
  assert.equal(cleanDeviceName("../../x"), "....x");
  assert.equal(cleanDeviceName("x".repeat(200))!.length, 60);
  assert.equal(cleanDeviceName(5), undefined);
});

test("Schlüsselbund: Werte werden nur als gespeichert gemeldet, wenn sie zurückgelesen werden können", () => {
  const map = new Map<string, string>();
  const ok = { secretStorage: { setSecret: (k: string, v: string) => void map.set(k, v), getSecret: (k: string) => map.get(k) ?? null } };
  const s = new SecretStore(ok as never, "gdrive-vault-sync", "abc123");
  assert.ok(s.available);
  assert.ok(s.set("refresh-token", "geheim"));
  assert.equal(s.get("refresh-token"), "geheim");
  assert.deepEqual([...map.keys()], ["gdrive-vault-sync-abc123-refresh-token"]);
  // anderer Vault (andere installId) sieht den Wert nicht
  assert.equal(new SecretStore(ok as never, "gdrive-vault-sync", "zzz999").get("refresh-token"), "");

  const broken = { secretStorage: { setSecret: () => { throw new Error("gesperrt"); }, getSecret: () => null } };
  assert.equal(new SecretStore(broken as never, "p", "abc123").set("refresh-token", "x"), false);
  const lossy = { secretStorage: { setSecret: () => {}, getSecret: () => null } };
  assert.equal(new SecretStore(lossy as never, "p", "abc123").set("refresh-token", "x"), false);
  const old = new SecretStore({} as never, "p", "abc123");
  assert.equal(old.available, false);
  assert.equal(old.set("refresh-token", "x"), false);
});

test("Sicherheitsstopp: „Behalten und wiederherstellen“ lädt alles wieder hoch statt zu löschen", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  for (let i = 0; i < 30; i++) a.vault.set(`n${i}.md`, buf(`Notiz ${i}`));
  await a.sync();
  for (const f of drive.files.values()) f.trashed = true;
  const err = await a.sync().then(() => null, (e) => e);
  assert.ok(err instanceof MassDeleteError);
  assert.equal(err.paths.length, 30);
  await a.engine.keepInsteadOfDelete(err.paths);
  const r = await a.sync();
  assert.deepEqual([r.uploaded, r.deleted], [30, 0]);
  assert.equal(a.vault.data.size, 30);
});

test("Sicherheitsstopp für Einstellungsdateien ab 10 Dateien, darunter normales Löschen", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop", true), b = device(drive, "Handy", true);
  for (let i = 0; i < 4; i++) for (const f of ["main.js", "manifest.json", "styles.css"]) a.vault.setHidden(`.obsidian/plugins/p${i}/${f}`, f);
  for (let i = 0; i < 40; i++) a.vault.set(`n${i}.md`, buf(`${i}`));
  await a.sync(); await b.sync();
  // ein Plugin deinstalliert: 3 Dateien – kein Stopp
  for (const f of ["main.js", "manifest.json", "styles.css"]) a.vault.hidden.delete(`.obsidian/plugins/p0/${f}`);
  await a.sync();
  assert.equal((await b.sync()).deleted, 3);
  // drei weitere auf einmal: 9 Dateien – kein Stopp
  for (let i = 1; i < 4; i++) for (const f of ["main.js", "manifest.json", "styles.css"]) b.vault.hidden.delete(`.obsidian/plugins/p${i}/${f}`);
  assert.equal((await b.sync()).deleted, 9);
  // 10 Snippets auf einmal gelöscht: Stopp
  for (let i = 0; i < 10; i++) a.vault.setHidden(`.obsidian/snippets/s${i}.css`, "x");
  await a.sync(); await b.sync();
  for (let i = 0; i < 10; i++) b.vault.hidden.delete(`.obsidian/snippets/s${i}.css`);
  const err = await b.sync().then(() => null, (e) => e);
  assert.ok(err instanceof MassDeleteError && err.config);
  assert.deepEqual([err.local, err.remote], [0, 10]);
  assert.equal([...drive.files.values()].filter((f) => f.trashed && f.path.includes("snippets")).length, 0);
});
