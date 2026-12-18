import { App, FuzzySuggestModal, Modal, Setting, TFile } from "obsidian";
import qrcode from "qrcode-generator";
import type { BackupEntry } from "./backup";
import type { Credentials } from "./drive";
import type { FailureEntry } from "./isolation";
import { formatDateTime } from "./log";
import type DriveSyncPlugin from "./main";
import type { MassDeleteError } from "./sync";
import { deviceLogFiles } from "./vaultScan";

/** Action of the obsidian:// link in the pairing QR code. */
export const LINK_ACTION = "gdrive-vault-sync";

export class QrModal extends Modal {
	constructor(app: App, private code: string, private pin: string) {
		super(app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("Weiteres Gerät verbinden");
		const link = `obsidian://${LINK_ACTION}?code=${encodeURIComponent(this.code)}`;
		const qr = qrcode(0, "L");
		qr.addData(link);
		qr.make();
		const svg = new DOMParser().parseFromString(
			qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true }),
			"image/svg+xml"
		).documentElement;
		svg.setAttribute("width", "100%");
		svg.removeAttribute("height");
		const box = contentEl.createDiv();
		box.setCssStyles({
			background: "#ffffff",
			padding: "12px",
			borderRadius: "8px",
			maxWidth: "340px",
			margin: "0 auto 12px",
		});
		box.appendChild(contentEl.doc.importNode(svg, true));

		const pinBox = contentEl.createDiv({ cls: "gdrive-pin-box" });
		pinBox.createDiv({ cls: "gdrive-pin-label", text: "Einmal-PIN (nicht im QR-Code enthalten)" });
		pinBox.createDiv({ cls: "gdrive-pin-value", text: this.pin });

		const ol = contentEl.createEl("ol");
		ol.createEl("li", { text: "Auf dem Tablet/Handy Obsidian mit dem richtigen Vault öffnen – das Plugin muss dort installiert und aktiviert sein." });
		ol.createEl("li", { text: "Die Kamera-App öffnen und auf diesen QR-Code richten." });
		ol.createEl("li", { text: "Auf „In Obsidian öffnen“ tippen, die Einmal-PIN eingeben und das Google-Konto bestätigen." });
		contentEl.createEl("p", {
			cls: "mod-warning",
			text: "🔒 Der QR-Code ist per AES-256-GCM verschlüsselt. Teile QR-Code und PIN niemals zusammen (kein gemeinsamer Screenshot) und schließe das Fenster nach dem Scannen.",
		});
	}
	onClose() {
		this.contentEl.empty();
	}
}

export class PairingPinModal extends Modal {
	constructor(app: App, private pin: string) {
		super(app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("Verschlüsselter Verbindungscode kopiert");
		contentEl.createEl("p", {
			text: "Der verschlüsselte Verbindungscode liegt in deiner Zwischenablage und wird nach 60 Sekunden automatisch gelöscht.",
		});
		const pinBox = contentEl.createDiv({ cls: "gdrive-pin-box" });
		pinBox.createDiv({ cls: "gdrive-pin-label", text: "Einmal-PIN zum Entschlüsseln auf dem Zweitgerät" });
		pinBox.createDiv({ cls: "gdrive-pin-value", text: this.pin });
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "Die PIN wird nicht mitkopiert. Gib sie auf dem Zielgerät ein, nachdem du dort den Code eingefügt hast.",
		});
		new Setting(contentEl).addButton((b) => b.setButtonText("Fertig").setCta().onClick(() => this.close()));
	}
	onClose() {
		this.contentEl.empty();
	}
}

