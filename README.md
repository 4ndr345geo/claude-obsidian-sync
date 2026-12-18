# Google Drive Vault Sync (Obsidian-Plugin)

Synchronisiert deinen Obsidian-Vault über **dein eigenes Google Drive** auf allen Geräten:
Windows, macOS, Linux, Android, iPhone und iPad.

## So werden Konflikte vermieden: 3-Wege-Merge

Für jede Notiz merkt sich das Plugin die Version der letzten Synchronisierung (die *Basis*).
Wurde eine Notiz auf zwei Geräten geändert, vergleicht es **beide neuen Versionen mit der Basis**
und weiß so genau, was auf welchem Gerät geändert wurde.

| Situation | Was passiert |
|---|---|
| Notiz auf einem Gerät geändert | wird automatisch auf die anderen übertragen |
| **Unkritisch:** verschiedene Stellen derselben Notiz geändert (z. B. Laptop oben, Handy unten) | wird **automatisch zusammengeführt** |
| **Unkritisch:** auf beiden Geräten dieselbe Änderung | wird einfach übernommen |
| **Kritisch:** dieselbe Stelle auf beiden Geräten unterschiedlich geändert | **beide Versionen werden in der Notiz markiert**, siehe unten |
| Bild, PDF o. Ä. auf zwei Geräten geändert | neuere Version behält den Namen, ältere wird als `bild (Konflikt Handy 2026-11-03 14-05).png` gespeichert |
| Obsidian Canvas (`.canvas`) auf zwei Geräten geändert | Knoten und Kanten werden anhand eindeutiger IDs als JSON zusammengeführt |
| Auf Gerät A gelöscht, auf Gerät B bearbeitet | bearbeitete Version bleibt erhalten |
| Datei gelöscht | landet im Papierkorb (Obsidian bzw. Google Drive, 30 Tage wiederherstellbar) |

### Wie kritische Stellen markiert werden

Alles Unkritische ist schon zusammengeführt. Nur die kritische Stelle erscheint als Warn-Kasten,
die neuere Version steht oben:

```markdown
# Einkauf am Markt          ← Änderung vom Handy übernommen

- Milch
- Brot
- Käse                      ← Änderung vom Laptop übernommen

> [!warning] Sync-Konflikt
> Diese Stelle wurde auf zwei Geräten unterschiedlich geändert. Behalte die richtige Version und lösche diesen Kasten.
>
> **Laptop · 03.11.2026 14:07**
>
> Termin: Dienstag
>
> **Handy · 03.11.2026 13:50**
>
> Termin: Mittwoch
```

Du behältst die richtige Zeile und löschst den Kasten. Fertig.

- **In Codeblöcken** wird statt des Kastens die Markierung `<<<<<<< … ======= … >>>>>>>` verwendet,
  weil ein Kasten dort nicht angezeigt würde.
- **In den Eigenschaften (Frontmatter)** wird die neuere Version übernommen, damit die
  Eigenschaften gültig bleiben. Der Kasten mit der anderen Version erscheint direkt darunter.
- Zwei Änderungen in **direkt benachbarten Zeilen** gelten als eine Stelle (wie bei Git), weil es
  dort oft um denselben Zusammenhang geht.
- Der Befehl **„Notizen mit Sync-Konflikten anzeigen“** listet alle Notizen, in denen noch ein
  Kasten steht.

Änderungen werden anhand von Prüfsummen (MD5) erkannt, nicht anhand der Uhrzeit. Falsch gehende
Geräteuhren können also nichts kaputt machen.

Synchronisiert wird beim Start, 10 Sekunden nach dem Bearbeiten, alle 2 Minuten und beim
Zurückkehren in die App (Handy). So sind die Geräte fast immer auf dem gleichen Stand.

**Datenschutz:** Das Plugin unterstützt zwei Berechtigungsstufen: Standardmäßig nutzt es
`drive` (**Vollzugriff**), damit auch **direkt in Google Drive oder über KI-Integrationen wie Claude erstellte
`.md`-Dateien und Unterordner** synchronisiert werden können. Alternativ lässt sich in den Einstellungen
`drive.file` wählen (sieht dann nur selbst angelegte Dateien – ideal, wenn keine externen Drive-Dateien nötig sind).
Es gibt keinen fremden Server dazwischen: Die Daten gehen direkt von deinem Gerät zu Google.

## Sicherheit

**Wo liegen die Zugangsdaten?** Das Plugin braucht drei Werte: OAuth-Client-ID, Client-Secret und
das Refresh-Token (damit kann man dauerhaft auf den Sync-Ordner in Google Drive zugreifen).

