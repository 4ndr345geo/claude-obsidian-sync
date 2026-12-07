import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { authorizeDesktop, scopeUrl } from "./auth";
import type { ConfigSyncOptions } from "./config";
import type DriveSyncPlugin from "./main";
import { DevicesOverviewModal, PairingPinModal } from "./modals";
import { isSafeSyncPath } from "./paths";
import { cleanFolderName, DEFAULT_LOG_FOLDER, defaultDeviceName, trimSlashes } from "./settings";

export class DriveSyncSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: DriveSyncPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const p = this.plugin;
		const s = p.settings;
		containerEl.empty();

		// Header with the installed version
		const releases = "https://github.com/4ndr345geo/claude-obsidian-sync/releases";
		new Setting(containerEl)
			.setName(p.manifest.name)
			.setDesc(`Installierte Version: ${p.manifest.version}`)
			.addExtraButton((b) =>
				b
					.setIcon("external-link")
					.setTooltip("Alle Versionen und Änderungen auf GitHub")
					.onClick(() => window.open(releases))
			);

		containerEl.createEl("h3", { text: "Verbindung" });
		const status = containerEl.createDiv({ cls: "setting-item-description" });
		status.setText(
			p.isConnected()
				? `✓ Verbunden mit Google-Konto ${p.accountLabel()}. Ordner in Google Drive: „${s.folderName}“`
				: "Nicht verbunden. Anleitung: siehe README des Plugins."
		);
		containerEl.createDiv({
			cls: "setting-item-description",
			text: p.usesKeychain()
				? "Zugangsdaten: im Schlüsselbund von Obsidian gespeichert, nicht im Vault-Ordner."
				: `Zugangsdaten: unverschlüsselt in ${this.app.vault.configDir}/plugins/${p.manifest.id}/data.json ` +
					"(diese Obsidian-Version hat keinen Schlüsselbund – ab 1.11.4 werden sie dorthin verschoben).",
		});

		if (Platform.isDesktopApp) {
			new Setting(containerEl)
				.setName("OAuth Client-ID")
				.setDesc("Aus der Google Cloud Console (Typ „Desktop-App“).")
				.addText((t) =>
					t.setValue(s.clientId).onChange(async (v) => {
						s.clientId = v.trim();
						await p.saveAll();
					})
				);
			new Setting(containerEl).setName("OAuth Client-Secret").addText((t) => {
				t.inputEl.type = "password";
				t.setValue(s.clientSecret).onChange(async (v) => {
					s.clientSecret = v.trim();
					await p.saveAll();
				});
			});
			new Setting(containerEl)
				.setName("Google-Drive-Berechtigung")
				.setDesc(
					"„Vollzugriff (drive)“ wird benötigt, damit auch direkt in Google Drive (z. B. von Claude oder im Browser) erstellte .md-Dateien und Unterordner synchronisiert werden. " +
						"Nach einer Umstellung einmalig unten auf „Verbinden“ klicken (und in der Google Cloud Console unter Datenzugriff ggf. .../auth/drive hinzufügen)."
				)
				.addDropdown((d) =>
					d
						.addOption("drive", "Vollzugriff (drive) – für Claude & Drive-Web")
						.addOption("drive.file", "Minimal (drive.file) – nur Plugin-Dateien")
						.setValue(s.driveScope)
						.onChange(async (v) => {
							s.driveScope = v === "drive.file" ? "drive.file" : "drive";
							await p.saveAll();
							this.display();
						})
				);
			if (p.isConnected() && s.driveScope === "drive" && s.grantedScope !== "drive") {
				containerEl.createEl("p", {
					cls: "mod-warning",
					text:
						s.grantedScope === "drive.file"
							? "⚠ Die aktive Anmeldung nutzt noch „drive.file“: Dateien, die Claude oder Google Drive selbst erstellt haben, bleiben unsichtbar. Bitte jetzt einmalig auf „Verbinden“ klicken."
							: "⚠ Bestehende Verbindung stammt aus einer älteren Version (vermutlich „drive.file“). Damit von Claude oder in Drive erstellte .md-Dateien synchronisiert werden, bitte einmalig auf „Verbinden“ klicken.",
				});
			}
			new Setting(containerEl)
				.setName(p.isConnected() ? "Neu verbinden" : "Mit Google Drive verbinden")
				.setDesc("Öffnet den Browser zur Google-Anmeldung.")
				.addButton((b) =>
					b
						.setButtonText("Verbinden")
						.setCta()
						.onClick(async () => {
							if (!s.clientId || !s.clientSecret) {
								new Notice("Bitte zuerst Client-ID und Client-Secret eintragen.");
								return;
							}
							try {
								const refreshToken = await authorizeDesktop(
									s.clientId,
									s.clientSecret,
									scopeUrl(s.driveScope)
								);
								await p.applyDesktopAuthorization(refreshToken);
								new Notice("Mit Google Drive verbunden ✓");
								this.display();
								p.sync(true);
							} catch (e) {
								new Notice(`Verbindung fehlgeschlagen: ${(e as Error).message}`, 8000);
							}
						})
				);
		}

		if (p.isConnected()) {
			new Setting(containerEl)
				.setName("Weiteres Gerät verbinden")
				.setDesc(
					"QR-Code mit der Kamera von iPad/iPhone/Android scannen – oder den verschlüsselten Code kopieren. " +
						"Geschützt durch eine Einmal-PIN aus vier zufälligen Wörtern, vier Ziffern und einem Sonderzeichen (höchstens 20 Zeichen)."
				)
				.addButton((b) =>
					b
						.setButtonText("QR-Code anzeigen")
						.setCta()
						.onClick(() => void p.showQrModal())
				)
				.addButton((b) =>
					b.setButtonText("Code kopieren").onClick(async () => {
						const { code: copied, pin } = await p.encryptedConnection();
						await navigator.clipboard.writeText(copied);
						new PairingPinModal(this.app, pin).open();
						// Best effort: do not leave the code in the clipboard (history, cloud clipboard).
						window.setTimeout(async () => {
							try {
								if ((await navigator.clipboard.readText()) === copied) await navigator.clipboard.writeText("");
							} catch {
								/* clipboard not readable (e.g. app in background) */
							}
						}, 60_000);
					})
				);
		}

		let code = "";
		new Setting(containerEl)
			.setName("Verbindungscode einfügen")
			.setDesc(
				"Für Handy/Tablet (unterstützt verschlüsselte ODS3:- und ODS2:-Codes mit PIN sowie ältere ODS1:-Codes). Einfacher: am Computer „QR-Code anzeigen“ wählen."
			)
			.addText((t) => t.setPlaceholder("ODS3:…").onChange((v) => (code = v)))
			.addButton((b) =>
				b.setButtonText("Übernehmen").onClick(() => p.connectWithCode(code, () => this.display()))
			);

		if (p.isConnected()) {
			new Setting(containerEl)
				.setName("Graphische Sync-Zentrale öffnen")
				.setDesc("Öffnet das interaktive Dashboard mit Netzwerk-Topologie, aktiven Geräten und Kontrollzentrum.")
				.addButton((b) =>
					b
						.setButtonText("Sync-Zentrale öffnen")
						.setCta()
						.onClick(() => {
							void p.openSyncDashboard();
						})
				);

			new Setting(containerEl)
				.setName("Angemeldete Geräte anzeigen")
				.setDesc("Öffnet die Übersicht aller synchronisierenden Geräte, deren Status und letzter Sync.")
				.addButton((b) =>
					b.setButtonText("Geräte-Übersicht öffnen").onClick(() => {
						new DevicesOverviewModal(this.app, p).open();
					})
				);

			new Setting(containerEl)
				.setName("Dieses Gerät trennen")
				.setDesc("Trennt nur dieses einzelne Gerät von Google Drive. Andere Geräte bleiben synchronisiert.")
				.addButton((b) =>
					b
						.setButtonText("Dieses Gerät trennen")
						.setWarning()
						.onClick(async () => {
							await p.disconnectLocalOnly();
							this.display();
						})
				);

			new Setting(containerEl)
				.setName("Alle Geräte abmelden")
				.setDesc("Widerruft das Google-OAuth-Token. Meldet alle synchronisierenden Geräte (Desktop, Handy, Tablet) gleichzeitig ab.")
				.addButton((b) =>
					b
						.setButtonText("Alle Geräte abmelden")
						.setWarning()
						.onClick(() => {
							p.confirmDisconnectAll(() => this.display());
						})
				);
		}

		containerEl.createEl("h3", { text: "Synchronisierung" });

		new Setting(containerEl)
			.setName("Ordnername in Google Drive")
			.setDesc("Muss auf allen Geräten gleich sein.")
			.addText((t) =>
				t.setValue(s.folderName).onChange(async (v) => {
					s.folderName = cleanFolderName(v) || s.folderName;
					await p.saveAll();
				})
			);

		new Setting(containerEl)
			.setName("Gerätename")
			.setDesc("Erscheint im Namen von Konfliktkopien.")
			.addText((t) =>
				t.setValue(s.deviceName).onChange(async (v) => {
					s.deviceName = v.trim() || defaultDeviceName();
					await p.saveAll();
				})
			);

		new Setting(containerEl)
			.setName("Automatisch synchronisieren alle … Minuten")
			.setDesc("0 = aus")
			.addSlider((sl) =>
				sl
					.setLimits(0, 30, 1)
					.setValue(s.autoSyncMinutes)
					.setDynamicTooltip()
					.onChange(async (v) => {
						s.autoSyncMinutes = v;
						await p.saveAll();
						p.restartInterval();
					})
			);

		const toggle = (name: string, desc: string, key: "syncOnStartup" | "syncAfterEdit" | "syncOnResume" | "showNotices") =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addToggle((t) =>
					t.setValue(s[key]).onChange(async (v) => {
						s[key] = v;
						await p.saveAll();
					})
				);
		toggle("Beim Start synchronisieren", "Empfohlen.", "syncOnStartup");
		toggle("Nach dem Bearbeiten synchronisieren", "10 Sekunden nach der letzten Änderung. Empfohlen.", "syncAfterEdit");
		toggle("Beim Zurückkehren in die App synchronisieren", "Wichtig für Handy und Tablet.", "syncOnResume");
		toggle("Meldung bei jeder Synchronisierung", "Zeigt eine Meldung, wenn Dateien übertragen wurden.", "showNotices");

		containerEl.createEl("h3", { text: "Einstellungen (.obsidian) synchronisieren" });
		const cfg = s.config;
		const cfgToggle = (name: string, desc: string, key: keyof ConfigSyncOptions, refresh = false) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addToggle((t) =>
					t.setValue(cfg[key]).onChange(async (v) => {
						cfg[key] = v;
						await p.saveAll();
						if (refresh) this.display();
					})
				);
		cfgToggle(
			"Einstellungen synchronisieren",
			"Überträgt Obsidian-Einstellungen, Themes und Plugins auf alle Geräte. Auf jedem Gerät einschalten, " +
				"zuerst auf dem Gerät mit den besten Einstellungen. Fensterlayout und der Zugang dieses Plugins bleiben " +
				"immer gerätespezifisch.",
			"enabled",
			true
		);
		if (cfg.enabled) {
			cfgToggle("Allgemeine Einstellungen", "Editor, Dateien & Links, Tastenkürzel, Kern-Plugins, Lesezeichen …", "settings");
			cfgToggle("Darstellung", "Themes und CSS-Snippets", "appearance");
			cfgToggle("Community-Plugins", "Installierte Plugins, ob sie aktiv sind, und ihre Einstellungen", "plugins");
		}

		containerEl.createEl("h3", { text: "Protokoll" });
		new Setting(containerEl)
			.setName("Sync-Protokoll schreiben")
			.setDesc(
				`Jedes Gerät schreibt in eine eigene Notiz („${s.logFolder}/${s.deviceName}.md“). So kannst du z. B. am ` +
					"Computer nachlesen, was auf dem iPad passiert ist. Einträge nur bei Übertragungen und Fehlern."
			)
			.addToggle((t) =>
				t.setValue(s.logEnabled).onChange(async (v) => {
					s.logEnabled = v;
					await p.saveAll();
					this.display();
				})
			)
			.addButton((b) => b.setButtonText("Öffnen").onClick(() => p.openLog()));
		if (s.logEnabled) {
			new Setting(containerEl)
				.setName("Ordner für Protokolle")
				.setDesc("Auf allen Geräten gleich lassen.")
				.addText((t) =>
					t.setValue(s.logFolder).onChange(async (v) => {
						const folder = trimSlashes(v.trim());
						s.logFolder = isSafeSyncPath(folder, this.app.vault.configDir) ? folder : DEFAULT_LOG_FOLDER;
						await p.saveAll();
					})
				);

			new Setting(containerEl)
				.setName("Wiki-Links im Sync-Protokoll verwenden")
				.setDesc(
					"Standardmäßig deaktiviert, damit Sync-Protokolle der Rechner nicht als riesige Knotenpunkte in der Graphensicht erscheinen. " +
						"Deaktiviert werden neue Einträge als neutraler Text formatiert; bestehende Links im Protokoll bleiben erhalten."
				)
				.addToggle((t) =>
					t.setValue(s.logWikiLinks).onChange(async (v) => {
						s.logWikiLinks = v;
						await p.saveAll();
						this.display();
					})
				)
				.addButton((b) =>
					b.setButtonText("Alte Links bereinigen").onClick(async () => {
						const count = await p.cleanAllLogWikiLinks();
						new Notice(
							count > 0
								? `${count} Protokolldatei(en) von Wiki-Links bereinigt ✓`
								: "Alle Sync-Protokolle sind bereits bereinigt ✓"
						);
					})
				);
		}

		containerEl.createEl("h3", { text: "Sicherungen" });
		new Setting(containerEl)
			.setName("Lokale Sicherung vor dem Überschreiben")
			.setDesc(
				"Bevor die Synchronisierung eine Datei auf diesem Gerät überschreibt oder löscht, wird die bisherige Version " +
					`in ${this.app.vault.configDir}/sync-history gesichert (nur auf diesem Gerät, bleibt auch nach dem Deinstallieren erhalten). ` +
					"Zurückholen: Befehl „Frühere Version aus lokaler Sicherung wiederherstellen“."
			)
			.addToggle((t) =>
				t.setValue(s.backupEnabled).onChange(async (v) => {
					s.backupEnabled = v;
					await p.saveAll();
					this.display();
				})
			)
			.addButton((b) => b.setButtonText("Anzeigen").onClick(() => p.showBackups()));
		if (s.backupEnabled) {
			new Setting(containerEl)
				.setName("Sicherungen aufbewahren (Tage)")
				.addSlider((sl) =>
					sl
						.setLimits(1, 90, 1)
						.setValue(s.backupKeepDays)
						.setDynamicTooltip()
						.onChange(async (v) => {
							s.backupKeepDays = v;
							await p.saveAll();
						})
				);
			new Setting(containerEl)
				.setName("Höchstens belegter Speicher (MB)")
				.setDesc("Darüber werden die ältesten Sicherungen entfernt. Einzelne Dateien über einem Viertel davon (max. 50 MB) werden nicht gesichert.")
				.addSlider((sl) =>
					sl
						.setLimits(50, 2000, 50)
						.setValue(s.backupMaxMB)
						.setDynamicTooltip()
						.onChange(async (v) => {
							s.backupMaxMB = v;
							await p.saveAll();
						})
				);
		}

		containerEl.createEl("h3", { text: "Erweitert" });
		new Setting(containerEl)
			.setName("Größte Datei, die auf diesem Gerät synchronisiert wird (MB)")
			.setDesc(
				"Schutz vor Speichermangel: Größere Dateien werden hier weder gelesen noch heruntergeladen und nicht gelöscht. " +
					"Notizen über 15 MB werden nie als Text zusammengeführt. Standard: 200 MB auf Handy/Tablet, 2000 MB am Computer."
			)
			.addSlider((sl) =>
				sl
					.setLimits(10, 2000, 10)
					.setValue(Math.min(s.maxFileMB, 2000))
					.setDynamicTooltip()
					.onChange(async (v) => {
						s.maxFileMB = v;
						await p.saveAll();
					})
			);
		new Setting(containerEl)
			.setName("Ausschließen")
			.setDesc(
				"Ein Muster pro Zeile, z. B. „Privat/**“, „*.mp4“ oder für ein einzelnes Plugin " +
					"„.obsidian/plugins/obsidian-git/**“."
			)
			.addTextArea((t) => {
				t.inputEl.rows = 5;
				t.setValue(s.excludes).onChange(async (v) => {
					s.excludes = v;
					await p.saveAll();
				});
			});
	}
}
