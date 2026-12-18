import type { PlannedRun, SyncEvent, SyncResult } from "./sync";

/**
 * Sync log as a note per device: "<folder>/<device>.md".
 * Only that device writes its file, so there are never conflicts.
 * Newest entries on top; old entries are removed automatically.
 */

export const LOG_MAX_LINES = 500;
const MAX_FILES_PER_ENTRY = 25;

const pad = (n: number) => String(n).padStart(2, "0");

export function formatDateTime(d: Date): string {
	return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(
		d.getMinutes()
	)}:${pad(d.getSeconds())}`;
}

export function safeFileName(name: string): string {
	return name.replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || "Gerät";
}

export function logPath(folder: string, device: string): string {
	return `${folder.replace(/^\/+|\/+$/g, "")}/${safeFileName(device)}.md`;
}

/** True for files inside the log folder (all devices' logs). */
export function makeLogMatcher(folder: string) {
	const prefix = folder.replace(/^\/+|\/+$/g, "") + "/";
	return (path: string) => path.startsWith(prefix);
}

const LABEL: Record<SyncEvent["kind"], string> = {
	up: "↑ hochgeladen",
	down: "↓ heruntergeladen",
	delLocal: "🗑 hier gelöscht (auf anderem Gerät gelöscht)",
	delRemote: "🗑 in Google Drive gelöscht",
	merged: "🔀 automatisch zusammengeführt",
	marked: "⚠ Konflikt in der Notiz markiert",
	copy: "⚠ Konfliktkopie angelegt",
	rebased: "↓ Fassung aus Google Drive übernommen (eigene gesichert, Sync-Stand fehlte)",
	unconfirmed: "⏸ nur auf diesem Gerät – nicht hochgeladen, bitte prüfen",
	error: "❌ Fehler",
};

/**
 * Text from outside (file names from Google Drive, error messages) is shown as
 * inline code, where Markdown and HTML are not interpreted. So a file name
 * cannot place links, images or HTML in the log note.
 */
export function code(text: string): string {
	// eslint-disable-next-line no-control-regex
	const clean = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/`/g, "'").trim();
	return `\`${clean.slice(0, 300) || " "}\``;
}

function link(path: string, wikiLinks = false): string {
	// Plain code by default so sync log files never turn devices into Graph View hubs;
	// optional Wiki-Links if explicitly enabled in settings.
	if (wikiLinks) {
		const plain = !/[[\]|#^<>`\\]/.test(path);
		if (plain && path.endsWith(".md") && !path.startsWith(".")) return `[[${path.slice(0, -3)}]]`;
	}
	return code(path);
}

/**
 * Converts legacy [[Note]] Wiki-Links inside existing sync log entries into
 * safe inline code (`Note.md`) so device logs do not pollute Obsidian's Graph View.
 */
export function stripLogWikiLinks(text: string): string {
	return text.replace(
		/^(- [^:\n]+: )(.*)$/gm,
		(_m, prefix: string, rest: string) => {
			let cleaned = rest.replace(
				/^\[\[([^\]\n`]+)\]\]/,
				(_m1: string, target: string) => code(`${target}.md`)
			);
			cleaned = cleaned.replace(
				/\(von \[\[([^\]\n`]+)\]\]\)/g,
				(_m2: string, t2: string) => `(von ${code(`${t2}.md`)})`
			);
			return `${prefix}${cleaned}`;
		}
	);
}

/**
 * Builds one log entry. Returns null if nothing worth logging happened
 * (transfers of log files themselves are ignored, otherwise the devices would
 * keep triggering each other).
 */
