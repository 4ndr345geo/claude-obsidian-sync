import { debounce, Notice, Platform, Plugin, requestUrl, TAbstractFile, TFile } from "obsidian";
import {
	exportEncryptedConnection,
	importConnection,
	importEncryptedConnection,
	isEncryptedConnection,
} from "./auth";
import { GDriveSyncDashboardView, VIEW_TYPE_GDRIVE_SYNC } from "./dashboardView";
import { Credentials, DriveClient, DriveError } from "./drive";
import { addEntry, formatDateTime, formatEntry, formatStartEntry, logPath, makeLogMatcher, settleStartEntries, stripLogWikiLinks } from "./log";
import {
	BackupListModal,
	ConfirmConnectModal,
	ConfirmDisconnectModal,
	confirmMassDelete,
	confirmUploadUnconfirmed,
	ConflictListModal,
	DevicesOverviewModal,
	FailureListModal,
	LINK_ACTION,
	PinPromptModal,
	QrModal,
} from "./modals";
import { decryptWithPinThrottle } from "./pinThrottle";
import { SecretStore } from "./secrets";
import {
	defaultDeviceName,
	defaultSettings,
	normalizeSettings,
	normalizeState,
	PluginData,
	Settings,
	isRecord,
	trimSlashes,
} from "./settings";
import { DriveSyncSettingTab } from "./settingsTab";
import { MassDeleteError, PlannedRun, SyncEngine, SyncResult, SyncState } from "./sync";
import { findConflictFiles } from "./vaultScan";

/** The internal command registry of Obsidian, missing from the public typings. */
interface AppWithCommands {
	commands?: { executeCommandById(id: string): boolean };
}

export default class DriveSyncPlugin extends Plugin {
	settings!: Settings;
	state!: SyncState;
	drive!: DriveClient;
	engine!: SyncEngine;

	private syncing = false;
	private pending = false;
	private lastSync = 0;
	private lastError = "";
	private statusEl!: HTMLElement;
	private intervalId: number | null = null;
	private secrets!: SecretStore;
	/** A sync was stopped because it would delete very many files; waits for the user. */
	private massDelete: MassDeleteError | null = null;
	/** The user confirmed the deletions for the next run only. */
	private massDeleteConfirmed = false;
	/** The user asked to upload the files held back after a re-match (next run only). */
	private uploadUnconfirmedOnce = false;
	/** Start of the current run and whether its start entry is in the log (see writeStartEntry). */
	private runStart: Date | null = null;
	private startEntryWritten = false;
	private offline = false;
	/** Login no longer valid: automatic syncs pause until the user reconnects or syncs manually. */
	private authBroken = false;
	/** Last error shown for an automatic sync – the same error is not reported every two minutes. */
	private lastReported = "";
	/** The account e-mail was already looked up in this session (avoids repeated requests). */
	private accountEmailChecked = false;

