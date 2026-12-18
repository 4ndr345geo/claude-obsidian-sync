import { test } from "node:test";
import assert from "node:assert/strict";
import { DriveError } from "../src/drive";
import { formatEntry } from "../src/log";
import { FakeDrive, buf, device } from "./fakes";

/**
 * Vorfall 18.12.2026: Ein Gerät (iPad) war wochenlang nicht synchron und verlor
 * nach dem Update/Neu-Verbinden seinen Sync-Stand (state.base leer). Der nächste
 * Lauf behandelte jede abweichende Notiz als Konflikt ohne Basis (alte Fassung in
 * aktuelle Notizen gemischt) und lud jede nur dort vorhandene Datei hoch – auch
 * solche, die auf den anderen Geräten längst gelöscht waren.
 */
function staleDevice() {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  const b = device(drive, "iPad");
  for (let i = 0; i < 30; i++) a.vault.set(`Notizen/n${i}.md`, buf(`# Notiz ${i}\nalter Stand\nZeile 3\nZeile 4`));
  return { drive, a, b };
}

async function divergeWhileOffline(a: ReturnType<typeof device>) {
  // Auf dem Laptop geht die Arbeit weiter: 12 Notizen geändert, 8 gelöscht.
  for (let i = 0; i < 12; i++) a.vault.set(`Notizen/n${i}.md`, buf(`# Notiz ${i}\nneuer Stand vom Laptop\nZeile 3\nZeile 4`));
  for (let i = 22; i < 30; i++) a.vault.remove(`Notizen/n${i}.md`);
  await a.sync();
}

function assertNoDamage(a: ReturnType<typeof device>, b: ReturnType<typeof device>, drive: FakeDrive) {
  for (let i = 0; i < 12; i++) {
    const t = b.vault.text(`Notizen/n${i}.md`)!;
    assert.ok(t.includes("neuer Stand vom Laptop"), `n${i}: Fassung aus Drive übernommen`);
    assert.ok(!t.includes("alter Stand"), `n${i}: alte Fassung nicht hineingemischt`);
    assert.doesNotMatch(t, /Sync-Konflikt/);
    assert.equal(a.vault.text(`Notizen/n${i}.md`), t, `n${i}: Laptop unverändert`);
  }
  const remote = [...drive.files.values()].filter((f) => !f.trashed).map((f) => f.path);
  for (let i = 22; i < 30; i++) {
    assert.ok(!remote.includes(`Notizen/n${i}.md`), `n${i}: gelöschte Notiz nicht wieder hochgeladen`);
    assert.equal(a.vault.text(`Notizen/n${i}.md`), undefined, `n${i}: auf dem Laptop nicht wiederbelebt`);
  }
}

test("Vorfall 18.12.: Sync-Stand nach anderem Ordnernamen verloren – keine Mischung, keine Wiederbelebung", async () => {
  const { drive, a, b } = staleDevice();
  await a.sync(); await b.sync();
  await divergeWhileOffline(a);
  b.state.folderName = "Alter Name"; // z. B. nach Neu-Verbinden/Update anders gespeichert -> base = {}
  const r = await b.sync();
  await a.sync();
  assert.equal(r.rebase, true);
  assert.equal(r.marked.length, 0);
  assert.equal(r.merged, 0);
  assert.equal(r.uploaded, 0, "nichts hochgeladen");
  assert.ok(r.backedUp >= 12, "eigene Fassungen gesichert");
  assert.deepEqual(r.unconfirmed, Array.from({ length: 8 }, (_, k) => `Notizen/n${22 + k}.md`));
  assertNoDamage(a, b, drive);
  // Der Folgelauf bleibt ruhig: nichts wird nachträglich hochgeladen.
  const r2 = await b.sync();
  assert.equal(r2.uploaded, 0);
  assertNoDamage(a, b, drive);
  const log = formatEntry(new Date(), 1000, r, null, () => false)!;
  assert.match(log, /Abgleich ohne Sync-Stand/);
  assert.match(log, /nur auf diesem Gerät/);
});

