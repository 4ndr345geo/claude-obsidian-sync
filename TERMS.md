# Nutzungsbedingungen – claude-obsidian-sync

Stand: Dezember 2026

## 1. Geltungsbereich & Anbieter

Diese Nutzungsbedingungen gelten für das Obsidian-Plugin **„Google Drive Vault Sync“** (`claude-obsidian-sync`), ein privates Open-Source-Projekt von **4ndr345geo** (<https://github.com/4ndr345geo/claude-obsidian-sync>).

Das Plugin wird ohne kommerzielles Interesse und ohne eigene Server-Infrastruktur betrieben. Jede Nutzerin und jeder Nutzer verbindet das Plugin direkt mit dem eigenen Google-Drive-Konto über eigene OAuth-Zugangsdaten aus der Google Cloud Console.

## 2. Nutzungsvoraussetzungen & Eigenverantwortung

- Die Nutzung erfolgt direkt zwischen deinem lokalen Gerät (Obsidian) und deinem persönlichen Google-Konto über die offizielle Google Drive API.
- Für die Einrichtung und Sicherung deiner OAuth-Zugangsdaten (Client-ID, Client-Secret, Refresh-Token) sowie die Absicherung deines Google-Kontos (z. B. durch 2-Faktor-Authentifizierung) bist du selbst verantwortlich.
- Bei aktiviertem **Einstellungs-Sync (`.obsidian`)** werden auch Plugins und Konfigurationen synchronisiert. Stelle sicher, dass nur von dir autorisierte Geräte und Dienste Zugriff auf deinen Google-Drive-Sync-Ordner haben.
- Ergänzend gelten die Nutzungsbedingungen von Google (<https://policies.google.com/terms>).

## 3. Datensicherung & Haftungsausschluss

- Das Plugin wird **„wie besehen“ (as is)** unter der **ISC-Lizenz** bereitgestellt – ohne ausdrückliche oder stillschweigende Gewährleistung für ununterbrochene Verfügbarkeit, Fehlerfreiheit oder Eignung für einen bestimmten Zweck.
- Obwohl Sicherheitsmechanismen (MD5-Prüfsummen, Optimistic Concurrency, Sicherheitsstopp bei Massenlöschung sowie lokale Sicherungen unter `.obsidian/sync-history`) eingebaut sind, ersetzt eine Synchronisierung **kein unabhängiges Backup**. Erstelle regelmäßig eigene Sicherungskopien deines Vaults.
- Eine Haftung für Datenverlust, beschädigte Dateien, Synchronisationskonflikte, Ausfälle oder Kontosperrungen bei Google sowie mittelbare Schäden ist ausgeschlossen, soweit gesetzlich zulässig (ausgenommen Vorsatz und grobe Fahrlässigkeit).

## 4. Datenschutz

Informationen zur Verarbeitung von Daten über die Google Drive API findest du in der Datenschutzerklärung unter:
<https://github.com/4ndr345geo/claude-obsidian-sync/blob/main/PRIVACY.md>

## 5. Beendigung der Nutzung

Du kannst die Nutzung jederzeit beenden, indem du in Obsidian **„Dieses Gerät trennen“** bzw. **„Alle Geräte abmelden“** wählst, das Plugin deinstallierst und den Zugriff bei Bedarf unter <https://myaccount.google.com/permissions> widerrufst.

## 6. Kontakt

Fragen oder Hinweise können über die GitHub-Issues des Projekts gemeldet werden:
<https://github.com/4ndr345geo/claude-obsidian-sync/issues>
