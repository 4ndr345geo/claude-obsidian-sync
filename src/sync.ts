import { App, normalizePath, TAbstractFile, TFile, TFolder } from "obsidian";
import SparkMD5 from "spark-md5";
import { DriveClient, DriveError, DriveFolderMeta } from "./drive";
import { ConfigSyncOptions, makeConfigFilter } from "./config";
import { conflictPath, isMergeable, mergeCanvas, mergeJson, mergeText } from "./merge";
import { BackupOptions, BackupStore } from "./backup";
import { BACKUP_FOLDER } from "./config";
import { Failures, FailureTracker, fingerprint } from "./isolation";
import { isSafeSyncPath } from "./paths";
import { Action, BaseEntry, LocalEntry, planSync, RemoteEntry } from "./plan";

export interface SyncState {
	base: Record<string, BaseEntry>;
	/** Hash cache so unchanged files don't need to be re-read on every sync. */
	cache: Record<string, { mtime: number; size: number; hash: string }>;
	folderId: string;
	folderName: string;
	/** Files that failed and are held back for a while (per-file fault isolation). */
	failures?: Failures;
	/** Last clean-up of the backup folder (ms) */
	lastBackupPrune?: number;
	/**
	 * Copy of the file list in Google Drive, kept up to date with Drive's change
	 * feed – so a run in a large vault asks only "what changed?" instead of
	 * listing every file.
	 */
	remote?: RemoteCache;
	/** Remote IDs trashed by this device recently (guards against lagging Drive listings/changes). */
	recentlyDeleted?: Record<string, number>;
	/**
	 * The sync state was thrown away (other or vanished Drive folder) although this
	 * device had synchronised before: the next run is a careful re-match against
	 * Google Drive (see REBASE in run()).
	 */
	rebase?: boolean;
	/**
	 * Files that exist only on this device and were found during such a re-match.
	 * They may have been deleted on other devices long ago, so they are not
	 * uploaded until the user confirms (command "Nur hier vorhandene Dateien hochladen").
	 * Value: when they were found (ms).
	 */
	unconfirmed?: Record<string, number>;
}

export interface RemoteCache {
	folderId: string;
	/** Position in Drive's change feed; "" = the copy must be refreshed by a full listing */
	token: string;
	/** Last full listing (ms) */
	fullAt: number;
	files: Record<string, RemoteEntry>;
	/** Subfolder hierarchy in Drive (used to resolve paths from listChanges without full scans). */
	folders?: Record<string, DriveFolderMeta>;
}

/** A full listing now and then, in case the change feed missed something. */
export const FULL_LIST_EVERY = 60 * 60_000;
/** How long recently trashed remote IDs are double-checked against Drive list/change lag. */
export const RECENT_DELETE_TTL = 15 * 60_000;
/** Transfers running at the same time. */
export const DEFAULT_PARALLEL = 4;
/** Small files read for hashing are kept for the upload in the same run (no second read). */
const READ_CACHE_FILE = 1024 * 1024;
const READ_CACHE_TOTAL = 32 * 1024 * 1024;
/** The sync state is written at most this often during a run (and always at its end). */
const PERSIST_EVERY = 10_000;
/**
 * Re-match instead of merge: this many differing files without a sync state in one
 * run mean the state was lost (a real "created on two devices at once" is rare).
 */
export const REBASE_CONFLICTS = 10;
/** … or this many files only here, without a sync state, while Google Drive is not empty. */
export const REBASE_LOCAL_ONLY = 20;

/** Lets Obsidian draw and react to input during long loops (no frozen app on phones). */
const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

export interface SyncSettingsView {
	folderName: string;
	deviceName: string;
	excludes: string[];
	config: ConfigSyncOptions;
	backup: BackupOptions;
	/** Files whose previous version is not worth a backup (e.g. the sync logs) */
	skipBackup?: (path: string) => boolean;
	/** Transfers at the same time (default 4) */
	parallel?: number;
	/** Larger files are not synchronised on this device (memory guard, see MAX_TEXT_BYTES too) */
	maxFileBytes?: number;
	/** Sync logs (one note per device) – they do not count as evidence of a lost sync state */
	isLogFile?: (path: string) => boolean;
	/** This device's own sync log: always uploaded, also during a re-match */
	ownLog?: string;
	/**
	 * Called once the plan is final and before anything is transferred, if there is
	 * real work (log files aside). The plugin notes the start in the sync log, so a
	 * run that never ends (app closed, crash) still leaves a trace. Errors are ignored.
	 */
	onStart?: (planned: PlannedRun) => Promise<void>;
}

/** What a run is about to do (for the start entry in the sync log). */
export interface PlannedRun {
	up: number;
	down: number;
	conflicts: number;
	delLocal: number;
	delRemote: number;
	rebase: boolean;
	waiting: number;
}

/**
 * Memory guard: notes larger than this are never decoded and merged as text
 * (that needs several times their size in memory and can crash the app on a
 * phone). They are handled like images: both versions are kept.
 */
/** Local backups: inside the settings folder, outside this plugin's folder (kept on uninstall). */
export function backupDir(configDir: string): string {
	return `${configDir}/${BACKUP_FOLDER}`;
}

export const MAX_TEXT_BYTES = 15 * 1024 * 1024;

/** The file in Google Drive changed after the list was read – it must not be overwritten blindly. */
export class ConcurrentChange extends Error {
	constructor(public path: string, public current: RemoteEntry | null) {
		super("Die Datei wurde gerade auf einem anderen Gerät geändert.");
	}
}

export type SyncEventKind =
	| "up"
	| "down"
	| "delLocal"
	| "delRemote"
	| "merged"
	| "marked"
	| "copy"
	| "rebased"
	| "unconfirmed"
	| "error";

export interface SyncEvent {
	kind: SyncEventKind;
	path: string;
	detail?: string;
}

export interface SyncResult {
	uploaded: number;
	downloaded: number;
	deleted: number;
	merged: number;
	/** Notes in which critical changes were marked. */
	marked: string[];
	/** Conflict copies created (binary files). */
	conflicts: string[];
	errors: string[];
	/** Settings from another device were applied -> Obsidian should be reloaded. */
	configChanged: boolean;
	/** What happened, file by file (for the sync log). */
	events: SyncEvent[];
	/** Files held back in this run because they failed recently (see isolation.ts). */
	held: number;
	/** Previous versions saved to the local backup folder before they were replaced or deleted */
	backedUp: number;
	/** This run was a re-match against Google Drive (sync state was missing). */
	rebase?: boolean;
	/** Files only on this device that are held back until the user confirms the upload. */
	unconfirmed?: string[];
}

/** Thrown before anything is changed when a sync would delete unusually many files. */
export class MassDeleteError extends Error {
	/**
	 * @param config true: the stop concerns settings files (.obsidian) – plugins, themes …
	 */
	/** Paths that would have been deleted (for "keep and restore") */
	paths: string[] = [];

	constructor(public local: number, public remote: number, public total: number, public config = false) {
		super(
			config
				? `Sicherheitsstopp: Diese Synchronisierung würde ${local + remote} Einstellungsdateien (Plugins, Themes, ` +
						`Einstellungen) löschen (${local} auf diesem Gerät, ${remote} in Google Drive). Es wurde nichts geändert.`
				: `Sicherheitsstopp: Diese Synchronisierung würde ${local + remote} von ${total} Dateien löschen ` +
						`(${local} auf diesem Gerät, ${remote} in Google Drive). Es wurde nichts geändert.`
		);
	}
}