- **Ab Obsidian 1.11.4:** Client-Secret und Refresh-Token liegen im **Schlüsselbund von Obsidian**
  (`app.secretStorage`), nicht mehr im Vault-Ordner. Sie sind damit nicht in ZIP-Backups
  des Vaults, in anderen Sync-Diensten oder in einem Git-Repository des Vaults enthalten. Beim
  ersten Start nach dem Update werden vorhandene Werte automatisch dorthin verschoben.
  Wie der Schlüsselbund die Werte auf dem Gerät ablegt, bestimmt Obsidian. Andere Community-Plugins
  im selben Vault können ihn lesen.
- **Ältere Obsidian-Versionen:** Die Werte stehen **unverschlüsselt** in
  `.obsidian/plugins/gdrive-vault-sync/data.json`. Diese Datei wird nie synchronisiert, steckt aber
  in jedem Backup des Vault-Ordners.
- In den Plugin-Einstellungen steht unter „Verbindung“, welche der beiden Varianten gerade gilt.
- **Alte Backups** des Vaults (vor Version 1.5.0) enthalten das Token weiterhin. Wenn so ein Backup
  in fremde Hände geraten sein könnte: Zugriff unter <https://myaccount.google.com/permissions>
  widerrufen und neu verbinden.

**Alle Geräte teilen sich ein Token.** Geht ein Gerät verloren, kannst du direkt im Plugin **„Alle Geräte abmelden“** wählen (widerruft das Token sofort bei Google) oder den Zugriff unter <https://myaccount.google.com/permissions> entziehen und die übrigen Geräte neu verbinden. **„Dieses Gerät trennen“** löscht das Token nur lokal auf dem jeweiligen Gerät.

**Verbindungscode und QR-Code sind per Einmal-PIN verschlüsselt (`ODS3:`).** Beim Erzeugen eines
QR-Codes oder beim Kopieren des Verbindungscodes werden die Zugangsdaten lokal mit AES-256-GCM
und einer zufälligen Einmal-PIN wie `HUTofenRADmais4721!` verschlüsselt (höchstens 20 Zeichen): vier kurze
Wörter aus einer Liste von 2.472 deutschen und englischen Wörtern mit 3 bis 5 Buchstaben (ohne Umlaute und ß;
die englischen stammen aus der [EFF-Wortliste](https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases),
CC BY 3.0 US) mit zusammen höchstens 15 Buchstaben, vier Ziffern und eines der Zeichen `! ? & @`, also rund
3 · 10¹⁶ Möglichkeiten. Die Wörter stehen abwechselnd in GROSS- und kleinbuchstaben,
damit man sie leichter auseinanderhält. Bei der Eingabe sind Groß-/Kleinschreibung und Leerzeichen egal. Der Schlüssel wird
mit PBKDF2-SHA256 und 600.000 Runden abgeleitet, damit jeder Rateversuch absichtlich teuer ist.
Die PIN wird nur auf dem Bildschirm angezeigt und ist weder im QR-Code noch in der Zwischenablage
enthalten. Trotzdem QR-Code und PIN niemals gemeinsam fotografieren oder weitergeben. Nach „Code
kopieren“ wird die Zwischenablage nach 60 Sekunden geleert. Nach drei falschen PINs verdoppelt sich
die Wartezeit bis zum nächsten Versuch mit jedem Fehlversuch (30 Sekunden bis höchstens 24 Stunden).
Ein `obsidian://`-Link zum Verbinden wird nur angenommen, solange das Gerät **nicht** verbunden ist,
und nie ohne PIN-Eingabe und Rückfrage mit Anzeige des Google-Kontos. Bestätige nur Codes, die du
selbst erzeugt hast.

Codes älterer Versionen (`ODS2:` mit 6-stelliger PIN) werden weiterhin angenommen. Neue `ODS3:`-Codes
kann nur ein Gerät mit Version 1.10.0 oder neuer einlesen, also zuerst überall das Plugin aktualisieren.

**Schutz vor manipulierten Dateien in Google Drive.** Dateinamen aus Drive werden geprüft, bevor
etwas geschrieben wird. Ignoriert werden Pfade, die aus dem Vault herausführen (`../`), versteckte
Ordner (Name beginnt mit einem Punkt) außer dem Einstellungsordner, andere Schreibweisen des
Einstellungsordners (`.Obsidian`, `OBSIDI~1`) und Namen mit `:` oder Steuerzeichen. Der Ordner
dieses Plugins wird nie überschrieben. Solche Dateien werden auch lokal nicht synchronisiert.