test("Vorfall 18.12.: Sync-Stand ganz verloren (kaputte Einstellungsdatei) – Schutz greift auch ohne Merker", async () => {
  const { drive, a, b } = staleDevice();
  await a.sync(); await b.sync();
  await divergeWhileOffline(a);
  b.state.base = {}; // wie normalizeState(undefined): kein Merker, nur das Muster verrät es
  b.state.rebase = undefined;
  const r = await b.sync();
  await a.sync();
  assert.equal(r.rebase, true);
  assert.equal(r.marked.length + r.merged, 0);
  assertNoDamage(a, b, drive);
});

test("nach dem Abgleich: nur hier vorhandene Dateien erst nach Bestätigung hochladen", async () => {
  const { drive, a, b } = staleDevice();
  await a.sync(); await b.sync();
  await divergeWhileOffline(a);
  b.vault.set("Neu auf dem iPad.md", buf("wirklich neu"));
  b.state.folderName = "Alter Name";
  await b.sync();
  assert.equal(b.state.unconfirmed?.["Neu auf dem iPad.md"] !== undefined, true);
  // Bearbeitet man eine wartende Datei, bleibt sie trotzdem zurück.
  b.vault.set("Neu auf dem iPad.md", buf("wirklich neu, ergänzt"));
  assert.equal((await b.sync()).uploaded, 0);
  // Mit Bestätigung des Nutzers:
  const r = await b.engine.run(undefined, false, false, true);
  assert.equal(r.uploaded, 9);
  assert.deepEqual(r.unconfirmed, []);
  await a.sync();
  assert.equal(a.vault.text("Neu auf dem iPad.md"), "wirklich neu, ergänzt");
  // Danach ist wieder alles normal: neue Dateien gehen sofort hoch.
  b.vault.set("Danach.md", buf("x"));
  assert.equal((await b.sync()).uploaded, 1);
  assert.equal([...drive.files.values()].some((f) => f.path === "Danach.md" && !f.trashed), true);
});

test("eine wartende Datei, die anderswo auftaucht oder hier gelöscht wird, wartet nicht mehr", async () => {
  const { a, b } = staleDevice();
  await a.sync(); await b.sync();
  await divergeWhileOffline(a);
  b.state.folderName = "Alter Name";
  await b.sync();
  b.vault.remove("Notizen/n22.md");
  a.vault.set("Notizen/n23.md", buf("auf dem Laptop neu angelegt"));
  await a.sync();
  await b.sync();
  assert.equal("Notizen/n22.md" in (b.state.unconfirmed ?? {}), false);
  assert.equal("Notizen/n23.md" in (b.state.unconfirmed ?? {}), false);
});

test("normaler Betrieb: ein einzelner Konflikt ohne Basis wird weiter zusammengeführt", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop"), b = device(drive, "Handy");
  a.vault.set("t.md", buf("# Tag\nvom Laptop"));
  b.vault.set("t.md", buf("# Tag\nvom Handy"));
  await a.sync();
  const r = await b.sync();
  assert.equal(r.rebase, undefined);
  assert.ok(b.vault.text("t.md")!.includes("vom Handy") && b.vault.text("t.md")!.includes("vom Laptop"));
});

test("zweites Gerät mit eigenen Notizen in leeres Drive: alles geht hoch wie bisher", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  for (let i = 0; i < 40; i++) a.vault.set(`x${i}.md`, buf(String(i)));
  const r = await a.sync();
  assert.equal(r.uploaded, 40);
  assert.equal(r.rebase, undefined);
});

