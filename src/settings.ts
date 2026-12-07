import { Platform } from "obsidian";
import type { DriveScope } from "./auth";
import type { ConfigSyncOptions } from "./config";
import { isSafeSyncPath } from "./paths";
import { newInstallId } from "./secrets";
import type { SyncState } from "./sync";

export interface Settings {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
	folderName: string;
	deviceName: string;
	autoSyncMinutes: number;
	syncOnStartup: boolean;
	syncAfterEdit: boolean;
	syncOnResume: boolean;
	excludes: string;
	showNotices: boolean;
	config: ConfigSyncOptions;
	logEnabled: boolean;
	logFolder: string;
	/** Write [[Wiki-Links]] in sync logs (off by default so device logs do not clutter Graph View). */
	logWikiLinks: boolean;
	/** Random id of this installation; part of the keychain entry names. */
	installId: string;
	backupEnabled: boolean;
	backupKeepDays: number;
	backupMaxMB: number;
	/** Memory guard: larger files are not synchronised on this device */
	maxFileMB: number;
	/** Google Drive OAuth scope mode: "drive" (full, sees Claude/Drive-created files) or "drive.file" (plugin-only). */
	driveScope: DriveScope;
	/** Actually granted scope of the active refresh token ("drive", "drive.file", or "" if legacy/unknown). */
	grantedScope: string;
	/** E-mail address of the connected Google account, shown in the UI ("" = not known yet). */
	accountEmail: string;
	/** Wrong pairing PINs in a row on this device (see pinThrottle.ts). */
	pairingFailures: number;
	/** No pairing PIN is accepted before this time (ms since epoch, 0 = none). */
	pairingLockedUntil: number;
}

export interface PluginData {
	settings: Settings;
	state: SyncState;
}

export const DEFAULT_LOG_FOLDER = "Sync-Protokoll";

export function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Removes leading and trailing slashes of a vault folder path. */
export function trimSlashes(path: string): string {
	return path.replace(/^\/+|\/+$/g, "");
}

/** Text without control characters, trimmed and limited in length ("" for non-strings). */
export function cleanText(v: unknown, maxLength: number): string {
	// eslint-disable-next-line no-control-regex
	return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, maxLength) : "";
}

/** Folder name in Google Drive: no control characters, sensible length. */
export function cleanFolderName(v: unknown): string {
	return cleanText(v, 200);
}

export function defaultDeviceName(): string {
	if (Platform.isDesktopApp) {
		try {
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			return (require("os") as typeof import("os")).hostname();
		} catch {
			return "Computer";
		}
	}
	if (Platform.isIosApp) return Platform.isTablet ? "iPad" : "iPhone";
	if (Platform.isAndroidApp) return Platform.isTablet ? "Android-Tablet" : "Android-Handy";
	return "Gerät";
}

export function defaultSettings(vaultName: string, deviceName: string, isMobile: boolean): Settings {
	return {
		clientId: "",
		clientSecret: "",
		refreshToken: "",
		folderName: `Obsidian – ${vaultName}`,
		deviceName,
		autoSyncMinutes: 2,
		syncOnStartup: true,
		syncAfterEdit: true,
		syncOnResume: true,
		excludes: ".trash/**\n# Eigene Ausschlüsse, z. B.:\n# Privat/**\n# *.mp4",
		showNotices: false,
		logEnabled: true,
		logFolder: DEFAULT_LOG_FOLDER,
		logWikiLinks: false,
		installId: "",
		backupEnabled: true,
		backupKeepDays: 30,
		backupMaxMB: 300,
		// Phones and tablets have far less memory than computers.
		maxFileMB: isMobile ? 200 : 2000,
		driveScope: "drive",
		grantedScope: "",
		accountEmail: "",
		pairingFailures: 0,
		pairingLockedUntil: 0,
		config: { enabled: false, settings: true, appearance: true, plugins: true },
	};
}

/**
 * Builds valid settings from what was stored in data.json (possibly damaged,
 * hand-edited or from an older version). Every missing, mistyped or
 * out-of-range value falls back to its default.
 */
export function normalizeSettings(stored: unknown, defaults: Settings, configDir: string): Settings {
	const settings: Settings = Object.assign({}, defaults, isRecord(stored) ? stored : undefined);
	const mutable = settings as unknown as Record<string, unknown>;
	for (const key of Object.keys(defaults) as (keyof Settings)[]) {
		if (typeof settings[key] !== typeof defaults[key]) mutable[key] = defaults[key];
	}
	if (settings.driveScope !== "drive" && settings.driveScope !== "drive.file") settings.driveScope = "drive";
	if (settings.grantedScope !== "drive" && settings.grantedScope !== "drive.file") settings.grantedScope = "";
	if (!(settings.backupKeepDays >= 1 && settings.backupKeepDays <= 365)) settings.backupKeepDays = 30;
	if (!(settings.maxFileMB >= 10 && settings.maxFileMB <= 10000)) settings.maxFileMB = defaults.maxFileMB;
	settings.folderName = cleanFolderName(settings.folderName) || defaults.folderName;
	settings.accountEmail = cleanText(settings.accountEmail, 320);
	if (!(Number.isInteger(settings.pairingFailures) && settings.pairingFailures >= 0)) settings.pairingFailures = 0;
	if (!Number.isFinite(settings.pairingLockedUntil)) settings.pairingLockedUntil = 0;
	if (!(settings.backupMaxMB >= 20 && settings.backupMaxMB <= 5000)) settings.backupMaxMB = 300;
	if (!(settings.autoSyncMinutes >= 0 && settings.autoSyncMinutes <= 30)) settings.autoSyncMinutes = 2;
	if (!isSafeSyncPath(trimSlashes(settings.logFolder), configDir)) settings.logFolder = defaults.logFolder;
	if (!/^[a-z0-9]{6,32}$/.test(settings.installId)) settings.installId = newInstallId();

	const config = isRecord(settings.config) ? settings.config : defaults.config;
	settings.config = Object.assign({}, defaults.config, config);
	for (const key of Object.keys(defaults.config) as (keyof ConfigSyncOptions)[]) {
		if (typeof settings.config[key] !== "boolean") settings.config[key] = defaults.config[key];
	}
	return settings;
}

/** Builds a valid sync state from what was stored in data.json. */
export function normalizeState(stored: unknown): SyncState {
	const state: SyncState = Object.assign(
		{ base: {}, cache: {}, folderId: "", folderName: "" },
		isRecord(stored) ? stored : undefined
	);
	if (!isRecord(state.base)) state.base = {};
	if (!isRecord(state.cache)) state.cache = {};
	if (typeof state.folderId !== "string") state.folderId = "";
	if (typeof state.folderName !== "string") state.folderName = "";
	if (!isRecord(state.failures)) state.failures = {};
	if (state.recentlyDeleted !== undefined && !isRecord(state.recentlyDeleted)) delete state.recentlyDeleted;
	return state;
}