**Anfragen an Google.** Werte in Suchanfragen an Google Drive werden maskiert (`'` und `\`),
Steuerzeichen entfernt. Datei-IDs von Google müssen aus Buchstaben, Ziffern, `-` und `_`
bestehen. Jede Anfrage wird vor dem Absenden geprüft: nur HTTPS, nur an `www.googleapis.com` und
`oauth2.googleapis.com`, keine Zeilenumbrüche in Adresse oder Headern (Schutz vor HTTP-Header-
Splitting). Das Zugriffstoken von Google wird nur verwendet, wenn es aus druckbaren ASCII-Zeichen
besteht.

**Gleichzeitige Änderungen (Optimistic Concurrency).** Unmittelbar bevor eine Datei in Google
Drive überschrieben oder gelöscht wird, prüft das Plugin per MD5-Prüfsumme, ob dort noch die
Version liegt, von der es ausgegangen ist. Hat ein anderes Gerät sie inzwischen geändert, wird
nicht überschrieben, sondern mit der neuen Version zusammengeführt; gelöscht wird dann nicht.
Google Drive bietet keine echte Sperre, ein Zeitfenster von Sekundenbruchteilen zwischen Prüfung
und Upload bleibt.

**Speicherschutz (Memory Guard).** Dateien über einer Größengrenze (Standard: 200 MB auf
Handy/Tablet, 2000 MB am Computer, einstellbar) werden auf diesem Gerät weder gelesen noch
heruntergeladen. Die Grenze wird anhand der Dateigröße geprüft, **bevor** etwas in den Speicher
geladen wird. Solche Dateien werden auch nicht gelöscht und erscheinen unter „Dateien mit
Sync-Fehlern anzeigen“. Notizen über 15 MB werden nie als Text zusammengeführt, sondern wie
Bilder behandelt (beide Versionen bleiben).

**Sicherheitsstopp bei Massenlöschung.** Würde eine Synchronisierung mindestens 20 Dateien und
mindestens die Hälfte aller Dateien löschen (z. B. weil der Drive-Ordner geleert wurde oder der
Vault nicht vollständig geladen ist), wird nichts geändert. Ein Klick auf die Statusleiste zeigt
die Zahlen und fragt nach Bestätigung.

**Verhalten bei Fehlern.** Im Zweifel bricht die Synchronisierung ab, statt zu raten:

- Ist der Ordner in Google Drive gelöscht oder im Papierkorb, wird lokal nichts gelöscht. Das
  Plugin legt einen neuen Ordner an und lädt alles wieder hoch.
- Jeder Download wird mit der Prüfsumme von Google verglichen. Unvollständige Dateien werden nicht
  in den Vault geschrieben.
- Kann eine Datei oder ein Einstellungsordner nicht gelesen werden, wird abgebrochen, damit die
  Datei nicht als „gelöscht“ gilt.
- Scheitert ein Upload mitten in einem Konflikt, bleibt die Notiz unverändert und der nächste
  Versuch beginnt von vorn. Es entstehen keine doppelten Markierungen oder Konfliktkopien.
- Ohne Internet wartet die automatische Synchronisierung still (Statusleiste: „offline“).
- Eine beschädigte Einstellungsdatei des Plugins wird gesichert und zurückgesetzt. Notizen sind
  davon nicht betroffen.
- Dateinamen und Fehlertexte von außen erscheinen im Sync-Protokoll als Code, damit darüber keine
  Links, Bilder oder HTML in die Notiz gelangen.

**Schlechtes oder fehlendes Netz.**

- **Offline arbeiten geht immer.** Änderungen werden erkannt, sobald wieder eine Verbindung
  besteht (anhand der Prüfsummen, nicht anhand einer Warteschlange, die verloren gehen könnte).
- Weiß das Gerät, dass es offline ist, versucht die automatische Synchronisierung es gar nicht
  erst. Statusleiste: „☁ offline“. Kommt die Verbindung zurück, wird nach 3 Sekunden
  synchronisiert.
- **Kurze Aussetzer** (z. B. Wechsel WLAN → Mobilfunk) werden überbrückt: Jede Anfrage wird
  nach 1,5 und 4 Sekunden noch einmal versucht.
- **Zeitlimits:** Keine Anfrage kann die Synchronisierung blockieren. Abfragen dürfen 30 Sekunden
  dauern, Übertragungen 1 Minute plus Zeit für die Datei bei 50 KB/s (höchstens 15 Minuten).
- Läuft bei einer einzelnen Datei die Zeit ab, wird nur sie zurückgestellt. Passiert es bei zwei
  Dateien hintereinander, liegt es an der Verbindung: Der Lauf wird ohne Meldung beendet und
  später wiederholt.
- **Große Dateien** (über 4 MB) werden in Teilen von 8 MB hochgeladen. Reißt die Verbindung ab,
  fragt das Plugin bei Google nach, was angekommen ist, und macht dort weiter. Das gilt auch für
  den nächsten Versuch, solange Obsidian nicht neu gestartet wurde.
- Bricht ein Lauf mittendrin ab, geht nichts verloren: Der nächste Lauf vergleicht neu und
  überträgt nur, was noch fehlt.

**Fehler einer Datei bleiben bei dieser Datei** (`src/isolation.ts`). Kann eine Datei nicht
gelesen, geschrieben oder übertragen werden (gesperrt, ungültiger Name, zu groß, keine
Berechtigung …), wird sie **zurückgestellt**: Sie nimmt an dem Lauf gar nicht teil, wird also
weder überschrieben noch gelöscht, und alle anderen Dateien werden normal synchronisiert.

- Neuer Versuch nach 1 Min., 10 Min., 1 Std., danach alle 6 Std. Bei Fehlern, die nicht von
  selbst verschwinden (zu groß, keine Berechtigung), gleich nach 6 Std.
- **Sofort** neu versucht wird, wenn sich die Datei hier oder in Google Drive ändert, und bei
  jeder **manuellen** Synchronisierung (Klick auf die Statusleiste).
- Derselbe Fehler wird nur einmal gemeldet und protokolliert.
- Ein nicht lesbarer Ordner in `.obsidian` (z. B. ein Plugin) wird als Ganzes zurückgestellt.
- Die Statusleiste zeigt die Zahl der zurückgestellten Dateien (`⏸ 2`). Der Befehl **„Dateien mit
  Sync-Fehlern anzeigen“** listet sie mit Grund und nächstem Versuch.

Fehler, die alles betreffen (Anmeldung, keine Verbindung, Google gestört), brechen dagegen den
ganzen Lauf ab, siehe Tabelle.

**Antworten von Google werden einzeln ausgewertet** (`src/http.ts`):

| Antwort | Bedeutung | Reaktion |
|---|---|---|
| keine Verbindung | offline | automatische Synchronisierung wartet still |
| 400 | Anfrage abgelehnt | nur diese Datei schlägt fehl |
| 401 | Zugriffstoken abgelaufen | einmal neues Token holen, sonst „neu verbinden“ |
| 403 `storageQuotaExceeded` | Speicher voll | keine weiteren Uploads, Downloads laufen weiter |
| 403 `rateLimitExceeded` u. ä., 429 | zu viele Anfragen | bis zu 6 Versuche, `Retry-After` wird beachtet |
| 403 `accessNotConfigured`, `domainPolicy` | API aus oder gesperrt | Abbruch mit Hinweis |
| 403 sonst | keine Berechtigung | nur diese Datei schlägt fehl |
| 404, 410 | Datei nicht mehr da | nur diese Datei, nächster Lauf prüft neu |
| 409, 412 | gleichzeitig geändert | nur diese Datei, nächster Lauf prüft neu |
| 413 | Datei zu groß | nur diese Datei schlägt fehl |
| 408, 500, 502, 503, 504 | Google gestört | bis zu 6 Versuche, dann Abbruch |
| Anmeldung `invalid_grant` | Zugang widerrufen oder abgelaufen | automatische Synchronisierung pausiert, „neu verbinden“ |
| Anmeldung `invalid_client` | Client-ID oder Secret falsch | wie oben |

Ein Fehler, der länger anhält, wird bei der automatischen Synchronisierung nur einmal gemeldet
und protokolliert, nicht alle zwei Minuten.

**Sicherheitsstopp für Einstellungsdateien.** Würden in einem Lauf 10 oder mehr Dateien aus
`.obsidian` gelöscht (Plugins, Themes, Snippets; eine einzelne Deinstallation sind etwa 2–4
Dateien), fragt das Plugin vorher nach. Zur Wahl stehen „Löschen“, „Abbrechen“ und
**„Behalten und wiederherstellen“**: Dann wird nichts gelöscht, und was auf einer Seite fehlt,
wird von der anderen wieder übertragen. Dieselbe Wahl gibt es beim allgemeinen Sicherheitsstopp.

**„Community-Plugins synchronisieren“ überträgt Programmcode.** Wer in deinen Drive-Ordner
schreiben kann, kann damit Code auf allen Geräten ausführen. Die Option ist standardmäßig aus; nur
einschalten, wenn dein Google-Konto gut geschützt ist (2-Faktor-Anmeldung).

---

## Einrichtung (einmalig, ca. 10 Minuten)

### 1. Eigenen Google-Zugang anlegen

1. Öffne <https://console.cloud.google.com/> und lege ein **neues Projekt** an (z. B. „Obsidian Sync“).
2. **APIs & Dienste → Bibliothek** → „Google Drive API“ suchen → **Aktivieren**.
3. **Google Auth Platform / OAuth-Zustimmungsbildschirm** → Erste Schritte:
   - App-Name: z. B. „Obsidian Sync“, deine E-Mail eintragen
   - Zielgruppe: **Extern**
   - Unter **Datenzugriff** den Bereich `.../auth/drive` hinzufügen (oder `.../auth/drive.file`, falls keine in Drive / von Claude erstellten Dateien synchronisiert werden sollen)
4. Unter **Zielgruppe** auf **„App veröffentlichen“** klicken (Status „In Produktion“).
   > Wichtig: Im Status „Test“ läuft die Anmeldung nach 7 Tagen ab. Für deine eigene persönliche App ist keine
   > Google-Verifizierung nötig. Bei der Anmeldung erscheint „Google hat diese App nicht
   > überprüft“: Über **Erweitert → Weiter zu Obsidian Sync** geht es weiter. Es ist ja deine eigene App.
5. **Clients → Client erstellen** → Anwendungstyp **Desktop-App** → Erstellen.
   **Client-ID** und **Clientschlüssel** kopieren.

### 2. Plugin installieren

**Variante A, mit BRAT (empfohlen, funktioniert auch auf dem Handy):**
Dieses Repository auf GitHub stellen und ein Release mit `main.js`, `manifest.json` und `styles.css` anlegen.
Dann in Obsidian das Community-Plugin **BRAT** installieren → „Add beta plugin“ → Repo-URL eingeben.

**Variante B, manuell:** Den Ordner `<dein Vault>/.obsidian/plugins/gdrive-vault-sync/` anlegen
und `main.js`, `manifest.json` und `styles.css` hineinkopieren. Danach Obsidian neu laden und das Plugin unter
*Einstellungen → Community-Plugins* aktivieren.

### 3. Verbinden

**Am Computer:** Einstellungen → *Google Drive Vault Sync* → Client-ID und Secret eintragen →
**Verbinden**. Der Browser öffnet sich, du meldest dich bei Google an, fertig.

**Auf Handy/Tablet, per QR-Code (empfohlen):** Auf dem Tablet/Handy Obsidian mit dem Vault öffnen
(Plugin installiert und aktiviert). Am Computer auf **„QR-Code anzeigen“** klicken. Mit der
**Kamera-App** des Tablets/Handys scannen und auf **„In Obsidian öffnen“** tippen. Danach die
am Computer angezeigte **Einmal-PIN** (z. B. `HUTofenRADmais4721!`) eingeben und das Google-Konto bestätigen.

**Alternativ per Code:** Am Computer auf **„Code kopieren“** klicken (kopiert den verschlüsselten
`ODS3:`-Code und zeigt die Einmal-PIN an) und auf dem Gerät unter **„Verbindungscode einfügen“**
übernehmen. Wenn das Einfügen am iPad/iPhone blockiert ist: iOS-Einstellungen → Obsidian →
„Aus anderen Apps einfügen“ → „Erlauben“.

### 4. Erste Synchronisierung, so geht nichts schief

1. **Backup:** Den Vault-Ordner vorher einmal als ZIP sichern.
2. Zuerst auf dem Gerät mit dem vollständigen Vault synchronisieren und warten, bis „✓“ erscheint.
3. Auf den anderen Geräten am besten mit einem **leeren Vault** beginnen und dann synchronisieren.
4. Den Vault **nicht zusätzlich** im Google-Drive-Desktop-Ordner, in iCloud, OneDrive usw.
   speichern. Doppelte Synchronisierung erzeugt Konflikte.

---

## Gut zu wissen

- In Google Drive liegen alle Dateien in einem Ordner (Standard: `Obsidian – <Vault-Name>`).
  Der Dateiname entspricht dem Pfad im Vault, z. B. `Projekte/Idee.md`.
- **Einstellungen (`.obsidian`)** lassen sich optional mitsynchronisieren, siehe unten.
- Umbenennen wird als „alte Datei löschen + neue anlegen“ übertragen.
- Die Statusleiste unten zeigt den Zustand (`☁ ✓ vor 2 Min.`). Ein Klick darauf synchronisiert sofort.
- Befehl: *„Jetzt mit Google Drive synchronisieren“* (auch per Tastenkürzel belegbar).

## Große Vaults

- **Nur Änderungen abfragen:** Statt bei jeder Synchronisierung alle Dateien in Google Drive
  aufzulisten (bei 10 000 Dateien 10 Anfragen und mehrere MB), fragt das Plugin nur, was sich
  seit dem letzten Mal geändert hat (Änderungsliste von Google Drive). Vollständig aufgelistet
  wird beim ersten Lauf, bei jeder **manuellen** Synchronisierung, nach Fehlern und spätestens
  stündlich. Funktioniert die Änderungsliste nicht, wird automatisch immer alles aufgelistet.
- **4 Übertragungen gleichzeitig.** Löschungen und Konflikte laufen weiter nacheinander.
- **Jede Datei wird nur einmal gelesen:** Kleine Dateien (bis 1 MB, zusammen bis 32 MB), die
  für die Prüfsumme gelesen wurden, werden für den Upload im selben Lauf wiederverwendet, sofern
  sie sich nicht geändert haben.
- Der Sync-Stand wird während eines Laufs höchstens alle 10 Sekunden gespeichert (vorher nach
  jeder 25. Datei).
- Beim Einlesen bekommt Obsidian alle 200 Dateien kurz Zeit für die Oberfläche, damit die App
  (vor allem auf dem Handy) nicht einfriert. Die Statusleiste zeigt den Fortschritt.
- Unveränderte Dateien werden anhand von Änderungszeit und Größe erkannt und nicht neu gelesen.

## Gerät ohne Sync-Stand (z. B. nach langer Pause)

Jedes Gerät merkt sich pro Datei, welche Fassung beim letzten Sync auf beiden Seiten gleich war
(Sync-Stand). Daran erkennt es, wer etwas geändert hat. Geht dieser Stand verloren (anderer oder
verschwundener Drive-Ordner, zurückgesetzte Plugin-Daten), kann das Gerät nicht mehr unterscheiden,
ob seine Fassung neu oder nur alt ist. Seit **1.12.0** gilt dann ein **Abgleich ohne Sync-Stand**:

- **Datei unterscheidet sich:** Die Fassung aus Google Drive wird übernommen, die eigene vorher in
  `.obsidian/sync-history` gesichert. Es wird nichts gemischt.
- **Datei gibt es nur auf diesem Gerät:** Sie wird **nicht** hochgeladen – sie kann auf den anderen
  Geräten längst gelöscht sein. Sie wartet, bis du sie mit dem Befehl
  **„Nur hier vorhandene Dateien hochladen“** bestätigst (zeigt vorher eine Liste).
- **Erkannt** wird der Fall am verworfenen Sync-Stand oder am Muster: ab 10 Konflikten ohne Sync-Stand
  in einem Lauf oder ab 20 nur lokal vorhandenen Dateien bei leerem Sync-Stand und gefülltem Drive-Ordner.
  Einstellungsdateien zählen nicht mit und werden weiter zusammengeführt. Ist der Drive-Ordner leer,
  wird wie bisher alles hochgeladen.
- Eine unklare Antwort von Google beim Prüfen des Drive-Ordners verwirft den Sync-Stand nicht mehr,
  der Lauf bricht stattdessen ab.
- Protokoll (🔁 Abgleich ohne Sync-Stand, ⏸ nur auf diesem Gerät) und eine Meldung zeigen, was passiert ist.

Auslöser war ein iPad, das wochenlang offline war: Es mischte nach dem Neu-Verbinden alte Fassungen
in aktuelle Notizen und lud längst gelöschte Notizen wieder hoch.

**Folge für ein neues Gerät mit eigenen Notizen:** Verbindet sich ein Gerät mit 20 oder mehr eigenen
Notizen mit einem schon gefüllten Drive-Ordner, gehen diese erst nach Bestätigung hoch.

## Geräte mit unterschiedlichen Plugin-Versionen

Notizen und Anhänge lassen sich zwischen allen Versionen ab 1.1.2 synchronisieren; das Format in
Google Drive ist seitdem unverändert. Ein Test (`test/compat.test.ts`) lässt bei jedem Release
die Sync-Logik der Versionen 1.1.2, 1.2.0, 1.4.0 und 1.5.1 gegen die aktuelle laufen.

**Ausnahme Einstellungs-Sync:** Versionen **vor 1.3.0** kennen ihn nicht. Sie laden die
`.obsidian`-Dateien der anderen Geräte wie Notizen herunter und löschen sie danach in Google
Drive. Deshalb **erst alle Geräte aktualisieren** (Einstellungen des Plugins zeigen ganz oben
„Installierte Version“), dann den Einstellungs-Sync einschalten. Ist es schon passiert, schützt
ab 10 Dateien der Sicherheitsstopp; „Behalten und wiederherstellen“ lädt die Dateien wieder hoch.
Darunter werden sie gelöscht, liegen aber in `.obsidian/sync-history`.

Ein Wechsel von 1.5.0 oder neuer zurück auf eine ältere Version trennt die Verbindung (die
Zugangsdaten liegen dann im Schlüsselbund); danach einfach neu verbinden.

## Einstellungen, Themes und Plugins synchronisieren

In den Plugin-Einstellungen unter **„Einstellungen (.obsidian) synchronisieren“** einschalten, auf
**jedem** Gerät. Am besten zuerst auf dem Gerät, dessen Einstellungen du behalten willst.
Synchronisieren und danach die anderen Geräte einschalten.

| Bereich | Inhalt |
|---|---|
| Allgemeine Einstellungen | Editor, Dateien & Links, Tastenkürzel, Kern-Plugins, Lesezeichen … |
| Darstellung | Themes und CSS-Snippets |
| Community-Plugins | installierte Plugins, ob sie aktiv sind, und ihre Einstellungen |

- **Nie synchronisiert:** das Fensterlayout (`workspace.json`, `workspace-mobile.json`) und der
  Ordner dieses Plugins (enthält deinen Google-Zugang und den Sync-Status des Geräts).
- **Gleichzeitige Änderungen:** Einstellungsdateien werden **pro Einstellung** zusammengeführt.
  Ändert der Laptop das Theme und das iPad die Schriftgröße, bleibt beides. Wurde *dieselbe*
  Einstellung auf zwei Geräten geändert, gewinnt die neuere. Konfliktkopien oder Markierungen gibt
  es in `.obsidian` nicht, damit die Einstellungen gültig bleiben.
- **Neu laden:** Übernommene Einstellungen wirken erst nach einem Neustart von Obsidian. Das Plugin
  zeigt dann eine Meldung, ein Tipp darauf lädt Obsidian neu.
- **Einzelne Plugins ausnehmen**, z. B. wenn ein Plugin gerätespezifische Einstellungen hat: unter
  „Ausschließen“ eine Zeile wie `.obsidian/plugins/obsidian-git/**` eintragen.
- **Abschalten** löscht nichts, weder lokal noch in Google Drive.

## Lokale Sicherungen

Bevor die Synchronisierung eine Datei **auf diesem Gerät überschreibt oder löscht**, wird die
bisherige Version gesichert, in
`.obsidian/sync-history/<Datum>/<Uhrzeit>/<Pfad>`.

- Das betrifft: Download einer neueren Version, Zusammenführen, Löschen (auch Einstellungsdateien,
  die sonst endgültig gelöscht würden), Einstellungen von anderen Geräten, Wiederherstellen.
- **Zurückholen:** Befehl **„Frühere Version aus lokaler Sicherung wiederherstellen“** (alle
  Sicherungen, Suche nach Datei oder Datum) oder **„Frühere Versionen dieser Datei anzeigen“**.
  Die Version, die dabei ersetzt wird, wird ebenfalls gesichert, und die wiederhergestellte
  Version wird auf die anderen Geräte übertragen.
- Kann die Sicherung nicht geschrieben werden (z. B. Speicher voll), bleibt die Datei unverändert
  und wird zurückgestellt.
- Aufbewahrung: 30 Tage, höchstens 300 MB (einstellbar) und höchstens 50 Versionen pro Datei. Dateien über einem Viertel davon
  (höchstens 50 MB) werden nicht gesichert; für sie hält Google Drive alte Versionen 30 Tage lang.
- Die Sicherungen bleiben **nur auf diesem Gerät** und werden nicht synchronisiert. Sie sind
  unverschlüsselt und bleiben auch nach dem Deinstallieren des Plugins erhalten (Ordner bei
  Bedarf von Hand löschen). Sie ersetzen kein echtes Backup des Vaults.
- Sicherungen aus Version 1.6.0–1.7.0 (damals im Plugin-Ordner) werden beim ersten Start
  automatisch nach `sync-history` verschoben.
- Die Sync-Protokolle anderer Geräte werden nicht gesichert.

## Ausweichwege

| Problem | Ausweichweg |
|---|---|
| Notiz ist kein gültiger UTF-8-Text (z. B. alte Windows-Datei) | wird nicht zusammengeführt, sondern wie ein Bild behandelt: beide Fassungen bleiben, eine als Konfliktkopie |
| Zusammenführen scheitert unerwartet | ebenso: Konfliktkopie statt Fehler |
| Einstellungsdatei ist kein gültiges JSON | neuere Version gewinnt (ältere ist gesichert) |
| Papierkorb von Obsidian nicht verfügbar | System-Papierkorb, dann `.trash` im Vault |
| Datei existiert, ist Obsidian aber noch nicht bekannt | wird direkt geschrieben (vorher gesichert) |
| Upload in Teilen funktioniert auf dem Gerät nicht | große Dateien werden am Stück gesendet, bis Obsidian neu startet |
| Schlüsselbund nicht verfügbar | Zugangsdaten in `data.json` |
| `data.json` beschädigt | Kopie wird angelegt, Einstellungen zurückgesetzt |
| Basis-Kopie einer Notiz fehlt | Zusammenführen anhand der gemeinsamen Zeilen beider Fassungen |

## Sync-Protokoll

Jedes Gerät schreibt ein Protokoll als Notiz nach **`Sync-Protokoll/<Gerätename>.md`**. Weil jedes Gerät
nur seine eigene Datei schreibt, werden Protokolle nie zusammengeführt (seit 1.12.1): Beim Protokoll
eines anderen Geräts gilt die Fassung aus Google Drive, beim eigenen die Fassung auf dem Gerät. Die
Protokolle werden ganz normal synchronisiert, du kannst also z. B. am Computer nachlesen, was auf dem
iPad passiert ist.

```markdown
## 05.11.2026 14:03:12 · ✓ 2,1 s · v1.12.2
- ↑ 1 · ↓ 2 · ⚠ 1
- ⚠ Konflikt in der Notiz markiert: `Einkauf.md`
- ↓ heruntergeladen: `Projekte/Idee.md`
- ↓ heruntergeladen: `.obsidian/app.json`
- ↑ hochgeladen: `Tagebuch/2026-11-05.md`
```

- Einträge entstehen nur, wenn etwas übertragen wurde oder ein Fehler auftrat. Neueste stehen oben,
  alte werden automatisch entfernt (max. ca. 500 Zeilen).
- Jeder Eintrag nennt die **Plugin-Version** des Geräts (`· v1.12.2`, seit 1.12.0).
- **Start-Eintrag:** Hat ein Lauf etwas zu übertragen, steht sofort `⏳ läuft … · geplant: ↑ · ↓ · 🔀/⚠ · 🗑`
  im Protokoll; der End-Eintrag ersetzt ihn. Endet ein Lauf nie (App geschlossen, Absturz), markiert
  der nächste Eintrag ihn als `⚠ nicht beendet`. Läufe ohne Änderungen schreiben weiterhin nichts.
- Ein Elternlink wie `[[Sync-Protokoll]]` in der ersten Zeile bleibt erhalten; der Kopf steht nur einmal (seit 1.12.2).
- Dateipfade erscheinen bei neuen Einträgen standardmäßig als neutraler Code (keine `[[Wiki-Links]]`), damit die Geräte-Protokolle
  die Graphensicht nicht überfrachten. Falls gewünscht, lassen sich Wiki-Links in den Einstellungen aktivieren; bestehende Links im Protokoll werden nicht automatisch gelöscht (nur über „Alte Links bereinigen“).
- Zugangsdaten (Token, Secret, Verbindungscode) werden nie protokolliert.
- Befehl: **„Sync-Protokoll dieses Geräts öffnen“**. Abschalten und Ordner ändern geht in den Plugin-Einstellungen.

## Entwicklung

```bash
npm install
npm test        # Simulation mit zwei Geräten und einem Fake-Drive
npm run build   # erzeugt main.js
```

Aufbau:
- `src/plan.ts`: entscheidet pro Datei, was zu tun ist (3-Wege-Vergleich, reine Logik)
- `src/merge.ts`: 3-Wege-Merge mit Markdown-gerechter Markierung kritischer Stellen
- `src/sync.ts`: führt den Plan aus
- `src/drive.ts`: Google Drive API (v3)
- `src/backup.ts`: lokale Sicherungen vor dem Überschreiben/Löschen
- `src/isolation.ts`: Zurückstellen einzelner Dateien nach Fehlern
- `src/http.ts`: Auswertung der HTTP-Statuscodes (Wiederholen, Abbrechen, Meldung)
- `src/auth.ts`: Google-Anmeldung (OAuth mit PKCE) und Verbindungscode
- `src/config.ts`: welche Dateien aus `.obsidian` synchronisiert werden
- `src/paths.ts`: Prüfung von Pfaden und Namen aus Google Drive
- `src/secrets.ts`: Zugangsdaten im Schlüsselbund von Obsidian
- `src/log.ts`: Sync-Protokoll pro Gerät
- `src/main.ts`: Plugin, Einstellungen, automatische Auslöser

### Neue Version veröffentlichen

1. Version in `manifest.json` und `package.json` erhöhen (z. B. `1.2.0`) und in `versions.json` ergänzen.
2. Committen und auf `main` pushen.

GitHub Actions merkt, dass es zu dieser Version noch kein Release gibt, testet und baut das Plugin
und legt Tag und Release mit `main.js`, `manifest.json` und `styles.css` an. BRAT installiert die neue Version
danach automatisch auf allen Geräten. Pushes ohne Versionsänderung erzeugen kein neues Release.