test("unklare Antwort beim Prüfen des Drive-Ordners vergisst den Sync-Stand nicht", async () => {
  const { drive, a } = staleDevice();
  await a.sync();
  const before = Object.keys(a.state.base).length;
  const orig = drive.folderUsable.bind(drive);
  drive.folderUsable = async () => {
    throw new DriveError("Unerwartete Antwort von Google", 200, "unexpected", "sync");
  };
  await assert.rejects(() => a.sync());
  drive.folderUsable = orig;
  assert.equal(Object.keys(a.state.base).length, before);
  assert.ok(!a.state.rebase);
});

test("Prüfer 1: dauerhaft zurückgestellte Datei (zu groß) hält den Abgleich-Modus nicht für immer fest", async () => {
  const { a, b } = staleDevice();
  a.vault.set("big.pdf", new Uint8Array(5000).buffer);
  await a.sync(); await b.sync();
  await divergeWhileOffline(a);
  b.limits.maxFileBytes = 1000;
  b.state.folderName = "Alter Name";
  await b.sync();
  assert.ok(!b.state.rebase, "Abgleich abgeschlossen");
  b.vault.set("Brandneu.md", buf("neu"));
  assert.equal((await b.sync()).uploaded, 1);
});

test("Prüfer 2: wartende Datei, die einen Lauf lang nicht im Plan ist, bleibt auf der Warteliste", async () => {
  const { a, b } = staleDevice();
  await a.sync(); await b.sync();
  await divergeWhileOffline(a);
  b.state.folderName = "Alter Name";
  await b.sync();
  assert.ok("Notizen/n22.md" in (b.state.unconfirmed ?? {}));
  b.limits.maxFileBytes = 1; // n22 fällt für einen Lauf aus dem Plan
  await b.sync();
  b.limits.maxFileBytes = undefined;
  assert.ok("Notizen/n22.md" in (b.state.unconfirmed ?? {}), "wartet weiter");
  assert.equal((await b.sync()).uploaded, 0);
  await a.sync();
  assert.equal(a.vault.text("Notizen/n22.md"), undefined);
});

test("Prüfer 3: eigenes Protokoll wird beim Abgleich nicht durch die Drive-Fassung ersetzt", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop");
  const b = device(drive, "iPad");
  const own = "Sync-Protokoll/iPad.md";
  for (let i = 0; i < 30; i++) a.vault.set(`Notizen/n${i}.md`, buf(`# Notiz ${i}\nalt\nZeile 3`));
  await a.sync(); await b.sync();
  b.vault.set(own, buf("# Sync-Protokoll – iPad\n\n## alter Eintrag\n"));
  await b.sync();
  for (let i = 0; i < 12; i++) a.vault.set(`Notizen/n${i}.md`, buf(`# Notiz ${i}\nneu\nZeile 3`));
  await a.sync();
  b.vault.set(own, buf("# Sync-Protokoll – iPad\n\n## Eintrag offline 2\n\n## Eintrag offline 1\n\n## alter Eintrag\n"));
  b.state.folderName = "Alter Name";
  // Testgerät: Protokolle erkennen wie im Plugin
  const settings = (b.engine as unknown as { settings: () => Record<string, unknown> }).settings;
  const orig = settings.bind(b.engine);
  (b.engine as unknown as { settings: () => Record<string, unknown> }).settings = () => ({
    ...orig(), isLogFile: (p: string) => p.startsWith("Sync-Protokoll/"), ownLog: own,
  });
  await b.sync();
  assert.ok(b.vault.text(own)!.includes("Eintrag offline 2"), "eigene Einträge bleiben");
});

test("Prüfer 5: Einstellungs-Sync einschalten löst keinen Abgleich ohne Sync-Stand aus", async () => {
  const drive = new FakeDrive();
  const a = device(drive, "Laptop", true);
  const b = device(drive, "Handy", false);
  for (let i = 0; i < 12; i++) a.vault.setHidden(`.obsidian/plugins/p${i}/data.json`, JSON.stringify({ a: i }));
  await a.sync(); await b.sync();
  for (let i = 0; i < 12; i++) b.vault.setHidden(`.obsidian/plugins/p${i}/data.json`, JSON.stringify({ a: i, b: true }));
  b.config.enabled = true;
  const r = await b.sync();
  assert.equal(r.rebase, undefined);
});

