import { test } from "node:test";
import assert from "node:assert/strict";
import { addEntry, formatEntry, logPath, makeLogMatcher, stripLogWikiLinks } from "../src/log";
import type { SyncResult } from "../src/sync";
import { FakeDrive, buf, device } from "./fakes";

const isLog = makeLogMatcher("Sync-Protokoll");
const result = (events: SyncResult["events"], extra: Partial<SyncResult> = {}): SyncResult => ({
  uploaded: 0, downloaded: 0, deleted: 0, merged: 0, marked: [], conflicts: [], errors: [],
  configChanged: false, events, ...extra,
});

test("kein Eintrag, wenn nichts passiert ist oder nur Protokolle übertragen wurden", () => {
  assert.equal(formatEntry(new Date(), 100, result([]), null, isLog), null);
  assert.equal(formatEntry(new Date(), 100, result([{ kind: "down", path: "Sync-Protokoll/iPad.md" }]), null, isLog), null);
});

test("Eintrag: standardmäßig ohne Wiki-Links (schont Graphensicht), optional mit Wiki-Links", () => {
  const events: SyncResult["events"] = [
    { kind: "up", path: "Projekte/Idee.md" },
    { kind: "marked", path: "Einkauf.md" },
    { kind: "error", path: "bild.png", detail: "Google Drive Fehler 403" },
    { kind: "down", path: ".obsidian/app.json" },
  ];
  const e = formatEntry(new Date(2026, 10, 5, 14, 3, 12), 2100, result(events), null, isLog)!;
  const lines = e.split("\n");
  assert.equal(lines[0], "## 05.11.2026 14:03:12 · ❌ 2,1 s");
  assert.equal(lines[1], "- ↑ 1 · ↓ 1 · ⚠ 1 · ❌ 1");
  assert.equal(lines[2], "- ❌ Fehler: `bild.png` – `Google Drive Fehler 403`");
  assert.equal(lines[3], "- ⚠ Konflikt in der Notiz markiert: `Einkauf.md`");
  assert.ok(e.includes("↓ heruntergeladen: `.obsidian/app.json`"));
  assert.ok(e.includes("↑ hochgeladen: `Projekte/Idee.md`"));
  assert.ok(!e.includes("[["));

  const withLinks = formatEntry(new Date(2026, 10, 5, 14, 3, 12), 2100, result(events), null, isLog, true)!;
  assert.ok(withLinks.includes("- ⚠ Konflikt in der Notiz markiert: [[Einkauf]]"));
  assert.ok(withLinks.includes("↑ hochgeladen: [[Projekte/Idee]]"));
});