export class PinPromptModal extends Modal {
	constructor(
		app: App,
		private decrypt: (pin: string) => Promise<Credentials>,
		private onDecrypted: (creds: Credentials) => Promise<void>
	) {
		super(app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("Kopplungs-PIN eingeben");
		contentEl.createEl("p", {
			text: "Dieser Verbindungscode ist verschlüsselt. Gib die Einmal-PIN ein, die auf dem anderen Gerät angezeigt wird (vier Wörter, vier Ziffern und ein Sonderzeichen wie „HUTofenRADmais4721!“, bei älteren Versionen 6 Ziffern). Groß-/Kleinschreibung und Leerzeichen sind egal.",
		});

		let pinValue = "";
		let busy = false;
		const errEl = contentEl.createDiv({ cls: "gdrive-pin-error" });
		errEl.hide();

		const submit = async () => {
			if (busy) return;
			const cleanPin = pinValue.replace(/\s+/g, "");
			if (!cleanPin) {
				errEl.setText("Bitte die Kopplungs-PIN eingeben.");
				errEl.show();
				return;
			}
			busy = true;
			errEl.hide();
			try {
				const creds = await this.decrypt(cleanPin);
				this.close();
				await this.onDecrypted(creds);
			} catch (e) {
				errEl.setText((e as Error).message);
				errEl.show();
			} finally {
				busy = false;
			}
		};

		new Setting(contentEl)
			.setName("Einmal-PIN")
			.addText((t) => {
				t.setPlaceholder("HUTofenRADmais4721!").onChange((v) => {
					pinValue = v;
				});
				t.inputEl.setAttribute("autocapitalize", "off");
				t.inputEl.setAttribute("autocorrect", "off");
				t.inputEl.setAttribute("spellcheck", "false");
				t.inputEl.setAttribute("autocomplete", "one-time-code");
				t.inputEl.addEventListener("keydown", (ev) => {
					if (ev.key === "Enter") {
						ev.preventDefault();
						void submit();
					}
				});
				window.setTimeout(() => t.inputEl.focus(), 0);
			});

		new Setting(contentEl)
			.addButton((b) => b.setButtonText("Abbrechen").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText("Entschlüsseln")
					.setCta()
					.onClick(() => void submit())
			);
	}
	onClose() {
		this.contentEl.empty();
	}
}

export class ConfirmConnectModal extends Modal {
	constructor(
		app: App,
		private email: string,
		private replaces: boolean,
		private onConfirm: () => void | Promise<void>
	) {
		super(app);
	}
	onOpen() {
		this.titleEl.setText("Mit Google Drive verbinden?");
		if (this.replaces) {
			this.contentEl.createEl("p", {
				cls: "mod-warning",
				text: "⚠ Dieses Gerät ist bereits verbunden. Die bestehende Verbindung wird ersetzt.",
			});
		}
		this.contentEl.createEl("p", {
			text: `Dieses Gerät wird mit dem Google-Konto ${this.email || "(unbekannt)"} verbunden. Deine Notizen werden in dessen Google Drive synchronisiert.`,
		});
		this.contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "Nur bestätigen, wenn das dein eigenes Konto ist und du den Code selbst erzeugt hast.",
		});
		new Setting(this.contentEl)
			.addButton((b) => {
				b.setButtonText("Abbrechen").onClick(() => this.close());
				// Enter must not confirm by accident.
				window.setTimeout(() => b.buttonEl.focus(), 0);
			})
			.addButton((b) =>
				b
					.setButtonText("Verbinden")
					.setWarning()
					.onClick(async () => {
						this.close();
						await this.onConfirm();
					})
			);
	}
	onClose() {
		this.contentEl.empty();
	}
}

export class ConfirmDisconnectModal extends Modal {
	constructor(app: App, private onConfirm: () => void | Promise<void>) {
		super(app);
	}
	onOpen() {
		this.titleEl.setText("Alle Geräte abmelden?");
		this.contentEl.createEl("p", {
			text: "Das Google Drive OAuth-Token wird bei Google widerrufen. Alle verbundenen Geräte (Computer, Handy, Tablet) werden abgemeldet und können nicht mehr synchronisieren.",
		});
		this.contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "Deine Notizen im lokalen Vault und in Google Drive bleiben vollständig erhalten.",
		});
		new Setting(this.contentEl)
			.addButton((b) => {
				b.setButtonText("Abbrechen").onClick(() => this.close());
				window.setTimeout(() => b.buttonEl.focus(), 0);
			})
			.addButton((b) =>
				b
					.setButtonText("Alle Geräte abmelden")
					.setWarning()
					.onClick(async () => {
						this.close();
						await this.onConfirm();
					})
			);
	}
	onClose() {
		this.contentEl.empty();
	}
}