	async onload() {
		await this.loadAll();

		this.drive = new DriveClient(() => ({
			clientId: this.settings.clientId,
			clientSecret: this.settings.clientSecret,
			refreshToken: this.settings.refreshToken,
		}));
		this.engine = new SyncEngine(
			this.app,
			this.drive,
			this.state,
			() => ({
				folderName: this.settings.folderName,
				deviceName: this.settings.deviceName,
				excludes: this.settings.excludes.split("\n"),
				config: this.settings.config,
				backup: {
					enabled: this.settings.backupEnabled,
					keepDays: this.settings.backupKeepDays,
					maxTotalBytes: this.settings.backupMaxMB * 1024 * 1024,
					maxFileBytes: Math.min(50, this.settings.backupMaxMB / 4) * 1024 * 1024,
					maxVersionsPerFile: 50,
				},
				maxFileBytes: this.settings.maxFileMB * 1024 * 1024,
				// The logs of other devices change all the time; their old versions are not worth keeping.
				skipBackup: (p) => this.isLogFile(p),
				isLogFile: (p) => this.isLogFile(p),
				ownLog: this.ownLogPath(),
				onStart: (planned) => this.writeStartEntry(planned),
			}),
			`${this.app.vault.configDir}/plugins/${this.manifest.id}/base`,
			() => this.saveAll(),
			this.manifest.id
		);

		this.registerView(
			VIEW_TYPE_GDRIVE_SYNC,
			(leaf) => new GDriveSyncDashboardView(leaf, this)
		);

		this.addRibbonIcon("hard-drive", "Google Drive Sync-Zentrale & Geräte", () => {
			void this.openSyncDashboard();
		});

		this.addRibbonIcon("refresh-cw", "Mit Google Drive synchronisieren", () => this.sync(true));

		this.addCommand({
			id: "open-sync-dashboard",
			name: "Sync: Graphische Sync-Zentrale & Geräte anzeigen",
			callback: () => {
				void this.openSyncDashboard();
			},
		});

		this.addCommand({
			id: "sync-now",
			name: "Jetzt mit Google Drive synchronisieren",
			callback: () => this.sync(true),
		});

		this.addCommand({
			id: "upload-unconfirmed",
			name: "Nur hier vorhandene Dateien hochladen (nach Abgleich ohne Sync-Stand)",
			callback: () => void this.uploadUnconfirmed(),
		});

		this.addCommand({
			id: "open-log",
			name: "Sync-Protokoll dieses Geräts öffnen",
			callback: () => this.openLog(),
		});
		this.addCommand({
			id: "restore-backup",
			name: "Frühere Version aus lokaler Sicherung wiederherstellen",
			callback: () => this.showBackups(),
		});
		this.addCommand({
			id: "restore-backup-current",
			name: "Frühere Versionen dieser Datei anzeigen",
			checkCallback: (checking) => {
				const f = this.app.workspace.getActiveFile();
				if (!f) return false;
				if (!checking) void this.showBackups(f.path);
				return true;
			},
		});
		this.addCommand({
			id: "show-failures",
			name: "Dateien mit Sync-Fehlern anzeigen",
			callback: () => this.showFailures(),
		});
		this.addCommand({
			id: "show-conflicts",
			name: "Notizen mit Sync-Konflikten anzeigen",
			callback: () => this.showConflicts(),
		});

		this.addCommand({
			id: "copy-claude-project-prompt",
			name: "Claude: Aktive Notiz als Project Context XML kopieren",
			checkCallback: (checking) => {
				const f = this.app.workspace.getActiveFile();
				if (!f) return false;
				if (!checking) void this.copyNoteAsClaudeContext(f);
				return true;
			},
		});

		this.addCommand({
			id: "next-sync-conflict",
			name: "Sync: Zur nächsten Notiz mit Sync-Konflikt springen",
			callback: () => this.jumpToConflict(1),
		});

		this.addCommand({
			id: "previous-sync-conflict",
			name: "Sync: Zur vorherigen Notiz mit Sync-Konflikt springen",
			callback: () => this.jumpToConflict(-1),
		});

		this.addCommand({
			id: "disconnect-all-devices",
			name: "Sync: Alle Geräte abmelden (Google-Zugriff widerrufen)",
			callback: () => {
				this.confirmDisconnectAll();
			},
		});

		this.addCommand({
			id: "show-synced-devices",
			name: "Sync: Angemeldete Geräte anzeigen (Übersicht & Abmelden)",
			callback: () => {
				new DevicesOverviewModal(this.app, this).open();
			},
		});

		// QR code / link from another device: obsidian://gdrive-vault-sync?code=ODS1:…
		// Such a link can be opened by any website or app. It is therefore only
		// accepted while this device is not connected, and never without asking.
		this.registerObsidianProtocolHandler(LINK_ACTION, (params) => {
			if (!params.code) return;
			if (this.isConnected()) {
				new Notice(
					"Google Drive Sync: Dieses Gerät ist bereits verbunden. Der Link wurde ignoriert. " +
						"Zum Wechseln zuerst in den Einstellungen „Verbindung trennen“ wählen.",
					10000
				);
				return;
			}
			void this.connectWithCode(params.code);
		});

		this.statusEl = this.addStatusBarItem();
		this.statusEl.addClass("mod-clickable");
		this.statusEl.onClickEvent(() => this.sync(true));
		this.registerInterval(window.setInterval(() => this.renderStatus(), 30_000));
		this.renderStatus();

		this.addSettingTab(new DriveSyncSettingTab(this.app, this));

		// Sync shortly after edits stop (keeps devices close together -> fewer conflicts).
		const afterEdit = debounce(() => this.sync(false), 10_000, true);
		const onChange = (f: TAbstractFile) => {
			if (!this.settings.syncAfterEdit || this.syncing) return;
			if (f.path.startsWith(this.app.vault.configDir + "/")) return;
			if (this.isLogFile(f.path)) return; // our own log writes must not trigger a sync
			afterEdit();
		};
		this.app.workspace.onLayoutReady(() => {
			this.registerEvent(this.app.vault.on("modify", onChange));
			this.registerEvent(this.app.vault.on("create", onChange));
			this.registerEvent(this.app.vault.on("delete", onChange));
			this.registerEvent(this.app.vault.on("rename", onChange));
			if (this.settings.syncOnStartup) window.setTimeout(() => this.sync(false), 1500);
		});

		// Connection lost / back: show it at once, and catch up as soon as the device is online again.
		let reconnect: number | null = null;
		this.registerDomEvent(window, "offline", () => {
			this.offline = true;
			this.renderStatus();
		});
		this.registerDomEvent(window, "online", () => {
			if (reconnect !== null) window.clearTimeout(reconnect);
			// Wait a moment: right after "online" the connection is often not usable yet.
			reconnect = window.setTimeout(() => {
				reconnect = null;
				if (this.offline || this.lastError) void this.sync(false);
			}, 3000);
		});
		this.register(() => {
			if (reconnect !== null) window.clearTimeout(reconnect);
		});

		// Phones/tablets: sync when the app comes back to the foreground.
		this.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "visible" && this.settings.syncOnResume) {
				if (Date.now() - this.lastSync > 20_000) this.sync(false);
			}
		});

		this.restartInterval();
	}

	restartInterval() {
		if (this.intervalId !== null) window.clearInterval(this.intervalId);
		this.intervalId = null;
		const minutes = this.settings.autoSyncMinutes;
		if (minutes > 0) {
			this.intervalId = window.setInterval(() => this.sync(false), minutes * 60_000);
			this.registerInterval(this.intervalId);
		}
	}

	isConnected() {
		return !!(this.settings.clientId && this.settings.refreshToken);
	}

	async sync(manual: boolean) {
		if (!this.isConnected()) {
			if (manual) new Notice("Google Drive Sync: Bitte zuerst in den Einstellungen verbinden.");
			return;
		}
		if (this.syncing) {
			this.pending = true;
			return;
		}
		// Known to be offline: automatic syncs do not even try (saves battery, no error).
		// Local changes are not lost – the next sync finds them by their checksums.
		if (!manual && typeof navigator !== "undefined" && navigator.onLine === false) {
			this.offline = true;
			this.renderStatus();
			return;
		}
		// A stopped sync waits for the user; a manual sync checks again from scratch.
		if ((this.massDelete || this.authBroken) && !manual) return;
		this.authBroken = false;
		this.massDelete = null;
		const allowMassDelete = this.massDeleteConfirmed;
		this.massDeleteConfirmed = false;
		const uploadUnconfirmed = this.uploadUnconfirmedOnce;
		this.uploadUnconfirmedOnce = false;
		this.syncing = true;
		this.offline = false;
		const progress = manual ? new Notice("Synchronisiere …", 0) : null;
		const start = new Date();
		this.runStart = start;
		this.startEntryWritten = false;
		try {
			const result = await this.engine.run((msg) => {
				this.statusEl.setText(`☁ ${msg}`);
				progress?.setMessage(msg);
			}, allowMassDelete, manual, uploadUnconfirmed);
			if (this.drive.lastTokenScope && this.settings.grantedScope !== this.drive.lastTokenScope) {
				this.settings.grantedScope = this.drive.lastTokenScope;
				await this.saveAll();
			}
			this.lastSync = Date.now();
			void this.updateAccountEmail();
			this.lastError = result.errors[0] ?? "";
			if (!this.lastError) this.lastReported = "";
			this.report(result, manual);
			if (manual && this.settings.driveScope === "drive" && this.settings.grantedScope === "drive.file") {
				new Notice(
					"Google Drive Sync: Die aktuelle Verbindung nutzt noch „drive.file“. Damit auch direkt in Drive (z. B. von Claude) erstellte .md-Dateien synchronisieren, einmalig in den Einstellungen auf „Verbinden“ klicken.",
					12000
				);
			}
			await this.writeLog(start, result, null);
		} catch (e) {
			// The user's OK to upload waiting files is kept for the next try.
			if (uploadUnconfirmed) this.uploadUnconfirmedOnce = true;
			this.lastError = (e as Error).message;
			if (e instanceof MassDeleteError) {
				this.massDelete = e;
				if (manual) {
					progress?.hide();
					void confirmMassDelete(this.app, e).then(async (answer) => {
						if (answer === "cancel") return;
						if (answer === "keep") await this.engine.keepInsteadOfDelete(e.paths);
						else this.massDeleteConfirmed = true;
						void this.sync(true);
					});
				} else {
					new Notice(
						`Google Drive Sync: ${this.lastError} Zum Prüfen auf das Wolken-Symbol in der Statusleiste klicken.`,
						0
					);
				}
			} else if (e instanceof DriveError && e.network && !manual) {
				// No connection or a connection too slow during an automatic sync is
				// normal (plane, train): no message and no log entry, the next attempt
				// follows by itself – at the latest when the device is online again.
				this.offline = true;
				return;
			} else {
				if (e instanceof DriveError && (e.kind === "auth" || e.kind === "blocked")) this.authBroken = true;
				// A lasting problem (Google down, rate limit …) is reported once, not on every attempt.
				if (!manual && this.lastError === this.lastReported) return;
				this.lastReported = this.lastError;
				new Notice(`Google Drive Sync: ${this.lastError}`, this.authBroken ? 0 : 8000);
			}
			await this.writeLog(start, null, this.lastError);
		} finally {
			// A run that ends without a log entry (offline, repeated error) takes its start entry back.
			if (this.startEntryWritten) await this.writeLog(start, null, null);
			progress?.hide();
			this.syncing = false;
			this.renderStatus();
			if (this.pending) {
				this.pending = false;
				window.setTimeout(() => this.sync(false), 1000);
			}
		}
	}

	isLogFile(path: string): boolean {
		return this.settings.logEnabled && makeLogMatcher(this.settings.logFolder)(path);
	}

	ownLogPath(): string {
		return logPath(this.settings.logFolder, this.settings.deviceName);
	}

	/** Uploads the files that a re-match without sync state held back (user's explicit OK). */
	private async uploadUnconfirmed() {
		const waiting = Object.keys(this.state.unconfirmed ?? {}).sort();
		if (!waiting.length) {
			new Notice("Google Drive Sync: Es warten keine Dateien auf Bestätigung.");
			return;
		}
		if (!(await confirmUploadUnconfirmed(this.app, waiting))) return;
		// Consumed by the next run (also when a run is going on right now and this one queues).
		this.uploadUnconfirmedOnce = true;
		await this.sync(true);
	}

	/** Writes one entry to "Sync-Protokoll/<Gerät>.md" (only this device writes that file). */
	/**
	 * Notes in the log that a run with real work has started. If the run never
	 * ends (app closed, crash), the entry stays and the next entry marks it as
	 * unfinished. Written only for runs with work, so quiet runs do not change the log.
	 */
	private async writeStartEntry(planned: PlannedRun) {
		if (!this.settings.logEnabled || !this.runStart) return;
		const entry = formatStartEntry(this.runStart, planned, this.manifest.version);
		await this.updateLog((old) => addEntry(settleStartEntries(old, null), entry, this.settings.deviceName, undefined, false));
		this.startEntryWritten = true;
	}

	/** Changes this device's log note (creating it, and its folder, when missing). */
	private async updateLog(change: (old: string) => string) {
		const path = this.ownLogPath();
		const vault = this.app.vault;
		const existing = vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) {
			await vault.process(existing, change);
			return;
		}
		const folder = trimSlashes(this.settings.logFolder);
		if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined);
		await vault.create(path, change(""));
	}

	private async writeLog(start: Date, result: SyncResult | null, fatal: string | null) {
		if (!this.settings.logEnabled) return;
		const hadStart = this.startEntryWritten && this.runStart === start;
		this.startEntryWritten = false;
		try {
			const wikiLinks = this.settings.logWikiLinks;
			const entry = formatEntry(
				start,
				Date.now() - start.getTime(),
				result,
				fatal,
				(p) => this.isLogFile(p),
				wikiLinks,
				this.manifest.version
			);
			// This run's start entry gives way to its end entry (or just goes, if nothing happened).
			if (!entry && !hadStart) return;
			await this.updateLog((old) => {
				const settled = settleStartEntries(old, hadStart ? start : null);
				return entry ? addEntry(settled, entry, this.settings.deviceName, undefined, false) : settled;
			});
		} catch (e) {
			console.error("[Google Drive Sync] Protokoll konnte nicht geschrieben werden", e);
		}
	}

	async cleanAllLogWikiLinks(): Promise<number> {
		const folder = trimSlashes(this.settings.logFolder);
		if (!folder) return 0;
		const matchLog = makeLogMatcher(folder);
		const logFiles = this.app.vault
			.getFiles()
			.filter((f) => matchLog(f.path) && f.extension === "md");
		let cleanedCount = 0;
		for (const f of logFiles) {
			const cur = await this.app.vault.cachedRead(f);
			if (stripLogWikiLinks(cur) !== cur) {
				await this.app.vault.process(f, (old) => stripLogWikiLinks(old));
				cleanedCount++;
			}
		}
		return cleanedCount;
	}

	async openLog() {
		const f = this.app.vault.getAbstractFileByPath(this.ownLogPath());
		if (f instanceof TFile) await this.app.workspace.getLeaf(false).openFile(f);
		else new Notice("Noch kein Protokoll vorhanden – es entsteht bei der ersten Übertragung.");
	}

	private report(r: SyncResult, manual: boolean) {
		// Transfers of the log files themselves are not worth a notice.
		const ev = r.events.filter((e) => !this.isLogFile(e.path));
		const n = (...kinds: string[]) => ev.filter((e) => kinds.includes(e.kind)).length;
		const parts: string[] = [];
		if (n("up")) parts.push(`↑ ${n("up")}`);
		if (n("down")) parts.push(`↓ ${n("down")}`);
		if (n("delLocal", "delRemote")) parts.push(`🗑 ${n("delLocal", "delRemote")}`);
		if (n("merged")) parts.push(`${n("merged")} zusammengeführt`);
		if (r.marked.length) {
			const n = new Notice(
				`Google Drive Sync: In ${r.marked.length} Notiz(en) wurde dieselbe Stelle auf zwei Geräten geändert. ` +
					`Beide Versionen sind in der Notiz markiert (⚠ Sync-Konflikt):\n` +
					r.marked.join("\n") +
					"\n\nKlicken zum Öffnen.",
				20000
			);
			n.noticeEl.addEventListener("click", () => this.openNote(r.marked[0]));
		}
		if (r.conflicts.length) {
			new Notice(
				`Google Drive Sync: ${r.conflicts.length} Konflikt(e). Die ältere Version der Datei wurde gespeichert als:\n` +
					r.conflicts.join("\n"),
				15000
			);
		}
		if (r.errors.length) {
			console.error("[Google Drive Sync]", r.errors);
			new Notice(`Google Drive Sync: ${r.errors.length} Fehler – ${r.errors[0]}`, 10000);
		}
		// Only when this run took something over or held something new back – not on every run while files wait.
		if (r.rebase && ev.some((e) => e.kind === "rebased" || e.kind === "unconfirmed")) {
			const waiting = r.unconfirmed?.length ?? 0;
			new Notice(
				"Google Drive Sync: Auf diesem Gerät fehlte der Sync-Stand (z. B. nach neuem Verbinden oder langer Pause). " +
					"Abweichende Dateien wurden aus Google Drive übernommen, die eigenen Fassungen liegen in der lokalen Sicherung." +
					(waiting
						? ` ${waiting} Datei(en) gibt es nur hier – sie wurden nicht hochgeladen, weil sie auf anderen Geräten gelöscht sein können. ` +
							"Details im Sync-Protokoll; hochladen mit dem Befehl „Nur hier vorhandene Dateien hochladen“."
						: ""),
				0
			);
		}
		if (r.configChanged) {
			const n = new Notice(
				"Google Drive Sync: Einstellungen von einem anderen Gerät wurden übernommen. " +
					"Damit sie wirksam werden, Obsidian neu laden – hier tippen.",
				0
			);
			n.noticeEl.addEventListener("click", () => {
				// `commands` is not part of Obsidian's public typings.
				(this.app as unknown as AppWithCommands).commands?.executeCommandById("app:reload");
			});
		}
		if (manual || (this.settings.showNotices && parts.length)) {
			new Notice(`Google Drive Sync: ${parts.length ? parts.join(" · ") : "Alles aktuell ✓"}`);
		}
	}

	async encryptedConnection(): Promise<{ code: string; pin: string }> {
		return exportEncryptedConnection({
			clientId: this.settings.clientId,
			clientSecret: this.settings.clientSecret,
			refreshToken: this.settings.refreshToken,
		});
	}

	/**
	 * Takes over a connection code (pasted, or from a scanned QR code / tapped link).
	 * Encrypted ODS2/ODS3 codes require the separate one-time PIN before decrypting.
	 * Always shows which Google account it belongs to and asks for confirmation,
	 * so a foreign link can never silently connect this vault to someone else's Drive.
	 */
	async connectWithCode(code: string, onDone?: () => void) {
		const trimmed = code.trim();
		if (!trimmed) {
			new Notice("Bitte einen Verbindungscode eingeben.");
			return;
		}
		if (isEncryptedConnection(trimmed)) {
			new PinPromptModal(
				this.app,
				(pin) => this.decryptWithThrottle(trimmed, pin),
				(creds) => this.verifyAndConfirmCredentials(creds, onDone)
			).open();
			return;
		}
		let creds: Credentials;
		try {
			creds = importConnection(trimmed);
		} catch (e) {
			new Notice((e as Error).message);
			return;
		}
		await this.verifyAndConfirmCredentials(creds, onDone);
	}

	/**
	 * Decrypts an ODS2/ODS3 code. Wrong PINs make the wait before the next attempt
	 * grow step by step (see pinThrottle.ts); a correct PIN resets it.
	 */
	private async decryptWithThrottle(code: string, pin: string): Promise<Credentials> {
		const s = this.settings;
		return decryptWithPinThrottle(
			{ failures: s.pairingFailures, lockedUntil: s.pairingLockedUntil },
			() => importEncryptedConnection(code, pin),
			async (next) => {
				s.pairingFailures = next.failures;
				s.pairingLockedUntil = next.lockedUntil;
				await this.saveAll();
			}
		);
	}

	private async verifyAndConfirmCredentials(creds: Credentials, onDone?: () => void): Promise<void> {
		if (creds.refreshToken === this.settings.refreshToken) {
			new Notice("Dieses Gerät ist bereits mit diesem Code verbunden ✓");
			return;
		}
		let email = "";
		try {
			email = await new DriveClient(() => creds).accountEmail();
		} catch (e) {
			new Notice(`Der Verbindungscode funktioniert nicht: ${(e as Error).message}`, 10000);
			return;
		}
		new ConfirmConnectModal(this.app, email, this.isConnected(), async () => {
			Object.assign(this.settings, creds);
			this.settings.grantedScope = "";
			this.settings.accountEmail = email;
			this.resetConnectionState();
			await this.saveAll();
			new Notice(`Mit Google Drive verbunden ✓ (${email})`);
			this.renderStatus();
			onDone?.();
			void this.sync(true);
		}).open();
	}

	/** Forgets everything tied to the previous Google connection (token, file list, stopped syncs). */
	private resetConnectionState(): void {
		this.accountEmailChecked = false;
		this.drive.clearToken();
		this.state.remote = undefined;
		this.massDelete = null;
		this.authBroken = false;
	}

	/** The Google account this device synchronises with, for display. */
	accountLabel(): string {
		if (!this.isConnected()) return "nicht verbunden";
		return this.settings.accountEmail || "Google-Konto (wird ermittelt …)";
	}

	/**
	 * Looks up the e-mail address of the connected Google account once per session
	 * (connections from older versions do not have it stored yet). Best effort:
	 * a failure only means the address is not shown.
	 */
	async updateAccountEmail(): Promise<void> {
		if (!this.isConnected() || this.accountEmailChecked) return;
		this.accountEmailChecked = true;
		try {
			const email = await this.drive.accountEmail();
			if (email && email !== this.settings.accountEmail) {
				this.settings.accountEmail = email;
				await this.saveAll();
				this.renderStatus();
			}
		} catch (e) {
			this.accountEmailChecked = false;
			console.warn("[Google Drive Sync] Google-Konto konnte nicht ermittelt werden", e);
		}
	}

	async applyDesktopAuthorization(refreshToken: string): Promise<void> {
		this.settings.refreshToken = refreshToken;
		this.settings.grantedScope = this.settings.driveScope;
		this.settings.accountEmail = "";
		this.resetConnectionState();
		this.lastError = "";
		await this.saveAll();
		this.renderStatus();
		await this.updateAccountEmail();
	}

	async disconnectLocalOnly(): Promise<void> {
		this.settings.refreshToken = "";
		this.settings.grantedScope = "";
		this.settings.accountEmail = "";
		if (!Platform.isDesktopApp) this.settings.clientSecret = "";
		this.resetConnectionState();
		this.lastError = "";
		await this.saveAll();
		this.renderStatus();
	}

	confirmDisconnectAll(onAfter?: () => void): void {
		new ConfirmDisconnectModal(this.app, async () => {
			await this.disconnectAllDevices();
			onAfter?.();
		}).open();
	}

	/**
	 * Disconnects and logs out all synchronising devices by revoking the shared
	 * Google OAuth token and clearing local credentials.
	 */
	async disconnectAllDevices(): Promise<boolean> {
		const token = this.settings.refreshToken;
		let revokedRemotely = !token;
		if (token) {
			try {
				const res = await requestUrl({
					url: "https://oauth2.googleapis.com/revoke",
					method: "POST",
					contentType: "application/x-www-form-urlencoded",
					body: new URLSearchParams({ token }).toString(),
					throw: false,
				});
				revokedRemotely = res.status === 200;
				if (!revokedRemotely) {
					console.warn(`[Google Drive Sync] Token-Widerruf fehlgeschlagen (HTTP ${res.status})`);
				}
			} catch (e) {
				console.warn("[Google Drive Sync] Token konnte bei Google nicht widerrufen werden:", e);
			}
		}
		await this.disconnectLocalOnly();
		if (revokedRemotely) {
			new Notice("Alle Geräte abgemeldet: Die Google Drive-Autorisierung wurde bei Google widerrufen ✓");
		} else {
			new Notice(
				"⚠ Dieses Gerät wurde getrennt, aber das Token konnte bei Google nicht widerrufen werden (offline oder Fehler). Andere Geräte bleiben evtl. verbunden – bitte ggf. in den Google-Kontoeinstellungen prüfen.",
				12000
			);
		}
		return revokedRemotely;
	}

	/**
	 * Opens or reveals the graphical sync dashboard in Obsidian workspace
	 */
	async openSyncDashboard() {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE_GDRIVE_SYNC)[0];
		if (!leaf) {
			const rightLeaf = workspace.getRightLeaf(false);
			if (rightLeaf) {
				await rightLeaf.setViewState({
					type: VIEW_TYPE_GDRIVE_SYNC,
					active: true,
				});
				leaf = rightLeaf;
			}
		}
		if (leaf) {
			workspace.revealLeaf(leaf);
		}
	}

	/**
	 * Opens pairing QR modal with AES-256-GCM encrypted ODS3 payload + one-time PIN
	 */
	async showQrModal(): Promise<void> {
		try {
			const { code, pin } = await this.encryptedConnection();
			new QrModal(this.app, code, pin).open();
		} catch (e) {
			new Notice(`QR-Code konnte nicht erzeugt werden: ${(e as Error).message}`, 8000);
		}
	}

	async openNote(path: string) {
		const f = this.app.vault.getAbstractFileByPath(path);
		if (f instanceof TFile) await this.app.workspace.getLeaf(false).openFile(f);
	}

	async showBackups(onlyPath?: string) {
		let list = await this.engine.backups.list();
		if (onlyPath) list = list.filter((b) => b.original === onlyPath);
		if (!list.length) {
			new Notice(onlyPath ? "Für diese Datei gibt es keine Sicherung." : "Es gibt noch keine Sicherungen.");
			return;
		}
		new BackupListModal(this.app, list, async (b) => {
			if (this.syncing) {
				new Notice("Bitte warten, bis die Synchronisierung fertig ist.");
				return;
			}
			try {
				this.syncing = true;
				await this.engine.restore(b.backupPath, b.original);
				new Notice(`Wiederhergestellt: ${b.original} (Stand ${formatDateTime(new Date(b.time))}). Die ersetzte Version wurde ebenfalls gesichert.`);
				if (b.original.startsWith(this.app.vault.configDir + "/")) {
					new Notice("Einstellungen wiederhergestellt – Obsidian neu laden, damit sie wirken.", 10000);
				}
			} catch (e) {
				new Notice(`Wiederherstellen fehlgeschlagen: ${(e as Error).message}`, 10000);
			} finally {
				this.syncing = false;
			}
			void this.sync(false);
		}).open();
	}

	failureCount(): number {
		return Object.keys(this.state.failures ?? {}).length;
	}

	showFailures() {
		const entries = Object.entries(this.state.failures ?? {});
		if (!entries.length) {
			new Notice("Keine zurückgestellten Dateien ✓");
			return;
		}
		new FailureListModal(this.app, entries, async (path) => {
			const f = this.app.vault.getAbstractFileByPath(path);
			if (f instanceof TFile) await this.app.workspace.getLeaf(false).openFile(f);
		}, () => this.sync(true)).open();
	}

	async showConflicts() {
		const files = (await findConflictFiles(this.app.vault)) ?? [];
		if (!files.length) {
			new Notice("Keine offenen Sync-Konflikte ✓");
			return;
		}
		new ConflictListModal(this.app, files, (f) => this.openNote(f.path)).open();
	}

	/** Opens the next (step 1) or previous (step -1) note with a sync conflict. */
	private async jumpToConflict(step: 1 | -1) {
		const conflicts = (await findConflictFiles(this.app.vault)) ?? [];
		if (conflicts.length === 0) {
			new Notice("Keine Notizen mit Sync-Konflikten gefunden!");
			return;
		}
		const cur = this.app.workspace.getActiveFile();
		const idx = cur ? conflicts.findIndex((f) => f.path === cur.path) : step === 1 ? -1 : 0;
		const target = (((idx + step) % conflicts.length) + conflicts.length) % conflicts.length;
		const file = conflicts[target];
		await this.app.workspace.getLeaf().openFile(file);
		new Notice(`Konflikt (${target + 1}/${conflicts.length}): ${file.basename}`);
	}

	/** Copies a note as XML context block for a Claude project. */
	private async copyNoteAsClaudeContext(f: TFile) {
		const content = await this.app.vault.cachedRead(f);
		const safePath = f.path.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
		const safeBody = content.replace(/\]\]>/g, "]]]]><![CDATA[>");
		const xml = `<context>\n  <note path="${safePath}">\n<![CDATA[\n${safeBody}\n]]>\n  </note>\n</context>`;
		void navigator.clipboard.writeText(xml);
		new Notice(`Notiz [[${f.basename}]] als Claude-XML kopiert`);
	}

	renderStatus() {
		if (!this.statusEl || this.syncing) return;
		if (!this.isConnected()) {
			this.statusEl.setText("☁ nicht verbunden");
			return;
		}
		if (this.massDelete) {
			this.statusEl.setText("☁ ⚠ Bestätigung nötig");
			this.statusEl.setAttr("aria-label", this.massDelete.message);
			return;
		}
		if (this.authBroken) {
			this.statusEl.setText("☁ ⚠ neu verbinden");
			this.statusEl.setAttr("aria-label", this.lastError);
			return;
		}
		if (this.offline) {
			this.statusEl.setText("☁ offline");
			this.statusEl.setAttr(
				"aria-label",
				`${this.lastError || "Keine Verbindung"} – Änderungen werden synchronisiert, sobald wieder eine Verbindung besteht.`
			);
			return;
		}
		if (this.lastError) {
			this.statusEl.setText("☁ ⚠ Fehler");
			this.statusEl.setAttr("aria-label", this.lastError);
			return;
		}
		if (!this.lastSync) {
			this.statusEl.setText("☁ bereit");
			return;
		}
		const min = Math.floor((Date.now() - this.lastSync) / 60_000);
		const failing = this.failureCount();
		this.statusEl.setText(
			(min < 1 ? "☁ ✓ gerade eben" : `☁ ✓ vor ${min} Min.`) + (failing ? ` · ⏸ ${failing}` : "")
		);
		this.statusEl.setAttr(
			"aria-label",
			(failing ? `${failing} Datei(en) nach Fehler zurückgestellt – Befehl „Dateien mit Sync-Fehlern anzeigen“ · ` : "") +
				`Google-Konto: ${this.accountLabel()} · ` +
				`Klicken zum Synchronisieren (versucht auch zurückgestellte Dateien) · ${this.manifest.name} ${this.manifest.version}`
		);
	}

	async loadAll() {
		let data: Partial<PluginData> = {};
		try {
			const raw = (await this.loadData()) as unknown;
			if (raw && typeof raw === "object" && !Array.isArray(raw)) data = raw as Partial<PluginData>;
		} catch (e) {
			// data.json is damaged (e.g. the device was switched off while writing).
			// Keep a copy and start with default settings instead of not loading at all.
			await this.rescueBrokenData(e);
		}
		const defaults = defaultSettings(this.app.vault.getName(), defaultDeviceName(), Platform.isMobile);
		this.settings = normalizeSettings(data.settings, defaults, this.app.vault.configDir);
		this.secrets = new SecretStore(this.app, this.manifest.id, this.settings.installId);
		const inFile = isRecord(data.settings) && !!(data.settings.clientSecret || data.settings.refreshToken);
		if (this.secrets.available) {
			// Values still in data.json (older version, or pasted there) win and
			// are moved to the keychain by the save below.
			this.settings.clientSecret ||= this.secrets.get("client-secret");
			this.settings.refreshToken ||= this.secrets.get("refresh-token");
		}
		this.state = normalizeState(data.state);
		if (inFile && this.secrets.available) await this.saveAll();
	}

	private async rescueBrokenData(error: unknown) {
		console.error("[Google Drive Sync] data.json ist beschädigt", error);
		const file = `${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/data.json`;
		let kept = "";
		try {
			const copy = `${file}.defekt-${Date.now()}`;
			await this.app.vault.adapter.copy(file, copy);
			kept = ` Eine Kopie liegt unter ${copy}.`;
		} catch {
			/* nothing to keep */
		}
		new Notice(
			"Google Drive Sync: Die Einstellungsdatei des Plugins war beschädigt und wurde zurückgesetzt. " +
				"Bitte die Einstellungen prüfen und ggf. neu verbinden. Es gehen keine Notizen verloren." +
				kept,
			0
		);
	}

	/** True if the credentials are kept in Obsidian's keychain instead of data.json. */
	usesKeychain(): boolean {
		return this.secrets.available;
	}

	async saveAll() {
		const settings = { ...this.settings };
		// Only blank a value in data.json after the keychain has verifiably taken it.
		if (this.secrets.set("client-secret", settings.clientSecret)) settings.clientSecret = "";
		if (this.secrets.set("refresh-token", settings.refreshToken)) settings.refreshToken = "";
		await this.saveData({ settings, state: this.state } satisfies PluginData);
	}
}