export function formatEntry(
	start: Date,
	durationMs: number,
	result: SyncResult | null,
	fatalError: string | null,
	isLogFile: (path: string) => boolean,
	wikiLinks = false,
	/** Plugin version of this device, shown in each entry (which device runs which version) */
	version?: string
): string | null {
	const events = (result?.events ?? []).filter((e) => !isLogFile(e.path));
	if (!fatalError && events.length === 0 && !(result?.errors.length)) return null;

	const failed = !!fatalError || events.some((e) => e.kind === "error");
	const secs = (durationMs / 1000).toFixed(1).replace(".", ",");
	const ver = version ? ` · v${version.replace(/[^\w.+-]/g, "").slice(0, 20)}` : "";
	const lines = [`## ${formatDateTime(start)} · ${failed ? "❌" : "✓"} ${secs} s${ver}`];

	if (fatalError) lines.push(`- ❌ Synchronisierung abgebrochen: ${code(fatalError)}`);

	const count = (k: SyncEvent["kind"]) => events.filter((e) => e.kind === k).length;
	const summary = [
		["↑", count("up")],
		["↓", count("down") + count("rebased")],
		["🗑", count("delLocal") + count("delRemote")],
		["🔀", count("merged")],
		["⚠", count("marked") + count("copy")],
		["❌", count("error")],
		["⏸", result?.held ?? 0],
		["💾", result?.backedUp ?? 0],
	]
		.filter(([, n]) => n)
		.map(([s, n]) => `${s} ${n}`);
	if (summary.length) lines.push(`- ${summary.join(" · ")}`);

	// Most important first: errors, conflicts, then the rest.
	const order: SyncEvent["kind"][] = ["error", "unconfirmed", "marked", "copy", "rebased", "merged", "delLocal", "delRemote", "down", "up"];
	const sorted = [...events].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
	for (const e of sorted.slice(0, MAX_FILES_PER_ENTRY)) {
		let line = `- ${LABEL[e.kind]}: ${link(e.path, wikiLinks)}`;
		if (e.kind === "copy" && e.detail) line += ` (von ${link(e.detail, wikiLinks)})`;
		if (e.kind === "error" && e.detail) line += ` – ${code(e.detail)}`;
		lines.push(line);
	}
	if (sorted.length > MAX_FILES_PER_ENTRY) lines.push(`- … und ${sorted.length - MAX_FILES_PER_ENTRY} weitere`);
	if (result?.configChanged) lines.push("- ⚙ Einstellungen übernommen (Obsidian neu laden)");
	if (result?.rebase) {
		lines.push("- 🔁 Abgleich ohne Sync-Stand: abweichende Dateien aus Google Drive übernommen, eigene Fassungen liegen in der lokalen Sicherung");
	}
	if (result?.unconfirmed?.length) {
		lines.push(`- ⏸ ${result.unconfirmed.length} Datei(en) gibt es nur auf diesem Gerät. Sie wurden nicht hochgeladen, weil sie anderswo gelöscht sein können (Befehl „Nur hier vorhandene Dateien hochladen“)`);
	}
	if (result?.held) {
		lines.push(`- ⏸ ${result.held} Datei(en) nach einem Fehler zurückgestellt, nächster Versuch automatisch (Befehl „Dateien mit Sync-Fehlern anzeigen“)`);
	}
	return lines.join("\n");
}

/** Heading mark of a run that has started and not (yet) ended. */
const RUNNING = "⏳ läuft …";
const UNFINISHED = "⚠ nicht beendet (App geschlossen oder abgestürzt?)";

/** Entry written when a run with real work starts; replaced by the normal entry at its end. */
export function formatStartEntry(start: Date, planned: PlannedRun, version?: string): string {
	const ver = version ? ` · v${version.replace(/[^\w.+-]/g, "").slice(0, 20)}` : "";
	const parts = [
		["↑", planned.up],
		["↓", planned.down],
		["🔀/⚠", planned.conflicts],
		["🗑", planned.delLocal + planned.delRemote],
	]
		.filter(([, n]) => n)
		.map(([sym, n]) => `${sym} ${n}`);
	const lines = [`## ${formatDateTime(start)} · ${RUNNING}${ver}`, `- geplant: ${parts.join(" · ") || "–"}`];
	if (planned.rebase) lines.push("- 🔁 Abgleich ohne Sync-Stand");
	if (planned.waiting) lines.push(`- ⏸ ${planned.waiting} Datei(en) warten auf Bestätigung`);
	return lines.join("\n");
}