test("echter Drive-Client: nur „nicht gefunden“ bedeutet, der Ordner ist weg", async () => {
  const { DriveClient } = await import("../src/drive");
  const { setRequestHandler } = await import("./obsidian-mock");
  let answer: { status: number; json: unknown } = { status: 404, json: { error: { code: 404 } } };
  setRequestHandler(((p: { url: string }) => {
    if (p.url.includes("oauth2")) return { status: 200, headers: {}, json: { access_token: "tok", expires_in: 3600 } };
    return { status: answer.status, headers: {}, json: answer.json, text: JSON.stringify(answer.json) };
  }) as never);
  const d = new DriveClient(() => ({ clientId: "i", clientSecret: "s", refreshToken: "t" }), async () => {});
  assert.equal(await d.folderUsable("abc"), false);
  answer = { status: 200, json: { id: "anders", trashed: false } };
  assert.equal(await d.folderUsable("abc"), false, "falsche Antwort: nicht benutzbar");
  answer = { status: 500, json: { error: { code: 500 } } };
  await assert.rejects(() => d.folderUsable("abc"), "Störung bei Google: Lauf bricht ab, Sync-Stand bleibt");
});

test("Protokolle werden nie zusammengeführt: fremdes gewinnt aus Drive, eigenes vom Gerät", async () => {
  const drive = new FakeDrive();
  const laptop = device(drive, "Laptop");
  const ipad = device(drive, "iPad");
  const withLogs = (d: ReturnType<typeof device>, own: string) => {
    const eng = d.engine as unknown as { settings: () => Record<string, unknown> };
    const orig = eng.settings.bind(d.engine);
    eng.settings = () => ({ ...orig(), isLogFile: (p: string) => p.startsWith("Sync-Protokoll/"), ownLog: own });
  };
  withLogs(laptop, "Sync-Protokoll/Laptop.md");
  withLogs(ipad, "Sync-Protokoll/iPad.md");
  laptop.vault.set("Sync-Protokoll/Laptop.md", buf("# L\n\n## alt\n"));
  ipad.vault.set("Sync-Protokoll/iPad.md", buf("# I\n\n## alt\n"));
  await laptop.sync(); await ipad.sync(); await laptop.sync();
  // Wie am 18.12.: dem iPad fehlt der Sync-Stand für beide Protokolle, beide Seiten weichen ab.
  delete ipad.state.base["Sync-Protokoll/Laptop.md"];
  delete ipad.state.base["Sync-Protokoll/iPad.md"];
  ipad.vault.set("Sync-Protokoll/Laptop.md", buf("# L\n\n## uralte iPad-Kopie\n"));
  laptop.vault.set("Sync-Protokoll/Laptop.md", buf("# L\n\n## neu vom Laptop\n\n## alt\n"));
  laptop.vault.set("Sync-Protokoll/iPad.md", buf("# I\n\n## fremd verändert\n"));
  await laptop.sync();
  ipad.vault.set("Sync-Protokoll/iPad.md", buf("# I\n\n## neu vom iPad\n\n## alt\n"));
  const r = await ipad.sync();
  await laptop.sync();
  assert.equal(r.marked.length, 0);
  for (const d of [laptop, ipad]) {
    assert.equal(d.vault.text("Sync-Protokoll/Laptop.md"), "# L\n\n## neu vom Laptop\n\n## alt\n", `${d.name}: Laptop-Protokoll`);
    assert.equal(d.vault.text("Sync-Protokoll/iPad.md"), "# I\n\n## neu vom iPad\n\n## alt\n", `${d.name}: iPad-Protokoll`);
  }
});