/**
 * Settings files are deleted for good (no trash), and a device with an old
 * plugin version (before 1.3.0) can wrongly delete them in Google Drive.
 * From this many settings files in one run on, the user is asked first.
 * (Uninstalling one plugin deletes about 2–4 files.)
 */
export const CONFIG_DELETE_MIN = 10;

/** A sync that deletes at least this many files … */
export const MASS_DELETE_MIN = 20;
/** … and at least this share of all files needs a confirmation. */
export const MASS_DELETE_SHARE = 0.5;

interface ScanContext {
	excluded: (p: string) => boolean;
	tracker: FailureTracker;
	localStat: Map<string, { mtime: number; size: number }>;
	remoteMd5: Map<string, string[]>;
	fileFailed: (path: string, e: unknown, kind: "read" | "tooLarge", fp: string, folder?: boolean) => void;
	/** Memory guard: true (and the file is held back) if it is too large for this device */
	tooLarge: (path: string, bytes: number | undefined, fp: string) => boolean;
	out: Map<string, LocalEntry>;
	progress?: (msg: string) => void;
}

/**
 * Decodes both versions of a note strictly as UTF-8.
 * @returns null if one of them is not valid text (it would be damaged by a merge)
 */
export function decodeStrict(a: ArrayBuffer, b: ArrayBuffer): [string, string] | null {
	try {
		const dec = new TextDecoder("utf-8", { fatal: true });
		return [dec.decode(a), dec.decode(b)];
	} catch {
		return null;
	}
}

export function md5(data: ArrayBuffer): string {
	return SparkMD5.ArrayBuffer.hash(data);
}

function globToRegExp(glob: string): RegExp {
	const re = glob
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*\*/g, "\u0000")
		.replace(/\*/g, "[^/]*")
		.replace(/\?/g, "[^/]")
		.replace(/\u0000/g, ".*");
	return new RegExp(`^${re}$`);
}

export function makeExcluder(patterns: string[]): (path: string) => boolean {
	const rules = patterns
		.map((p) => p.trim())
		.filter((p) => p && !p.startsWith("#"))
		.map((p) => {
			const clean = p.replace(/^\/+|\/+$/g, "");
			const re = globToRegExp(clean);
			return (path: string) => re.test(path) || path.startsWith(clean + "/");
		});
	return (path) => rules.some((r) => r(path));
}

function snapshot(r: SyncResult) {
	return {
		up: r.uploaded,
		down: r.downloaded,
		del: r.deleted,
		merged: r.merged,
		marked: r.marked.length,
		copies: r.conflicts.length,
	};
}

/** Creates a folder; parallel transfers may try the same folder at the same moment. */
export async function mkdirSafe(adapter: { exists(p: string): Promise<boolean>; mkdir(p: string): Promise<void> }, dir: string) {
	if (await adapter.exists(dir)) return;
	try {
		await adapter.mkdir(dir);
	} catch (e) {
		if (!(await adapter.exists(dir))) throw e;
	}
}

function emptyResult(): SyncResult {
	return { uploaded: 0, downloaded: 0, deleted: 0, merged: 0, marked: [], conflicts: [], errors: [], configChanged: false, events: [], held: 0, backedUp: 0 };
}

function mergeInto(r: SyncResult, o: SyncResult) {
	r.uploaded += o.uploaded;
	r.downloaded += o.downloaded;
	r.deleted += o.deleted;
	r.merged += o.merged;
	r.marked.push(...o.marked);
	r.conflicts.push(...o.conflicts);
	r.errors.push(...o.errors);
	r.events.push(...o.events);
	r.configChanged ||= o.configChanged;
}