/**
 * Takes the start entry of this run out of the log text (its end entry replaces it)
 * and marks start entries of earlier runs, which never ended, as unfinished.
 */
export function settleStartEntries(text: string, start: Date | null): string {
	const own = start ? `## ${formatDateTime(start)} · ${RUNNING}` : null;
	const parts = text.split(/\n(?=## )/);
	const kept = parts.filter((p) => !(own && p.startsWith(own)));
	return kept.join("\n").split(` · ${RUNNING}`).join(` · ${UNFINISHED}`);
}

function header(device: string): string {
	// eslint-disable-next-line no-control-regex
	const safeDev = device.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/[[\]<>`]/g, "").trim() || "Gerät";
	return (
		`# Sync-Protokoll – ${safeDev}\n\n` +
		`> Neueste Einträge oben. Diese Datei schreibt nur das Gerät „${safeDev}“. ` +
		`Ältere Einträge werden automatisch entfernt. Einträge entstehen nur, wenn etwas übertragen wurde oder ein Fehler auftrat.\n`
	);
}

/**
 * Splits the text above the first entry into what the user put there:
 * `lead` – lines above the plugin's heading and parent links (a line that is
 * only "[[Sync-Protokoll]]"), which the vault keeps on the first line – and
 * `custom` – anything below it. The plugin's own heading and note are dropped
 * wherever they appear, so they are never written twice.
 */
function extractCustomPreamble(head: string): { lead: string; custom: string } {
	if (!head.trim()) return { lead: "", custom: "" };
	const lines = head.replace(/\r\n/g, "\n").split("\n");
	const lead: string[] = [];
	const rest: string[] = [];
	let seenHeading = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line.startsWith("# Sync-Protokoll")) {
			seenHeading = true;
			continue;
		}
		if (line.startsWith("> Neueste Einträge oben.")) {
			while (i + 1 < lines.length && lines[i + 1].startsWith(">")) i++;
			continue;
		}
		// A line that is only a wiki link is the parent link: it belongs on top.
		const parentLink = /^\[\[[^\]]+\]\]$/.test(line.trim());
		(seenHeading && !parentLink ? rest : lead).push(parentLink ? line.trim() : line);
	}
	const leadText = [...new Set(lead.map((l) => l.trimEnd()))].join("\n").replace(/\n{2,}/g, "\n").trim();
	const leadLines = new Set(leadText.split("\n").map((l) => l.trim()).filter(Boolean));
	const custom = rest
		.filter((l) => !leadLines.has(l.trim()))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return { lead: leadText, custom };
}

/** Puts the new entry on top and keeps at most maxLines lines of entries. */
export function addEntry(
	existing: string,
	entry: string,
	device: string,
	maxLines = LOG_MAX_LINES,
	stripWikiLinks = false
): string {
	const firstEntry = existing.indexOf("\n## ");
	const headPart = firstEntry >= 0 ? existing.slice(0, firstEntry) : existing;
	const { lead, custom } = extractCustomPreamble(headPart);
	let old = firstEntry >= 0 ? existing.slice(firstEntry + 1) : "";
	if (stripWikiLinks && old) old = stripLogWikiLinks(old);
	const entries = [entry, ...old.split(/\n(?=## )/).map((e) => e.trim()).filter(Boolean)];
	const kept: string[] = [];
	let lines = 0;
	for (const e of entries) {
		const n = e.split("\n").length + 1;
		if (kept.length && lines + n > maxLines) break;
		kept.push(e);
		lines += n;
	}
	const extra = custom ? `\n${custom}\n` : "";
	return `${lead ? `${lead}\n` : ""}${header(device)}${extra}\n${kept.join("\n\n")}\n`;
}