test("Abbruch wird protokolliert", () => {
  const e = formatEntry(new Date(), 50, null, "Anmeldung bei Google fehlgeschlagen (400)", isLog)!;
  assert.match(e, /❌ Synchronisierung abgebrochen: `Anmeldung bei Google fehlgeschlagen/);
});

test("neueste Einträge oben, alte werden entfernt und bestehende Links bleiben standardmäßig erhalten", () => {
  let text = "";
  for (let i = 1; i <= 300; i++) text = addEntry(text, `## Eintrag ${i}\n- ↑ 1`, "iPad", 100);
  const entries = text.match(/^## Eintrag \d+$/gm)!;
  assert.equal(entries[0], "## Eintrag 300");
  assert.ok(text.split("\n").length <= 110);
  assert.equal(text.match(/^# Sync-Protokoll – iPad$/gm)!.length, 1, "Kopfzeile nur einmal");

  const withCustomAndLinks =
    "# Sync-Protokoll – Laptop\n\n" +
    "> Neueste Einträge oben. Diese Datei schreibt nur das Gerät „Laptop“. Ältere Einträge werden automatisch entfernt. Einträge entstehen nur, wenn etwas übertragen wurde oder ein Fehler auftrat.\n\n" +
    "Eigener Verweis: [[Projektübersicht]]\n\n" +
    "## 01.01.2026 12:00:00 · ✓ 1,0 s\n" +
    "- ↑ hochgeladen: [[Projekte/Idee]]\n" +
    "- ⚠ Konfliktkopie angelegt: [[Einkauf (Konflikt)]] (von [[Einkauf]])\n" +
    "- ⚠ Konfliktkopie angelegt: `bild (Konflikt).png` (von [[bild]])\n";

  const preserved = addEntry(
    withCustomAndLinks,
    "## 02.01.2026 12:00:00 · ✓ 0,5 s\n- ↑ hochgeladen: `Neu.md`",
    "Laptop [[Evil]]\n<script>"
  );
  assert.ok(!preserved.includes("<script>"));
  assert.ok(preserved.includes("Eigener Verweis: [[Projektübersicht]]"), "eigener Link im Kopfbereich bleibt");
  assert.ok(preserved.includes("- ↑ hochgeladen: [[Projekte/Idee]]"), "bestehende Wiki-Links bleiben");
  assert.ok(preserved.includes("- ⚠ Konfliktkopie angelegt: [[Einkauf (Konflikt)]] (von [[Einkauf]])"));

  const cleaned = addEntry(
    withCustomAndLinks,
    "## 02.01.2026 12:00:00 · ✓ 0,5 s\n- ↑ hochgeladen: `Neu.md`",
    "Laptop",
    undefined,
    true
  );
  assert.ok(cleaned.includes("- ↑ hochgeladen: `Projekte/Idee.md`"));
  assert.ok(cleaned.includes("- ⚠ Konfliktkopie angelegt: `Einkauf (Konflikt).md` (von `Einkauf.md`)"));
  assert.ok(cleaned.includes("- ⚠ Konfliktkopie angelegt: `bild (Konflikt).png` (von `bild.md`)"));
  assert.equal(stripLogWikiLinks("- ↑ hochgeladen: [[Notiz]]"), "- ↑ hochgeladen: `Notiz.md`");
});

test("Dateiname aus Gerätenamen", () => {
  assert.equal(logPath("Sync-Protokoll/", "Andreas' iPad: Pro"), "Sync-Protokoll/Andreas' iPad Pro.md");
});

test("zwei Geräte mit Protokoll schaukeln sich nicht gegenseitig auf", async () => {
  const drive = new FakeDrive();
  const devs = [device(drive, "Laptop"), device(drive, "iPad")];
  let writes = 0;
  // Same as the plugin: write the own log after every sync, if there is something to log.
  const syncAndLog = async (d: (typeof devs)[number]) => {
    const r = await d.sync();
    const entry = formatEntry(new Date(), 10, r, null, isLog);
    if (!entry) return;
    writes++;
    const p = logPath("Sync-Protokoll", d.name);
    d.vault.set(p, buf(addEntry(d.vault.text(p) ?? "", entry, d.name)));
  };
  devs[0].vault.set("Notiz.md", buf("Hallo"));
  for (let round = 0; round < 6; round++) for (const d of devs) await syncAndLog(d);
  assert.equal(writes, 2, "genau ein Eintrag pro Gerät (Laptop: ↑, iPad: ↓)");
  for (const d of devs) {
    assert.ok(d.vault.text("Sync-Protokoll/Laptop.md")?.includes("↑ hochgeladen: `Notiz.md`"), d.name);
    assert.ok(d.vault.text("Sync-Protokoll/iPad.md")?.includes("↓ heruntergeladen: `Notiz.md`"), d.name);
  }
});

test("Protokolleintrag nennt die Plugin-Version des Geräts", () => {
  const isLog = () => false;
  const r = { uploaded: 1, downloaded: 0, deleted: 0, merged: 0, marked: [], conflicts: [], errors: [], configChanged: false,
    events: [{ kind: "up" as const, path: "a.md" }], held: 0, backedUp: 0 };
  const e = formatEntry(new Date(2026, 11, 18, 17, 0, 0), 1500, r, null, isLog, false, "1.11.2")!;
  assert.match(e.split("\n")[0], / · ✓ 1,5 s · v1\.11\.2$/);
  const bad = formatEntry(new Date(), 10, null, "Fehler", isLog, false, "1.0`<b>](x)")!;
  assert.match(bad.split("\n")[0], / · v1\.0bx$/);
  assert.doesNotMatch(formatEntry(new Date(), 10, r, null, isLog)!.split("\n")[0], / · v/);
});

test("Start-Eintrag: wird vom End-Eintrag ersetzt, liegen gebliebene gelten als nicht beendet", async () => {
  const { formatStartEntry, settleStartEntries } = await import("../src/log");
  const t1 = new Date(2026, 11, 18, 17, 11, 0), t2 = new Date(2026, 11, 18, 17, 30, 0);
  const planned = { up: 85, down: 0, conflicts: 50, delLocal: 0, delRemote: 0, rebase: true, waiting: 3 };
  const s1 = formatStartEntry(t1, planned, "1.11.2");
  assert.match(s1, /^## 18\.12\.2026 17:11:00 · ⏳ läuft … · v1\.11\.2\n- geplant: ↑ 85 · 🔀\/⚠ 50\n- 🔁 Abgleich ohne Sync-Stand\n- ⏸ 3/);
  let log = addEntry("", "## 18.12.2026 17:05:03 · ✓ 2,1 s\n- ↑ 1", "iPad");
  log = addEntry(log, s1, "iPad");
  // App wird geschlossen: kein End-Eintrag. Der nächste Lauf startet:
  const s2 = formatStartEntry(t2, { ...planned, rebase: false, waiting: 0 }, "1.11.2");
  log = addEntry(settleStartEntries(log, null), s2, "iPad");
  assert.match(log, /17:11:00 · ⚠ nicht beendet/);
  assert.match(log, /17:30:00 · ⏳ läuft/);
  // Lauf 2 endet normal: sein Start-Eintrag weicht dem End-Eintrag.
  log = addEntry(settleStartEntries(log, t2), "## 18.12.2026 17:30:00 · ✓ 3,0 s\n- ↑ 85", "iPad");
  assert.equal((log.match(/17:30:00/g) ?? []).length, 1);
  assert.doesNotMatch(log, /⏳/);
  assert.match(log, /17:11:00 · ⚠ nicht beendet[\s\S]*17:05:03 · ✓/);
  assert.ok(log.startsWith("# Sync-Protokoll – iPad"));
});

test("Start-Hook: nur bei echter Arbeit, nicht bei ruhigen Läufen", async () => {
  const { FakeDrive, buf, device } = await import("./fakes");
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  const calls: unknown[] = [];
  const eng = a.engine as unknown as { settings: () => Record<string, unknown> };
  const orig = eng.settings.bind(a.engine);
  eng.settings = () => ({ ...orig(), onStart: async (p: unknown) => { calls.push(p); } });
  a.vault.set("n.md", buf("x"));
  await a.sync();
  assert.equal(calls.length, 1);
  assert.equal((calls[0] as { up: number }).up, 1);
  await a.sync();
  assert.equal(calls.length, 1, "ruhiger Lauf: kein Start-Eintrag");
});

test("Kopf steht nur einmal, Elternlink in der ersten Zeile bleibt (Vorfall iPad 18.12.)", () => {
  const kopf = "# Sync-Protokoll – iPad\n\n> Neueste Einträge oben. Diese Datei schreibt nur das Gerät „iPad“. Ältere Einträge werden automatisch entfernt. Einträge entstehen nur, wenn etwas übertragen wurde oder ein Fehler auftrat.\n";
  // So sah die Datei aus: Plugin-Kopf, darunter Elternlink und alter Kopf noch einmal.
  const doppelt = `${kopf}\n[[Sync-Protokoll]]\n${kopf}\n## 18.12.2026 17:05:03 · ✓ 2,1 s\n- ↑ 1\n`;
  const out = addEntry(doppelt, "## 18.12.2026 18:45:35 · ✓ 1,5 s\n- ↓ 1", "iPad");
  assert.equal((out.match(/^# Sync-Protokoll/gm) ?? []).length, 1);
  assert.equal((out.match(/Neueste Einträge oben/g) ?? []).length, 1);
  assert.equal((out.match(/\[\[Sync-Protokoll\]\]/g) ?? []).length, 1);
  // Elternlink oben (Vault-Regel), danach der Kopf.
  assert.ok(out.startsWith("[[Sync-Protokoll]]\n# Sync-Protokoll – iPad\n"), out.slice(0, 80));
  // Stabil: ein weiterer Eintrag ändert am Kopf nichts mehr.
  const again = addEntry(out, "## 18.12.2026 19:00:00 · ✓ 1,0 s\n- ↓ 1", "iPad");
  assert.equal(again.slice(0, again.indexOf("\n## ")), out.slice(0, out.indexOf("\n## ")));
  // Wie die Laptop-Kopie: Elternlink zuerst, dann Kopf – bleibt genau so.
  const laptop = `[[Sync-Protokoll]]\n${kopf}\n## 18.12.2026 17:05:03 · ✓ 2,1 s\n- ↑ 1\n`;
  const l2 = addEntry(laptop, "## 18.12.2026 18:45:35 · ✓ 1,5 s\n- ↓ 1", "iPad");
  assert.ok(l2.startsWith("[[Sync-Protokoll]]\n# Sync-Protokoll – iPad\n\n> Neueste"));
  assert.equal((l2.match(/^# Sync-Protokoll/gm) ?? []).length, 1);
});