/** Runs fn for all items, at most `limit` at a time; stops starting new ones when stop() is true. */
export async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, stop: () => boolean) {
	let next = 0;
	const worker = async () => {
		while (next < items.length && !stop()) await fn(items[next++]);
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Derives per-file events from the counters an action changed. */
function recordEvents(r: SyncResult, b: ReturnType<typeof snapshot>, path: string, localDelete: boolean) {
	if (r.deleted > b.del) r.events.push({ kind: localDelete ? "delLocal" : "delRemote", path });
	if (r.marked.length > b.marked) r.events.push({ kind: "marked", path });
	else if (r.merged > b.merged) r.events.push({ kind: "merged", path });
	for (const copy of r.conflicts.slice(b.copies)) r.events.push({ kind: "copy", path: copy, detail: path });
	if (r.conflicts.length === b.copies && r.marked.length === b.marked && r.merged === b.merged) {
		if (r.uploaded > b.up) r.events.push({ kind: "up", path });
		// A re-match download is reported as "rebased" by the action itself.
		if (r.downloaded > b.down && !r.events.some((e) => e.kind === "rebased" && e.path === path)) {
			r.events.push({ kind: "down", path });
		}
	}
}

export class SyncEngine {
	readonly backups: BackupStore;
	/** Data read during the scan, reused within the same run (see READ_CACHE_*). */
	private readCache = new Map<string, { mtime: number; size: number; data: ArrayBuffer }>();
	private readCacheBytes = 0;
	/** The change feed does not work for this account/app: always list everything. */
	private changesUnavailable = false;
	private lastPersist = 0;
	private persisting: Promise<void> | null = null;

	constructor(
		private app: App,
		private drive: DriveClient,
		private state: SyncState,
		private settings: () => SyncSettingsView,
		private baseDir: string,
		private persist: () => Promise<void>,
		private ownPluginId = "gdrive-vault-sync"
	) {
		this.backups = new BackupStore(
			this.app.vault.adapter as never,
			backupDir(this.app.vault.configDir),
			() => this.settings().backup,
			normalizePath(baseDir).replace(/\/base$/, "") + "/backups"
		);
	}

	private get configPrefix() {
		return this.vault.configDir + "/";
	}

	/** File inside the settings folder (.obsidian)? Those are handled via the adapter. */
	private isConfig(path: string) {
		return path.startsWith(this.configPrefix);
	}

	private get vault() {
		return this.app.vault;
	}

	/**
	 * @param allowMassDelete  the user confirmed that many deletions are intended
	 */
	/**
	 * @param allowMassDelete  the user confirmed that many deletions are intended
	 * @param retryFailed      try files that failed recently right away (manual sync)
	 */
	async run(
		onProgress?: (msg: string) => void,
		allowMassDelete = false,
		retryFailed = false,
		uploadUnconfirmed = false
	): Promise<SyncResult> {
		const s = this.settings();
		const result: SyncResult = { uploaded: 0, downloaded: 0, deleted: 0, merged: 0, marked: [], conflicts: [], errors: [], configChanged: false, events: [], held: 0, backedUp: 0 };
		this.backups.beginRun();
		this.state.failures ??= {};
		this.state.recentlyDeleted ??= {};
		const nowMs = Date.now();
		for (const [id, at] of Object.entries(this.state.recentlyDeleted)) {
			if (typeof at !== "number" || nowMs - at > RECENT_DELETE_TTL) delete this.state.recentlyDeleted[id];
		}
		const tracker = new FailureTracker(this.state.failures, retryFailed);
		/** Reports a failure of one file; a problem that just repeats itself is not reported again. */
		const fileFailed = (path: string, e: unknown, kind: Parameters<FailureTracker["fail"]>[2], fp: string, folder = false): void => {
			const msg = (e as Error)?.message ?? String(e);
			const k = e instanceof DriveError ? e.kind : kind;
			if (tracker.fail(path, msg, k, fp, folder)) {
				result.errors.push(`${path}: ${msg}`);
				result.events.push({ kind: "error", path, detail: msg });
			}
		};

		// The remembered folder was deleted or trashed in Google Drive: start
		// over with a new folder and upload, instead of deleting everything here.
		if (this.state.folderId && this.state.folderName === s.folderName) {
			if (!(await this.drive.folderUsable(this.state.folderId))) {
				this.state.folderId = "";
				if (Object.keys(this.state.base).length) this.state.rebase = true;
				this.state.base = {};
				this.state.remote = undefined;
				this.state.recentlyDeleted = {};
			}
		}
		if (!this.state.folderId || this.state.folderName !== s.folderName) {
			this.state.folderId = await this.drive.ensureFolder(s.folderName);
			if (this.state.folderName !== s.folderName) {
				// Different remote folder -> previous base state is meaningless. The local
				// files are not news, though: match them carefully (see REBASE below).
				if (Object.keys(this.state.base).length) this.state.rebase = true;
				this.state.base = {};
				this.state.recentlyDeleted = {};
			}
			this.state.folderName = s.folderName;
		}

		onProgress?.("Lese Google Drive …");
		const rawRemoteList = await this.remoteFiles(this.state.folderId, retryFailed);
		const remoteList: RemoteEntry[] = [];
		for (const r of rawRemoteList) {
			if (this.state.recentlyDeleted[r.id]) {
				// Drive's file list or change feed can lag after trashing a file and still
				// include it, while files.get?alt=media still downloads trashed files.
				const stillAlive = await this.drive.getMeta(r.id);
				if (!stillAlive) {
					this.forgetRemote(r.id);
					this.remoteStale();
					continue;
				}
				delete this.state.recentlyDeleted[r.id];
			}
			remoteList.push(r);
		}
		const userExcluded = makeExcluder(s.excludes);
		const configWanted = makeConfigFilter(this.vault.configDir, this.ownPluginId, s.config);
		// The same rule for local and remote files. Unsafe paths (leaving the
		// vault, hidden folders, aliases of the settings folder) are ignored.
		const excluded = (p: string) =>
			!isSafeSyncPath(p, this.vault.configDir) ||
			userExcluded(p) ||
			(this.isConfig(p) && !configWanted(p));
		const unsafe = remoteList.filter((r) => !isSafeSyncPath(r.path, this.vault.configDir));
		if (unsafe.length) {
			console.warn(
				`[Google Drive Sync] ${unsafe.length} Datei(en) in Google Drive mit unsicherem Pfad ignoriert:`,
				unsafe.slice(0, 20).map((r) => r.path)
			);
		}
		const remoteFiltered = remoteList.filter((r) => !excluded(r.path));
		const remoteById = new Map(remoteFiltered.map((r) => [r.id, r]));

		const remoteMd5 = new Map<string, string[]>();
		for (const r of remoteFiltered) remoteMd5.set(r.path, [...(remoteMd5.get(r.path) ?? []), r.md5]);
		/** Current fingerprint of a path (local state + remote checksums). */
		const localStat = new Map<string, { mtime: number; size: number }>();
		const fpOf = (path: string) => fingerprint(localStat.get(path) ?? null, remoteMd5.get(path) ?? []);

		onProgress?.("Prüfe lokale Dateien …");
		const limit = s.maxFileBytes ?? Infinity;
		const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
		const tooLarge = (path: string, bytes: number | undefined, fp: string) => {
			if (bytes === undefined || bytes <= limit) return false;
			// Checked before the file is read into memory.
			fileFailed(path, new Error(`Zu groß für dieses Gerät (${mb(bytes)}, Grenze ${mb(limit)}) – wird hier nicht synchronisiert.`), "tooLarge", fp);
			tracker.held.add(path);
			return true;
		};
		const scan: ScanContext = { excluded, tracker, localStat, remoteMd5, fileFailed, tooLarge, out: new Map(), progress: onProgress };
		await this.scanLocal(scan);
		if (s.config.enabled) await this.scanConfig(this.vault.configDir, scan);
		const local = scan.out;

		// Held-back paths (failed recently, or unreadable right now) take no part
		// in this run at all: not here, not in Drive, not in the base. So they can
		// neither be overwritten nor be mistaken for deleted.
		for (const path of remoteMd5.keys()) tracker.isHeld(path, fpOf(path));
		// Memory guard for files that only this device would have to download.
		for (const r of remoteFiltered) {
			if (!tracker.held.has(r.path) && !local.has(r.path) && !localStat.has(r.path)) tooLarge(r.path, r.size, fpOf(r.path));
		}
		for (const path of Object.keys(this.state.base)) {
			if (!local.has(path) && !remoteMd5.has(path)) continue;
			tracker.isHeld(path, fpOf(path));
		}
		const held = (p: string) => tracker.held.has(p);
		for (const p of tracker.held) local.delete(p);
		const remotePlan = remoteFiltered.filter((r) => !held(r.path));
		const basePlan = Object.fromEntries(Object.entries(this.state.base).filter(([p]) => !held(p)));
		result.held = tracker.held.size;

		// Files waiting for the user's OK stay here until it comes, unless they turned
		// up in Google Drive (then they are no longer "only here") or were deleted here.
		const unconfirmed = (this.state.unconfirmed ??= {});
		const remotePaths = new Set(remotePlan.map((r) => r.path));
		for (const p of Object.keys(unconfirmed)) {
			if (uploadUnconfirmed || remotePaths.has(p) || p in basePlan) delete unconfirmed[p];
			// Held back, excluded for now, config sync off …: still waiting. Only a file
			// that is really gone from this device leaves the list.
			else if (!local.has(p) && !held(p) && !(await this.statLocal(p).catch(() => true))) delete unconfirmed[p];
		}
		const stillWaiting = Object.keys(unconfirmed).filter((p) => local.has(p));
		for (const p of stillWaiting) local.delete(p);

		const plan = planSync(local, remotePlan, basePlan);

		// Sync logs have exactly one writer each ("only device X writes this file"):
		// they are never merged. Another device's log: Google Drive wins. Own log: this
		// device wins. Merging them only produced conflict boxes inside the logs.
		const logFile = (p: string) => !!s.isLogFile?.(p);
		plan.actions = plan.actions.map((a): Action =>
			a.type === "conflict" && logFile(a.path)
				? this.isOwnLog(a.path, s)
					? { type: "upload", path: a.path, remoteId: a.remoteId }
					: { type: "download", path: a.path, remoteId: a.remoteId }
				: a
		);

		// REBASE: without a sync state every differing file looks like a conflict and
		// every file that exists only here looks new. After a lost state (other or
		// vanished Drive folder, reset plugin data, a device offline for weeks) that
		// would merge old copies into current notes and bring back files deleted
		// elsewhere long ago. So: Google Drive wins for differing files (the local
		// version goes to the backup folder first, see writeLocal), and files only
		// here are held until the user confirms.
		// Settings files keep their JSON merge (turning config sync on must not look like a lost state).
		const rebasable = (a: Action) =>
			a.type === "conflict" && !a.hasBase && !logFile(a.path) && !this.isConfig(a.path);
		const noBaseConflicts = plan.actions.filter(rebasable).length;
		const localOnlyNew = plan.actions.filter(
			(a) => a.type === "upload" && !a.remoteId && !basePlan[a.path] && !logFile(a.path)
		);
		// An empty Drive folder (new or emptied) has nothing to match against: then
		// the local files are the only copy and go up as before.
		if (remotePlan.length === 0 && this.state.rebase) this.state.rebase = false;
		const rebase =
			!!this.state.rebase ||
			noBaseConflicts >= REBASE_CONFLICTS ||
			(Object.keys(basePlan).length === 0 && remotePlan.length > 0 && localOnlyNew.length >= REBASE_LOCAL_ONLY);
		/** Files that Google Drive's version replaces in this run; the re-match is done once all have a state. */
		const rebasedPaths: string[] = [];
		if (rebase) {
			result.rebase = true;
			const now = Date.now();
			plan.actions = plan.actions.flatMap((a): Action[] => {
				if (a.type === "conflict" && rebasable(a)) {
					rebasedPaths.push(a.path);
					return [{ type: "download", path: a.path, remoteId: a.remoteId, rebased: true }];
				}
				if (a.type === "upload" && !a.remoteId && !basePlan[a.path] && !(uploadUnconfirmed || this.isOwnLog(a.path, s))) {
					unconfirmed[a.path] = now;
					return [];
				}
				return [a];
			});
		}
		result.unconfirmed = Object.keys(unconfirmed).filter((p) => local.has(p) || stillWaiting.includes(p)).sort();
		for (const p of result.unconfirmed) {
			if (!stillWaiting.includes(p)) result.events.push({ kind: "unconfirmed", path: p });
		}
		const work = plan.actions.filter((a) => a.type !== "setBase" && a.type !== "dropBase");
		let done = 0;

		// An emptied or replaced Drive folder (or an emptied vault) would look
		// like "everything was deleted on the other side". Stop before that.
		const delLocal = plan.actions.filter((a) => a.type === "deleteLocal").length;
		const delRemote = plan.actions.filter((a) => a.type === "deleteRemote").length;
		const total = Math.max(Object.keys(basePlan).length, local.size, remotePlan.length);
		if (
			!allowMassDelete &&
			delLocal + delRemote >= MASS_DELETE_MIN &&
			delLocal + delRemote >= total * MASS_DELETE_SHARE
		) {
			const err = new MassDeleteError(delLocal, delRemote, total);
			err.paths = plan.actions.filter((a) => a.type === "deleteLocal" || a.type === "deleteRemote").map((a) => a.path);
			throw err;
		}
		const cfgLocal = plan.actions.filter((a) => a.type === "deleteLocal" && this.isConfig(a.path)).length;
		const cfgRemote = plan.actions.filter((a) => a.type === "deleteRemote" && this.isConfig(a.path)).length;
		if (!allowMassDelete && cfgLocal + cfgRemote >= CONFIG_DELETE_MIN) {
			const err = new MassDeleteError(cfgLocal, cfgRemote, total, true);
			err.paths = plan.actions
				.filter((a) => (a.type === "deleteLocal" || a.type === "deleteRemote") && this.isConfig(a.path))
				.map((a) => a.path);
			throw err;
		}

		const real = work.filter((a) => !logFile(a.path));
		if (s.onStart && (real.length || plan.duplicates.length)) {
			const n = (t: Action["type"]) => real.filter((a) => a.type === t).length;
			try {
				await s.onStart({
					up: n("upload"),
					down: n("download"),
					conflicts: n("conflict") + plan.duplicates.length,
					delLocal: n("deleteLocal"),
					delRemote: n("deleteRemote"),
					rebase,
					waiting: result.unconfirmed?.length ?? 0,
				});
			} catch (e) {
				console.warn("[Google Drive Sync] Start-Eintrag im Protokoll fehlgeschlagen", e);
			}
		}

		for (const dup of plan.duplicates) {
			const before = snapshot(result);
			try {
				await this.resolveDuplicate(dup, remotePlan, local, result);
			} catch (e) {
				if (e instanceof DriveError && e.scope === "sync") {
					await this.persist();
					throw e;
				}
				fileFailed(dup.path, e, "other", fpOf(dup.path));
			}
			recordEvents(result, before, dup.path, false);
		}

		// Storage full: uploads are pointless, but downloads and deletions still work.
		let uploadsBlocked: DriveError | null = null;
		let skippedUploads = 0;
		const notTried = new Set<string>();
		/** Files in a row whose transfer ran out of time – two in a row means: the connection is bad. */
		let slowInARow: string[] = [];
		/** An error that concerns the whole run: no new actions start, the run ends with it. */
		let fatal: Error | null = null;
		/** Files whose transfer failed because of the network (several at once with parallel transfers). */
		const netFailed: string[] = [];
		let connectionBad = false;

		const handle = async (action: Action) => {
			if (fatal) return;
			if (uploadsBlocked && (action.type === "upload" || action.type === "conflict")) {
				skippedUploads++;
				notTried.add(action.path);
				return;
			}
			if (action.type !== "setBase" && action.type !== "dropBase") {
				done++;
				onProgress?.(`Synchronisiere ${done}/${work.length} …`);
			}
			// Each action reports into its own result, merged afterwards: with
			// parallel transfers the counters of different files must not mix.
			const own = emptyResult();
			try {
				try {
					await this.execute(action, local, remoteById, own);
					slowInARow = [];
				} finally {
					recordEvents(own, snapshot(emptyResult()), action.path, action.type === "deleteLocal");
					mergeInto(result, own);
				}
			} catch (e) {
				if (e instanceof DriveError && e.kind === "notFound") this.remoteStale();
				if (e instanceof DriveError && e.kind === "quota") {
					uploadsBlocked = e;
					skippedUploads++;
					notTried.add(action.path);
					return;
				}
				// Problems that concern everything (login, no connection, Google down,
				// rate limit): stop instead of failing once per file.
				if (e instanceof DriveError && e.scope === "sync") {
					fatal ??= e;
					return;
				}
				// Everything else concerns only this file: hold it back, go on with the rest.
				fileFailed(action.path, e, "other", fpOf(action.path));
				if (e instanceof DriveError && e.network) {
					slowInARow.push(action.path);
					netFailed.push(action.path);
					if (slowInARow.length >= 2 && !fatal) {
						// Not the files, the connection: stop the run (the files are not held back, see below).
						connectionBad = true;
						fatal = new DriveError(
							"Die Verbindung zu Google ist zu langsam oder unterbrochen. Es wird später erneut versucht.",
							0,
							"timeout",
							"sync"
						);
					}
				} else slowInARow = [];
			}
			await this.persistSoon();
		};

		// Deletions and conflicts one after the other (they touch folders and
		// create copies); plain transfers in parallel.
		const parallel = (a: Action) => a.type === "upload" || a.type === "download" || a.type === "setBase" || a.type === "dropBase";
		for (const action of plan.actions.filter((a) => !parallel(a))) await handle(action);
		await runPool(plan.actions.filter(parallel), Math.max(1, s.parallel ?? DEFAULT_PARALLEL), handle, () => !!fatal);
		this.readCache.clear();
		this.readCacheBytes = 0;
		const stopped = fatal as Error | null; // set inside handle()
		if (connectionBad) for (const p of netFailed) tracker.succeed(p);
		if (stopped) {
			await this.persist();
			throw stopped;
		}

		// Files that failed before and went through without error now are fine again.
		for (const [path, f] of Object.entries(this.state.failures)) {
			if (f.folder || held(path) || tracker.failed.has(path) || notTried.has(path)) continue;
			tracker.succeed(path);
		}
		// Records of folders/files that exist nowhere any more are dropped.
		tracker.prune(
			(p) =>
				local.has(p) || remoteMd5.has(p) || localStat.has(p) || p in this.state.base ||
				(this.state.failures![p]?.folder === true && s.config.enabled)
		);
		const blocked = uploadsBlocked as DriveError | null; // set inside handle()
		if (blocked) {
			const msg = `${blocked.message} – ${skippedUploads} Datei(en) nicht hochgeladen`;
			result.errors.unshift(msg);
			result.events.push({ kind: "error", path: "Google Drive", detail: msg });
		}

		result.backedUp = this.backups.count;
		// Clean up old backups a few times a day (never fails the sync).
		if (Date.now() - (this.state.lastBackupPrune ?? 0) > 6 * 3600_000) {
			try {
				await this.backups.prune();
				this.state.lastBackupPrune = Date.now();
			} catch (e) {
				console.warn("[Google Drive Sync] Alte Sicherungen konnten nicht entfernt werden", e);
			}
		}

		// Forget cache entries for files that are gone or no longer synchronised.
		for (const p of Object.keys(this.state.cache)) {
			if (local.has(p) || localStat.has(p)) continue;
			try {
				if (!(await this.statLocal(p))) delete this.state.cache[p];
			} catch {
				/* keep the entry; checked again next time */
			}
		}
		// The re-match is done once every differing file got its state; anything
		// held back or failed is matched the same careful way next time.
		// Held paths (e.g. too large for this device) are not part of it, or the flag could stick for ever.
		if (this.state.rebase && rebasedPaths.every((p) => p in this.state.base)) this.state.rebase = false;
		await this.persist();
		return result;
	}

	private isOwnLog(path: string, s: SyncSettingsView): boolean {
		return !!s.ownLog && s.ownLog === path;
	}

	/**
	 * The file list of the sync folder. Usually only Drive's change feed is
	 * read ("what changed since last time?"); a full listing happens on the first
	 * run, after an error, once an hour and on manual syncs.
	 */
	private async remoteFiles(folderId: string, full: boolean): Promise<RemoteEntry[]> {
		const c = this.state.remote;
		const due = !c || c.folderId !== folderId || !c.token || !c.folders || Date.now() - c.fullAt > FULL_LIST_EVERY;
		if (!full && !due && !this.changesUnavailable) {
			try {
				const ch = await this.drive.listChanges(c!.token, folderId, c!.folders);
				if (!ch.reset) {
					for (const id of ch.removed) delete c!.files[id];
					for (const e of ch.changed) c!.files[e.id] = e;
					c!.token = ch.token;
					return Object.values(c!.files);
				}
			} catch (e) {
				// No connection etc.: the whole run stops anyway. Anything else: list everything.
				if (e instanceof DriveError && e.network) throw e;
				console.warn("[Google Drive Sync] Änderungsliste nicht verfügbar, lese alle Dateien", e);
			}
		}
		// Ask for the position in the change feed *before* listing, so nothing
		// that happens during the listing is missed.
		let token = "";
		if (!this.changesUnavailable) {
			try {
				token = await this.drive.startPageToken();
			} catch (e) {
				if (e instanceof DriveError && e.network) throw e;
				this.changesUnavailable = true;
			}
		}
		const list = await this.drive.listFiles(folderId);
		const folders =
			(this.drive as { getListedFolders?: (id: string) => Record<string, DriveFolderMeta> }).getListedFolders?.(folderId) ??
			{};
		this.state.remote = {
			folderId,
			token,
			fullAt: Date.now(),
			files: Object.fromEntries(list.map((e) => [e.id, e])),
			folders,
		};
		return list;
	}

	/** Something in the copy of the Drive list was wrong: list everything next time. */
	private remoteStale() {
		if (this.state.remote) this.state.remote.token = "";
	}

	/** Writes the sync state at most every PERSIST_EVERY ms (one write at a time). */
	private async persistSoon() {
		if (this.persisting || Date.now() - this.lastPersist < PERSIST_EVERY) return;
		this.lastPersist = Date.now();
		this.persisting = this.persist().finally(() => (this.persisting = null));
		await this.persisting;
	}

	/**
	 * Hashes all vault files. A file that cannot be read is held back (see
	 * isolation.ts) instead of stopping the run or counting as deleted.
	 */
	private async scanLocal(c: ScanContext): Promise<void> {
		const files = this.vault.getFiles();
		let n = 0;
		for (const file of files) {
			if (++n % 200 === 0) {
				c.progress?.(`Prüfe lokale Dateien … ${n}/${files.length}`);
				await yieldToUi();
			}
			if (c.excluded(file.path)) continue;
			const { mtime, size } = file.stat;
			c.localStat.set(file.path, { mtime, size });
			const fp = fingerprint({ mtime, size }, c.remoteMd5.get(file.path) ?? []);
			if (c.tracker.isHeld(file.path, fp)) continue;
			if (c.tooLarge(file.path, size, fp)) continue;
			let cached = this.state.cache[file.path];
			if (!cached || cached.mtime !== mtime || cached.size !== size) {
				try {
					const data = await this.vault.readBinary(file);
					cached = { mtime, size, hash: md5(data) };
					this.keepRead(file.path, mtime, size, data);
				} catch (e) {
					c.fileFailed(file.path, new Error(`Datei kann nicht gelesen werden: ${(e as Error)?.message ?? e}`), "read", fp);
					c.tracker.held.add(file.path);
					continue;
				}
				this.state.cache[file.path] = cached;
			}
			c.out.set(file.path, { path: file.path, hash: cached.hash, mtime });
		}
	}

	/**
	 * Recursively scans the settings folder (not part of Obsidian's file index).
	 * A folder or file that cannot be read is held back as a whole – skipping
	 * it silently would look as if its files had been deleted on this device.
	 */
	private async scanConfig(dir: string, c: ScanContext): Promise<void> {
		if (c.tracker.isFolderHeld(dir)) {
			this.holdFolder(dir, c);
			return;
		}
		let listing: { files: string[]; folders: string[] };
		try {
			if (!(await this.vault.adapter.exists(dir))) return;
			listing = await this.vault.adapter.list(dir);
		} catch (e) {
			c.fileFailed(dir, new Error(`Ordner kann nicht gelesen werden: ${(e as Error)?.message ?? e}`), "read", "folder", true);
			this.holdFolder(dir, c);
			return;
		}
		if (this.state.failures?.[dir]?.folder) c.tracker.succeed(dir);
		for (const path of listing.files) {
			if (c.excluded(path)) continue;
			let st: { type: string; mtime: number; size: number } | null;
			try {
				st = await this.vault.adapter.stat(path);
			} catch (e) {
				c.fileFailed(path, new Error(`Datei kann nicht gelesen werden: ${(e as Error)?.message ?? e}`), "read", fingerprint(null, c.remoteMd5.get(path) ?? []));
				c.tracker.held.add(path);
				continue;
			}
			if (!st || st.type !== "file") continue;
			c.localStat.set(path, { mtime: st.mtime, size: st.size });
			const fp = fingerprint(st, c.remoteMd5.get(path) ?? []);
			if (c.tracker.isHeld(path, fp)) continue;
			if (c.tooLarge(path, st.size, fp)) continue;
			let cached = this.state.cache[path];
			if (!cached || cached.mtime !== st.mtime || cached.size !== st.size) {
				try {
					const data = await this.vault.adapter.readBinary(path);
					cached = { mtime: st.mtime, size: st.size, hash: md5(data) };
				} catch (e) {
					c.fileFailed(path, new Error(`Datei kann nicht gelesen werden: ${(e as Error)?.message ?? e}`), "read", fp);
					c.tracker.held.add(path);
					continue;
				}
				this.state.cache[path] = cached;
			}
			c.out.set(path, { path, hash: cached.hash, mtime: st.mtime });
		}
		for (const folder of listing.folders) {
			// Skip folders that can never contain synchronised files.
			if (folder === normalizePath(this.baseDir).replace(/\/base$/, "")) continue;
			if (folder === this.backups.dir) continue;
			await this.scanConfig(folder, c);
		}
	}

	/** Everything known below a held-back folder takes no part in this run. */
	private holdFolder(dir: string, c: ScanContext) {
		const prefix = dir + "/";
		for (const p of [...c.remoteMd5.keys(), ...Object.keys(this.state.base), ...Object.keys(this.state.cache)]) {
			if (p.startsWith(prefix)) c.tracker.held.add(p);
		}
	}

	private async statLocal(path: string): Promise<{ mtime: number; size: number } | null> {
		if (this.isConfig(path)) {
			const st = await this.vault.adapter.stat(path);
			return st && st.type === "file" ? { mtime: st.mtime, size: st.size } : null;
		}
		const f = this.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? { mtime: f.stat.mtime, size: f.stat.size } : null;
	}

	private keepRead(path: string, mtime: number, size: number, data: ArrayBuffer) {
		if (size > READ_CACHE_FILE || this.readCacheBytes + size > READ_CACHE_TOTAL) return;
		this.readCache.set(path, { mtime, size, data });
		this.readCacheBytes += size;
	}

	private async readLocal(path: string): Promise<ArrayBuffer | null> {
		const kept = this.readCache.get(path);
		if (kept) {
			const st = await this.statLocal(path);
			if (st && st.mtime === kept.mtime && st.size === kept.size) return kept.data.slice(0);
			this.readCache.delete(path);
		}
		if (this.isConfig(path)) {
			return (await this.vault.adapter.exists(path)) ? this.vault.adapter.readBinary(path) : null;
		}
		const f = this.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? this.vault.readBinary(f) : null;
	}

	/** True if the local file still matches what we saw during the scan. */
	private async unchangedSinceScan(path: string, local: Map<string, LocalEntry>): Promise<boolean> {
		const st = await this.statLocal(path);
		const seen = local.get(path);
		if (!st) return !seen;
		if (!seen) return false;
		return st.mtime === seen.mtime;
	}

	/** Base copies are kept for notes (line merge) and settings files (JSON merge). */
	private keepsBaseText(path: string, bytes = 0) {
		if (bytes > MAX_TEXT_BYTES) return false; // never merged as text, no copy needed
		return isMergeable(path) || (this.isConfig(path) && path.endsWith(".json"));
	}

	private async execute(
		a: Action,
		local: Map<string, LocalEntry>,
		remoteById: Map<string, RemoteEntry>,
		r: SyncResult
	): Promise<void> {
		switch (a.type) {
			case "setBase": {
				this.state.base[a.path] = { hash: a.hash, remoteId: a.remoteId };
				if (this.keepsBaseText(a.path, local.get(a.path) ? this.state.cache[a.path]?.size ?? 0 : 0)) {
					const data = await this.readLocal(a.path);
					if (data) await this.writeBaseText(a.path, new TextDecoder().decode(data));
				}
				return;
			}
			case "dropBase": {
				const baseEntry = this.state.base[a.path];
				if (baseEntry?.remoteId) {
					const remoteNow = await this.drive.getMeta(baseEntry.remoteId);
					if (remoteNow) {
						// Drive's file list or change feed lagged: the file still exists remotely,
						// so keep base intact instead of letting the next sync treat it as new and re-download it.
						this.remoteStale();
						return;
					}
					this.forgetRemote(baseEntry.remoteId);
				}
				await this.forget(a.path);
				return;
			}
			case "upload": {
				// Optimistic concurrency: overwrite only the version the plan was made for.
				const expected = a.remoteId ? remoteById.get(a.remoteId)?.md5 : undefined;
				try {
					await this.uploadPath(a.path, a.remoteId, expected);
					r.uploaded++;
				} catch (e) {
					if (!(e instanceof ConcurrentChange) || !a.remoteId) throw e;
					await this.resolveConcurrent(a.path, a.remoteId, e.current, r);
				}
				return;
			}
			case "download": {
				if (!(await this.unchangedSinceScan(a.path, local))) return; // edited right now -> next round
				const data = await this.downloadVerified(a.remoteId, remoteById.get(a.remoteId));
				await this.writeLocal(a.path, data);
				await this.setBaseFromData(a.path, data, a.remoteId);
				r.downloaded++;
				if (a.rebased) r.events.push({ kind: "rebased", path: a.path });
				if (this.isConfig(a.path)) r.configChanged = true;
				return;
			}
			case "deleteLocal": {
				if (!(await this.unchangedSinceScan(a.path, local))) return;
				// The Drive file list can lag behind right after an upload, so a file missing
				// from the list is not proof of a deletion elsewhere: check the file itself first.
				const baseEntry = this.state.base[a.path];
				if (baseEntry?.remoteId && (await this.drive.getMeta(baseEntry.remoteId))) {
					this.remoteStale();
					return;
				}
				// Keep a copy first: settings files are deleted for good, and Obsidian's
				// own setting may also delete notes permanently instead of using a trash.
				await this.backupCurrent(a.path);
				if (this.isConfig(a.path)) {
					if (await this.vault.adapter.exists(a.path)) await this.vault.adapter.remove(a.path);
					await this.removeEmptyConfigParents(a.path);
					r.configChanged = true;
				} else {
					const f = this.vault.getAbstractFileByPath(a.path);
					if (f) await this.trash(f);
					await this.removeEmptyParents(a.path);
				}
				this.forgetRemote(baseEntry?.remoteId);
				await this.forget(a.path);
				r.deleted++;
				return;
			}
			case "deleteRemote": {
				// Deleted here – but if another device has just changed the file, keep it
				// (the next run downloads the new version).
				const now = await this.drive.getMeta(a.remoteId);
				const planned = remoteById.get(a.remoteId)?.md5;
				if (now && planned && now.md5 !== planned) return;
				if (now) {
					await this.drive.trash(a.remoteId);
					this.markDeletedRemote(a.remoteId);
				} else {
					this.forgetRemote(a.remoteId);
				}
				await this.forget(a.path);
				r.deleted++;
				return;
			}
			case "conflict":
				if (!(await this.unchangedSinceScan(a.path, local))) return;
				try {
					if (this.isConfig(a.path)) {
						await this.resolveConfigConflict(a.path, a.remoteId, a.hasBase, remoteById.get(a.remoteId), r);
					} else {
						await this.resolveConflict(a.path, a.remoteId, a.hasBase, remoteById.get(a.remoteId), r);
					}
				} catch (e) {
					if (!(e instanceof ConcurrentChange)) throw e;
					await this.resolveConcurrent(a.path, a.remoteId, e.current, r);
				}
				return;
		}
	}

	/**
	 * Another device uploaded a new version while this device was about to
	 * upload: merge with that new version instead of overwriting it.
	 */
	private async resolveConcurrent(path: string, remoteId: string, current: RemoteEntry | null, r: SyncResult) {
		for (let attempt = 0; attempt < 3; attempt++) {
			if (!current) {
				// Deleted on the other device in the meantime: plan again in the next run.
				return;
			}
			try {
				if (this.isConfig(path)) await this.resolveConfigConflict(path, remoteId, true, current, r);
				else await this.resolveConflict(path, remoteId, true, current, r);
				return;
			} catch (e) {
				if (!(e instanceof ConcurrentChange)) throw e;
				current = e.current;
			}
		}
		throw new DriveError("Die Datei wird gerade auf einem anderen Gerät laufend geändert. Neuer Versuch später.", 409, "conflict", "file");
	}

	/** Throws ConcurrentChange if the file in Drive is no longer the expected version. */
	private async expectRemote(path: string, remoteId: string, expectedMd5: string | undefined) {
		if (!expectedMd5) return;
		const now = await this.drive.getMeta(remoteId);
		if (!now || now.md5 !== expectedMd5) throw new ConcurrentChange(path, now);
	}

	private async resolveConflict(
		path: string,
		remoteId: string,
		hasBase: boolean,
		remote: RemoteEntry | undefined,
		r: SyncResult
	): Promise<void> {
		const file = this.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		const localData = await this.vault.readBinary(file);
		const remoteData = await this.downloadVerified(remoteId, remote);

		// 1) Text notes & Canvas: three-way merge. Uncritical changes are combined,
		//    critical ones are marked directly in Markdown notes (or resolved via JSON IDs for .canvas).
		// Fallback: a note that is not valid UTF-8 text, invalid Canvas JSON, or a merge that fails,
		// is handled like an image – both versions are kept, nothing is mangled.
		const small = localData.byteLength <= MAX_TEXT_BYTES && remoteData.byteLength <= MAX_TEXT_BYTES;
		const texts = isMergeable(path) && small ? decodeStrict(localData, remoteData) : null;
		const isCanvas = path.toLowerCase().endsWith(".canvas");
		let mergedText: string | null = null;
		let mergedClean = true;
		if (texts) {
			try {
				const baseText = hasBase ? await this.readBaseText(path) : null;
				if (isCanvas) {
					mergedText = mergeCanvas(texts[0], baseText, texts[1], file.stat.mtime >= (remote?.modifiedTime ?? 0));
				} else {
					const m = mergeText(
						texts[0],
						baseText,
						texts[1],
						{ label: this.settings().deviceName, time: file.stat.mtime },
						{ label: remote?.device ?? "anderes Gerät", time: remote?.modifiedTime ?? 0 }
					);
					mergedText = m.text;
					mergedClean = m.clean;
				}
			} catch (e) {
				console.warn(`[Google Drive Sync] Zusammenführen von ${path} fehlgeschlagen, behalte beide Versionen`, e);
			}
		}
		if (texts && mergedText !== null) {
			const localText = texts[0];
			const merged = new TextEncoder().encode(mergedText).buffer as ArrayBuffer;
			await this.expectRemote(path, remoteId, md5(remoteData));
			// Upload first. If it fails, nothing has changed on this device, and the
			// next sync starts from the same state (otherwise the conflict marking
			// would be merged again and again and the note would keep growing).
			const inSubfolder = remote?.inSubfolder ?? this.state.remote?.files[remoteId]?.inSubfolder ?? false;
			const entry = await this.drive.upload(
				this.state.folderId,
				path,
				merged,
				this.settings().deviceName,
				remoteId,
				Date.now(),
				inSubfolder
			);
			if (mergedText !== localText) await this.writeLocal(path, merged);
			await this.setBaseFromData(path, merged, entry.id);
			if (mergedClean) r.merged++;
			else r.marked.push(path);
			return;
		}
		if (isMergeable(path)) {
			console.warn(
				`[Google Drive Sync] ${path}: ${small ? "kein gültiger UTF-8-Text oder nicht zusammenführbar" : "zu groß zum Zusammenführen"} – Konfliktkopie`
			);
		}

		// 2) Binary files (images, PDFs …) cannot be merged:
		//    the newer version keeps the name, the older one becomes a copy.
		const remoteTime = remote?.modifiedTime ?? 0;
		const localWins = file.stat.mtime >= remoteTime;
		// Order matters: the conflict has to be settled before anything that can
		// fail over the network, otherwise every retry would create another copy.
		// A copy that could not be uploaded is simply a new file for the next sync.
		if (localWins) {
			const copy = this.freePath(conflictPath(path, remote?.device ?? "anderes Gerät"));
			await this.uploadData(path, localData, remoteId, md5(remoteData));
			await this.writeLocal(copy, remoteData);
			r.conflicts.push(copy);
			await this.uploadPath(copy);
		} else {
			const copy = this.freePath(conflictPath(path, this.settings().deviceName));
			await this.writeLocal(copy, localData);
			await this.writeLocal(path, remoteData);
			await this.setBaseFromData(path, remoteData, remoteId);
			r.conflicts.push(copy);
			await this.uploadPath(copy);
		}
	}

	/**
	 * Settings files: JSON files are merged per setting (conflicting settings:
	 * newer wins); other files (CSS, plugin code) are replaced by the newer
	 * version. No conflict copies, no markers – that would break the settings.
	 */
	private async resolveConfigConflict(
		path: string,
		remoteId: string,
		hasBase: boolean,
		remote: RemoteEntry | undefined,
		r: SyncResult
	): Promise<void> {
		const st = await this.statLocal(path);
		const localData = await this.readLocal(path);
		if (!st || !localData) return;
		const remoteData = await this.downloadVerified(remoteId, remote);
		const localNewer = st.mtime >= (remote?.modifiedTime ?? 0);

		let result: ArrayBuffer = localNewer ? localData : remoteData;
		if (path.endsWith(".json") && localData.byteLength <= MAX_TEXT_BYTES && remoteData.byteLength <= MAX_TEXT_BYTES) {
			const dec = new TextDecoder();
			const merged = mergeJson(
				dec.decode(localData),
				hasBase ? await this.readBaseText(path) : null,
				dec.decode(remoteData),
				localNewer
			);
			if (merged !== null) result = new TextEncoder().encode(merged).buffer as ArrayBuffer;
		}
		await this.expectRemote(path, remoteId, md5(remoteData));
		if (md5(result) !== md5(localData)) {
			await this.writeLocal(path, result);
			r.configChanged = true;
		}
		await this.uploadData(path, result, remoteId);
		r.merged++;
	}

	/** Two remote files for the same path (created at the same time on two devices). */
	private async resolveDuplicate(
		dup: RemoteEntry,
		all: RemoteEntry[],
		local: Map<string, LocalEntry>,
		r: SyncResult
	): Promise<void> {
		const primary = all.find((x) => x.path === dup.path && x.id !== dup.id && x.md5 !== undefined);
		const deletedUnchangedCopy = !local.has(dup.path) && dup.md5 === this.state.base[dup.path]?.hash;
		if ((primary && primary.md5 === dup.md5) || this.isConfig(dup.path) || deletedUnchangedCopy) {
			await this.drive.trash(dup.id);
			this.markDeletedRemote(dup.id);
			return;
		}
		const data = await this.downloadVerified(dup.id, dup);
		const copy = this.freePath(conflictPath(dup.path, dup.device ?? "anderes Gerät"));
		await this.writeLocal(copy, data);
		// Remove the duplicate before uploading the copy: if the upload fails,
		// the copy is uploaded by the next sync instead of being created again.
		await this.drive.trash(dup.id);
		this.markDeletedRemote(dup.id);
		r.conflicts.push(copy);
		await this.uploadPath(copy);
	}

	/** Downloads a file and makes sure it arrived completely and unchanged. */
	private async downloadVerified(id: string, remote: RemoteEntry | undefined): Promise<ArrayBuffer> {
		const data = await this.drive.download(id, remote?.size);
		if (remote?.md5 && md5(data) !== remote.md5) {
			throw new Error("Download unvollständig oder Datei gerade geändert – wird beim nächsten Mal erneut versucht.");
		}
		return data;
	}

	private async uploadPath(path: string, remoteId?: string, expectedMd5?: string): Promise<void> {
		const data = await this.readLocal(path);
		if (!data) return;
		await this.uploadData(path, data, remoteId, expectedMd5);
	}

	/**
	 * @param expectedMd5 optimistic concurrency: the version in Drive that may be
	 *                    replaced. If Drive holds something else now, nothing is
	 *                    uploaded and ConcurrentChange is thrown.
	 */
	private async uploadData(path: string, data: ArrayBuffer, remoteId?: string, expectedMd5?: string): Promise<void> {
		if (remoteId) await this.expectRemote(path, remoteId, expectedMd5);
		const st = await this.statLocal(path);
		const inSubfolder = remoteId ? (this.state.remote?.files[remoteId]?.inSubfolder ?? false) : false;
		const entry = await this.drive.upload(
			this.state.folderId,
			path,
			data,
			this.settings().deviceName,
			remoteId,
			st ? st.mtime : Date.now(),
			inSubfolder
		);
		await this.setBaseFromData(path, data, entry.id);
	}

	private forgetRemote(remoteId?: string) {
		if (remoteId && this.state.remote?.files) delete this.state.remote.files[remoteId];
	}

	private markDeletedRemote(remoteId: string) {
		this.state.recentlyDeleted ??= {};
		this.state.recentlyDeleted[remoteId] = Date.now();
		this.forgetRemote(remoteId);
	}

	private async setBaseFromData(path: string, data: ArrayBuffer, remoteId: string) {
		const hash = md5(data);
		this.state.base[path] = { hash, remoteId };
		const st = await this.statLocal(path);
		if (st) {
			this.state.cache[path] = { mtime: st.mtime, size: st.size, hash };
		}
		if (this.keepsBaseText(path, data.byteLength)) {
			await this.writeBaseText(path, new TextDecoder().decode(data));
		}
	}

	private async forget(path: string) {
		delete this.state.base[path];
		delete this.state.cache[path];
		const p = this.baseTextPath(path);
		if (await this.vault.adapter.exists(p)) await this.vault.adapter.remove(p);
	}

	/**
	 * Copies the current local version of `path` to the backup folder, unless
	 * it equals `next`. Throws if the copy fails – the file must then stay as it is.
	 */
	private async backupCurrent(path: string, next?: ArrayBuffer): Promise<void> {
		if (this.settings().skipBackup?.(path)) return;
		let current: ArrayBuffer | null;
		try {
			current = await this.readLocal(path);
			if (!current && !this.isConfig(path) && (await this.vault.adapter.exists(path))) {
				current = await this.vault.adapter.readBinary(path);
			}
		} catch (e) {
			throw new Error(`Bisherige Version kann nicht gesichert werden (nicht lesbar): ${(e as Error)?.message ?? e}`);
		}
		if (!current || (next && current.byteLength === next.byteLength && md5(current) === md5(next))) return;
		try {
			await this.backups.save(path, current);
		} catch (e) {
			throw new Error(`Sicherung der bisherigen Version fehlgeschlagen, Datei bleibt unverändert: ${(e as Error)?.message ?? e}`);
		}
	}

	/** Trash with fallbacks: Obsidian's setting → system trash → vault's .trash folder. */
	private async trash(f: TAbstractFile) {
		try {
			await this.app.fileManager.trashFile(f);
			return;
		} catch (e) {
			console.warn("[Google Drive Sync] Papierkorb nicht verfügbar, versuche Alternativen", e);
		}
		try {
			await this.vault.trash(f, true);
		} catch {
			await this.vault.trash(f, false);
		}
	}

	private async writeLocal(path: string, data: ArrayBuffer): Promise<void> {
		await this.backupCurrent(path, data);
		if (this.isConfig(path)) {
			const adapter = this.vault.adapter;
			const parts = path.split("/").slice(0, -1);
			for (let i = 1; i <= parts.length; i++) await mkdirSafe(adapter, parts.slice(0, i).join("/"));
			await adapter.writeBinary(path, data);
			return;
		}
		const existing = this.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) {
			await this.vault.modifyBinary(existing, data);
			return;
		}
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (dir && !this.vault.getAbstractFileByPath(dir)) {
			await this.vault.createFolder(dir).catch(() => undefined);
		}
		try {
			await this.vault.createBinary(path, data);
		} catch (e) {
			// Fallback: the file exists on disk but Obsidian has not indexed it yet
			// (e.g. just created by another app). Write it directly; it was backed up above.
			if (!(await this.vault.adapter.exists(path))) throw e;
			await this.vault.adapter.writeBinary(path, data);
		}
	}

	/**
	 * "Keep and restore" after a safety stop: forgets the last synced state of
	 * these files. The next sync then sees them as new on one side and copies
	 * them to the other side again, instead of deleting them.
	 */
	async keepInsteadOfDelete(paths: string[]): Promise<void> {
		for (const p of paths) await this.forget(p);
		await this.persist();
	}

	/**
	 * Puts a backed-up version back in place. The version it replaces is backed
	 * up first, so a restore can be undone the same way.
	 */
	async restore(backupPath: string, original: string): Promise<void> {
		if (!isSafeSyncPath(original, this.vault.configDir)) throw new Error("Ungültiger Pfad.");
		const data = await this.backups.read(backupPath);
		this.backups.beginRun();
		await this.writeLocal(original, data);
	}

	private async removeEmptyParents(path: string) {
		let dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		while (dir) {
			const f = this.vault.getAbstractFileByPath(dir);
			if (!(f instanceof TFolder) || f.children.length > 0) return;
			await this.vault.delete(f).catch(() => undefined);
			dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
		}
	}

	/** Removes folders like .obsidian/plugins/xyz that became empty (never .obsidian itself). */
	private async removeEmptyConfigParents(path: string) {
		const adapter = this.vault.adapter;
		let dir = path.slice(0, path.lastIndexOf("/"));
		while (dir.length > this.vault.configDir.length && dir.startsWith(this.configPrefix)) {
			try {
				const l = await adapter.list(dir);
				if (l.files.length || l.folders.length) return;
				await adapter.rmdir(dir, false);
			} catch {
				return;
			}
			dir = dir.slice(0, dir.lastIndexOf("/"));
		}
	}

	private freePath(path: string): string {
		if (!this.vault.getAbstractFileByPath(path)) return path;
		const dot = path.lastIndexOf(".");
		const stem = dot > path.lastIndexOf("/") ? path.slice(0, dot) : path;
		const ext = dot > path.lastIndexOf("/") ? path.slice(dot) : "";
		for (let i = 2; ; i++) {
			const candidate = `${stem} ${i}${ext}`;
			if (!this.vault.getAbstractFileByPath(candidate)) return candidate;
		}
	}

	// --- Base copies (needed for three-way merges), stored per device in the plugin folder ---

	private baseTextPath(path: string) {
		return normalizePath(`${this.baseDir}/${SparkMD5.hash(path)}.txt`);
	}

	private async writeBaseText(path: string, text: string) {
		const adapter = this.vault.adapter;
		await mkdirSafe(adapter, this.baseDir);
		await adapter.write(this.baseTextPath(path), text);
	}

	private async readBaseText(path: string): Promise<string | null> {
		const p = this.baseTextPath(path);
		return (await this.vault.adapter.exists(p)) ? await this.vault.adapter.read(p) : null;
	}
}
