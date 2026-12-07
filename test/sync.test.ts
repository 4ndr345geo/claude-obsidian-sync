import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeDrive, buf, device } from "./fakes";


function setup() {
  const drive = new FakeDrive();
  return { drive, a: device(drive, "Laptop"), b: device(drive, "Handy") };
}

test("neue Notiz kommt auf dem anderen Gerät an", async () => {
  const { a, b } = setup();
  a.vault.set("Ordner/Notiz.md", buf("Hallo"));
  await a.sync(); await b.sync();
  assert.equal(b.vault.text("Ordner/Notiz.md"), "Hallo");
  const r = await a.sync();
  assert.deepEqual([r.uploaded, r.downloaded], [0, 0]);
});

test("Änderungen an verschiedenen Stellen werden automatisch zusammengeführt", async () => {
  const { a, b } = setup();
  a.vault.set("n.md", buf("Zeile 1\nZeile 2\nZeile 3\nZeile 4\nZeile 5"));
  await a.sync(); await b.sync();
  a.vault.set("n.md", buf("Zeile 1 (Laptop)\nZeile 2\nZeile 3\nZeile 4\nZeile 5"));
  b.vault.set("n.md", buf("Zeile 1\nZeile 2\nZeile 3\nZeile 4\nZeile 5 (Handy)"));
  await a.sync();
  const r = await b.sync();
  await a.sync();
  const expected = "Zeile 1 (Laptop)\nZeile 2\nZeile 3\nZeile 4\nZeile 5 (Handy)";
  assert.equal(r.merged, 1);
  assert.equal(r.conflicts.length, 0);
  assert.equal(b.vault.text("n.md"), expected);
  assert.equal(a.vault.text("n.md"), expected);
});

test("kritische Änderung: wird in der Notiz markiert, nichts geht verloren", async () => {
  const { a, b } = setup();
  a.vault.set("n.md", buf("Einleitung\n\nOriginal\nSchluss"));
  await a.sync(); await b.sync();
  a.vault.set("n.md", buf("Einleitung neu\n\nLaptop-Text\nSchluss"));
  b.vault.set("n.md", buf("Einleitung\n\nHandy-Text\nSchluss")); // neuer
  await a.sync();
  const r = await b.sync();
  await a.sync();
  assert.deepEqual(r.marked, ["n.md"]);
  for (const d of [a, b]) {
    assert.equal(d.vault.getFiles().length, 1, "keine Konfliktkopie");
    const t = d.vault.text("n.md")!;
    assert.ok(t.startsWith("Einleitung neu\n"), "unkritische Änderung übernommen");
    assert.match(t, /> \[!warning\] Sync-Konflikt/);
    assert.ok(t.indexOf("> Handy-Text") < t.indexOf("> Laptop-Text"), "neuere Version zuerst");
    assert.ok(t.endsWith("\nSchluss"));
  }
  assert.equal(a.vault.text("n.md"), b.vault.text("n.md"));
});

test("Bild-Konflikt: neuere Version bleibt, ältere als Kopie", async () => {
  const { a, b } = setup();
  a.vault.set("bild.png", new Uint8Array([1]).buffer);
  await a.sync(); await b.sync();
  a.vault.set("bild.png", new Uint8Array([2]).buffer);
  b.vault.set("bild.png", new Uint8Array([3]).buffer);
  await a.sync();
  const r = await b.sync();
  await a.sync();
  assert.equal(r.conflicts.length, 1);
  assert.match(r.conflicts[0], /^bild \(Konflikt Laptop .*\)\.png$/);
  for (const d of [a, b]) {
    assert.deepEqual([...new Uint8Array(d.vault.data.get("bild.png")!)], [3]);
    assert.equal(d.vault.getFiles().length, 2);
  }
});

test("Löschen wird übertragen", async () => {
  const { a, b, drive } = setup();
  a.vault.set("weg.md", buf("x"));
  await a.sync(); await b.sync();
  b.vault.remove("weg.md");
  await b.sync(); await a.sync();
  assert.equal(a.vault.text("weg.md"), undefined);
  assert.equal((await drive.listFiles()).length, 0);
});

test("Bearbeiten schlägt Löschen: geänderte Datei bleibt erhalten", async () => {
  const { a, b } = setup();
  a.vault.set("n.md", buf("v1"));
  await a.sync(); await b.sync();
  a.vault.remove("n.md");
  b.vault.set("n.md", buf("v2"));
  await a.sync(); await b.sync(); await a.sync();
  assert.equal(a.vault.text("n.md"), "v2");
  assert.equal(b.vault.text("n.md"), "v2");
});

test("gleiche Notiz gleichzeitig auf zwei Geräten neu angelegt", async () => {
  const { a, b } = setup();
  a.vault.set("Tagebuch/2026-11-03.md", buf("# Tag\nvom Laptop"));
  b.vault.set("Tagebuch/2026-11-03.md", buf("# Tag\nvom Handy"));
  await a.sync(); await b.sync(); await a.sync();
  for (const d of [a, b]) {
    assert.equal(d.vault.getFiles().length, 1);
    const t = d.vault.text("Tagebuch/2026-11-03.md")!;
    assert.ok(t.startsWith("# Tag\n"));
    assert.ok(t.includes("vom Laptop") && t.includes("vom Handy"));
  }
});

test("Binärdateien (Bilder) werden übertragen", async () => {
  const { a, b } = setup();
  const img = new Uint8Array([0, 255, 1, 2, 3]).buffer;
  a.vault.set("Anhänge/bild.png", img);
  await a.sync(); await b.sync();
  assert.deepEqual(new Uint8Array(b.vault.data.get("Anhänge/bild.png")!), new Uint8Array(img));
});