export class DevicesOverviewModal extends Modal {
	constructor(app: App, private plugin: DriveSyncPlugin) {
		super(app);
	}
	async onOpen() {
		this.titleEl.setText("Angemeldete Geräte & Synchronisierung");
		const { contentEl } = this;
		contentEl.empty();

		const ownLog = this.plugin.ownLogPath();
		const logFiles = deviceLogFiles(this.app.vault, this.plugin.settings.logFolder);

		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "Übersicht aller Geräte, die Notizen in deinen Google Drive Vault synchronisieren. Jedes Gerät schreibt in ein eigenes Protokoll.",
		});

		const currentDevice = this.plugin.settings.deviceName || "Dieses Gerät";

		// Dieses Gerät
		const thisDevEl = contentEl.createDiv({ cls: "setting-item" });
		const thisInfo = thisDevEl.createDiv({ cls: "setting-item-info" });
		thisInfo.createDiv({ cls: "setting-item-name", text: `💻 ${currentDevice} (Dieses Gerät)` });
		thisInfo.createDiv({
			cls: "setting-item-description",
			text:
				`Status: ${this.plugin.isConnected() ? "Aktiv verbunden ✓" : "Nicht verbunden"} · ` +
				`Google-Konto: ${this.plugin.accountLabel()} · Google Drive Ordner: ${this.plugin.settings.folderName}`,
		});

		// Erkannte andere Geräte aus Log-Dateien
		const otherLogs = logFiles.filter((f) => f.path !== ownLog);
		if (otherLogs.length > 0) {
			contentEl.createEl("h4", { text: "Erkannte synchronisierende Geräte im Vault:" });
			for (const f of otherLogs) {
				const devName = f.basename;

				const devEl = contentEl.createDiv({ cls: "setting-item" });
				const devInfo = devEl.createDiv({ cls: "setting-item-info" });
				devInfo.createDiv({ cls: "setting-item-name", text: `📱 ${devName}` });
				const mtime = new Date(f.stat.mtime).toLocaleString();
				devInfo.createDiv({
					cls: "setting-item-description",
					text: `Letzter Sync: ${mtime} · Protokolldatei: ${f.path}`,
				});
			}
		}

		new Setting(contentEl)
			.setName("Alle Geräte abmelden")
			.setDesc("Widerruft die Google Drive Autorisierung für alle Geräte gleichzeitig.")
			.addButton((b) =>
				b
					.setButtonText("Alle Geräte abmelden")
					.setWarning()
					.onClick(() => {
						this.close();
						this.plugin.confirmDisconnectAll();
					})
			);
	}
	onClose() {
		this.contentEl.empty();
	}
}

export class BackupListModal extends FuzzySuggestModal<BackupEntry> {
	constructor(app: App, private entries: BackupEntry[], private choose: (b: BackupEntry) => void) {
		super(app);
		this.setPlaceholder(`${entries.length} Sicherung(en) – Datei oder Datum eingeben, auswählen zum Wiederherstellen`);
	}
	getItems() {
		return this.entries;
	}
	getItemText(b: BackupEntry) {
		const kb = b.size < 1024 ? `${b.size} B` : `${Math.round(b.size / 1024)} KB`;
		return `${b.original} — Stand vor ${formatDateTime(new Date(b.time))} (${kb})`;
	}
	onChooseItem(b: BackupEntry) {
		this.choose(b);
	}
}

export class FailureListModal extends FuzzySuggestModal<[string, FailureEntry]> {
	constructor(
		app: App,
		private entries: [string, FailureEntry][],
		private open_: (path: string) => void,
		private retry: () => void
	) {
		super(app);
		this.setPlaceholder(
			`${entries.length} zurückgestellte Datei(en) – auswählen zum Öffnen. Manuell synchronisieren versucht alle erneut.`
		);
		this.setInstructions([
			{ command: "↵", purpose: "Datei öffnen" },
			{ command: "Statusleiste", purpose: "klicken = alle jetzt erneut versuchen" },
		]);
	}
	getItems() {
		return this.entries;
	}
	getItemText([path, f]: [string, FailureEntry]) {
		const next = new Date(f.nextTry);
		const pad = (n: number) => String(n).padStart(2, "0");
		const when = f.nextTry <= Date.now() ? "beim nächsten Lauf" : `ab ${pad(next.getHours())}:${pad(next.getMinutes())}`;
		return `${path}${f.folder ? "/" : ""} — ${f.error} (${f.count}×, nächster Versuch ${when})`;
	}
	onChooseItem([path]: [string, FailureEntry]) {
		this.open_(path);
	}
}

