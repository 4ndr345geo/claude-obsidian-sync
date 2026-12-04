import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanFolderName, defaultSettings, normalizeSettings, normalizeState, trimSlashes } from "../src/settings";

const defaults = defaultSettings("Vault", "Laptop", false);

test("Einstellungen: leere oder kaputte data.json ergibt Standardwerte", () => {
  for (const stored of [undefined, null, 42, "text", [1, 2]]) {
    const s = normalizeSettings(stored, defaults, ".obsidian");
    assert.equal(s.folderName, "Obsidian – Vault");
    assert.equal(s.deviceName, "Laptop");
    assert.equal(s.autoSyncMinutes, 2);
    assert.match(s.installId, /^[a-z0-9]{6,32}$/);
    assert.deepEqual(s.config, defaults.config);
  }
});

test("Einstellungen: falsche Typen und Wertebereiche fallen auf Standard zurück", () => {
  const s = normalizeSettings(
    {
      autoSyncMinutes: 99, backupKeepDays: 0, backupMaxMB: 1, maxFileMB: 5, syncOnStartup: "ja",
      driveScope: "everything", grantedScope: "admin", logFolder: "../außerhalb", installId: "x",
      folderName: "\u0007  ", accountEmail: 7, config: { enabled: "true", plugins: false },
    },
    defaults,
    ".obsidian"
  );
  assert.equal(s.autoSyncMinutes, 2);
  assert.equal(s.backupKeepDays, 30);
  assert.equal(s.backupMaxMB, 300);
  assert.equal(s.maxFileMB, 2000);
  assert.equal(s.syncOnStartup, true);
  assert.equal(s.driveScope, "drive");
  assert.equal(s.grantedScope, "");
  assert.equal(s.logFolder, "Sync-Protokoll");
  assert.notEqual(s.installId, "x");
  assert.equal(s.folderName, "Obsidian – Vault");
  assert.equal(s.accountEmail, "");
  assert.deepEqual(s.config, { enabled: false, settings: true, appearance: true, plugins: false });
});

test("Einstellungen: gültige Werte bleiben erhalten", () => {
  const stored = {
    autoSyncMinutes: 0, backupKeepDays: 90, maxFileMB: 50, driveScope: "drive.file", grantedScope: "drive",
    logFolder: "/Protokolle/", installId: "abc123", folderName: "Mein Vault", clientId: "id",
    accountEmail: " luke@example.com\n",
  };
  const s = normalizeSettings(stored, defaults, ".obsidian");
  assert.equal(s.autoSyncMinutes, 0);
  assert.equal(s.backupKeepDays, 90);
  assert.equal(s.maxFileMB, 50);
  assert.equal(s.driveScope, "drive.file");
  assert.equal(s.grantedScope, "drive");
  assert.equal(s.logFolder, "/Protokolle/");
  assert.equal(s.installId, "abc123");
  assert.equal(s.folderName, "Mein Vault");
  assert.equal(s.clientId, "id");
  assert.equal(s.accountEmail, "luke@example.com");
  assert.equal(stored.logFolder, "/Protokolle/", "Eingabe wird nicht verändert");
});

test("Sync-Zustand: kaputte Felder werden ersetzt", () => {
  const st = normalizeState({ base: [], cache: "x", folderId: 1, folderName: "F", failures: null });
  assert.deepEqual(st.base, {});
  assert.deepEqual(st.cache, {});
  assert.equal(st.folderId, "");
  assert.equal(st.folderName, "F");
  assert.deepEqual(st.failures, {});
  assert.deepEqual(normalizeState(undefined), { base: {}, cache: {}, folderId: "", folderName: "", failures: {} });
});

test("Hilfsfunktionen für Ordnernamen", () => {
  assert.equal(trimSlashes("//a/b//"), "a/b");
  assert.equal(cleanFolderName("  Vault\u0000\n "), "Vault");
  assert.equal(cleanFolderName(5), "");
  assert.equal(cleanFolderName("x".repeat(300)).length, 200);
});