test("ausgeschlossene Pfade werden ignoriert", async () => {
  const { a, drive } = setup();
  a.vault.set(".trash/alt.md", buf("x"));
  await a.sync();
  assert.equal((await drive.listFiles()).length, 0);
});

test("lokal gelöschter Ordner kommt bei verzögerter Drive-Änderungsliste oder Dateiliste nicht zurück", async () => {
  const { a, drive } = setup();
  a.vault.set("WegOrdner/Notiz1.md", buf("Inhalt 1"));
  a.vault.set("WegOrdner/Unter/Notiz2.md", buf("Inhalt 2"));
  await a.sync(false, true);

  // Benutzer löscht den gesamten Ordner lokal
  a.vault.remove("WegOrdner/Notiz1.md");
  a.vault.remove("WegOrdner/Unter/Notiz2.md");

  // Simuliere verzögerte Drive-Änderungsliste (meldet entfernte IDs noch nicht zurück)
  const origListChanges = drive.listChanges.bind(drive);
  drive.listChanges = async (token: string) => {
    const res = await origListChanges(token);
    return { ...res, removed: [] };
  };
  await a.sync(false, false);

  // Nächster Auto-Sync: darf weder über state.remote.files noch über verzögerte listFiles zurückkommen
  const r2 = await a.sync(false, false);
  assert.equal(r2.downloaded, 0);
  assert.equal(a.vault.text("WegOrdner/Notiz1.md"), undefined);
  assert.equal(a.vault.text("WegOrdner/Unter/Notiz2.md"), undefined);

  // Selbst wenn eine volle listFiles() noch kurzzeitig eine gelöschte ID liefert, verhindert getMeta die Wiederherstellung
  const trashedEntries = [...drive.files.entries()].filter(([, f]) => f.trashed);
  assert.equal(trashedEntries.length, 2);
  const origListFiles = drive.listFiles.bind(drive);
  drive.listFiles = async () => [
    ...(await origListFiles()),
    ...trashedEntries.map(([id, f]) => ({
      id,
      path: f.path,
      md5: "d41d8cd98f00b204e9800998ecf8427e",
      modifiedTime: f.modifiedTime,
      device: f.device,
      size: f.data.byteLength,
    })),
  ];
  const r3 = await a.sync(false, true);
  assert.equal(r3.downloaded, 0);
  assert.equal(a.vault.text("WegOrdner/Notiz1.md"), undefined);
  assert.equal(a.vault.text("WegOrdner/Unter/Notiz2.md"), undefined);

  // Wird die Datei in Drive explizit aus dem Papierkorb wiederhergestellt, synchronisiert sie wieder normal
  drive.listFiles = origListFiles;
  const [restoredId, restoredFile] = trashedEntries[0];
  drive.files.set(restoredId, { ...restoredFile, trashed: false });
  const r4 = await a.sync(false, true);
  assert.equal(r4.downloaded, 1);
  assert.equal(a.vault.text(restoredFile.path), new TextDecoder().decode(restoredFile.data));
});

test("dropBase löscht Basis nicht vorschnell, wenn Drive-Liste Datei nach lokalem Löschen kurz auslässt", async () => {
  const { a, drive } = setup();
  a.vault.set("Ordner/Vergessen.md", buf("Text"));
  await a.sync(false, true);

  // Lokal gelöscht, aber Drive-Liste lässt die Datei in einem Lauf vorübergehend aus
  a.vault.remove("Ordner/Vergessen.md");
  const origListFiles = drive.listFiles.bind(drive);
  drive.listFiles = async () => [];
  await a.sync(false, true);
  assert.ok(a.state.base["Ordner/Vergessen.md"], "Basis bleibt erhalten, solange getMeta die Datei noch sieht");

  // Sobald Drive die Datei wieder listet, wird sie sauber in Drive gelöscht statt erneut heruntergeladen
  drive.listFiles = origListFiles;
  const r2 = await a.sync(false, true);
  assert.deepEqual([r2.downloaded, r2.deleted], [0, 1]);
  assert.equal(a.vault.text("Ordner/Vergessen.md"), undefined);
  assert.equal((await drive.listFiles()).length, 0);
});

test("lokal gelöschte Notiz mit veraltetem Drive-Duplikat erzeugt keine Konfliktkopie", async () => {
  const { a, drive } = setup();
  a.vault.set("Alt/Doppelt.md", buf("v1"));
  await a.sync(false, true);
  // Simuliere ein zweites (älteres/gleiches) Duplikat auf Drive sowie eine geänderte Hauptdatei oder gleiches Base
  const [origId] = [...drive.files.keys()];
  drive.files.set("dup1", {
    path: "Alt/Doppelt.md",
    data: buf("v1"),
    modifiedTime: Date.now() - 5000,
    device: "Handy",
    trashed: false,
  });
  const orig = drive.files.get(origId)!;
  drive.files.set(origId, { ...orig, data: buf("v2") });
  a.vault.remove("Alt/Doppelt.md");

  await a.sync(false, true);
  // v1-Duplikat wurde bereinigt ohne Konfliktkopie anzulegen; v2 (neuer auf anderem Gerät) wurde geladen
  const files = [...a.vault.data.keys()];
  assert.deepEqual(files, ["Alt/Doppelt.md"]);
  assert.equal(a.vault.text("Alt/Doppelt.md"), "v2");
});