export class ConflictListModal extends FuzzySuggestModal<TFile> {
	constructor(app: App, private files: TFile[], private choose: (f: TFile) => void) {
		super(app);
		this.setPlaceholder(`${files.length} Notiz(en) mit Sync-Konflikten – auswählen zum Öffnen`);
	}
	getItems() {
		return this.files;
	}
	getItemText(f: TFile) {
		return f.path;
	}
	onChooseItem(f: TFile) {
		this.choose(f);
	}
}

/** Asks what to do after a safety stop: delete, keep (and copy back), or nothing for now. */
export function confirmMassDelete(app: App, e: MassDeleteError): Promise<"delete" | "keep" | "cancel"> {
	return new Promise((resolve) => {
		let answer: "delete" | "keep" | "cancel" = "cancel";
		const m = new Modal(app);
		m.titleEl.setText(e.config ? "Viele Einstellungsdateien löschen?" : "Viele Dateien löschen?");
		m.contentEl.createEl("p", { text: e.message });
		m.contentEl.createEl("p", {
			cls: "setting-item-description",
			text: e.config
				? "Richtig, wenn du auf einem Gerät mehrere Plugins oder Themes deinstalliert hast. Falsch, wenn auf einem " +
					"anderen Gerät noch eine Plugin-Version vor 1.3.0 läuft – sie löscht Einstellungsdateien irrtümlich in " +
					"Google Drive. Dann dort zuerst das Plugin aktualisieren (Einstellungen zeigen „Installierte Version“) " +
					"und hier „Behalten“ wählen."
				: "Das passiert z. B., wenn der Ordner in Google Drive geleert oder ersetzt wurde oder der Vault auf diesem " +
					"Gerät nicht vollständig geladen ist. Nur löschen, wenn du die Dateien wirklich gelöscht hast.",
		});
		m.contentEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"„Behalten und wiederherstellen“: Nichts wird gelöscht. Was auf einer Seite fehlt, wird von der anderen " +
				"wieder übertragen. Gelöschte Dateien liegen außerdem in .obsidian/sync-history.",
		});
		new Setting(m.contentEl)
			.addButton((b) => {
				b.setButtonText("Abbrechen").onClick(() => m.close());
				window.setTimeout(() => b.buttonEl.focus(), 0);
			})
			.addButton((b) =>
				b
					.setButtonText("Behalten und wiederherstellen")
					.setCta()
					.onClick(() => {
						answer = "keep";
						m.close();
					})
			)
			.addButton((b) =>
				b
					.setButtonText(`${e.local + e.remote} Dateien löschen`)
					.setWarning()
					.onClick(() => {
						answer = "delete";
						m.close();
					})
			);
		m.onClose = () => resolve(answer);
		m.open();
	});
}

/**
 * Asks before files that exist only on this device are uploaded after a re-match
 * without sync state: they may have been deleted on the other devices long ago.
 */
export function confirmUploadUnconfirmed(app: App, paths: string[]): Promise<boolean> {
	return new Promise((resolve) => {
		let ok = false;
		const m = new Modal(app);
		m.titleEl.setText("Nur hier vorhandene Dateien hochladen?");
		m.contentEl.createEl("p", {
			text:
				`Diese ${paths.length} Datei(en) gibt es nur auf diesem Gerät. Weil hier der Sync-Stand fehlte, ist unklar, ` +
				"ob sie neu sind oder auf anderen Geräten gelöscht wurden. Hochgeladen erscheinen sie wieder auf allen Geräten.",
		});
		const list = m.contentEl.createEl("ul");
		for (const p of paths.slice(0, 30)) list.createEl("li", { text: p });
		if (paths.length > 30) list.createEl("li", { text: `… und ${paths.length - 30} weitere` });
		new Setting(m.contentEl)
			.addButton((b) => {
				b.setButtonText("Nicht hochladen").onClick(() => m.close());
				window.setTimeout(() => b.buttonEl.focus(), 0);
			})
			.addButton((b) =>
				b
					.setButtonText(`${paths.length} Datei(en) hochladen`)
					.setWarning()
					.onClick(() => {
						ok = true;
						m.close();
					})
			);
		m.onClose = () => resolve(ok);
		m.open();
	});
}
