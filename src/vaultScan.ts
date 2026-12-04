import type { TFile, Vault } from "obsidian";
import { hasConflictMarkers } from "./merge";
import { DEFAULT_LOG_FOLDER, trimSlashes } from "./settings";

/**
 * All notes that still contain a sync conflict box or conflict markers.
 * Returns null if `cancelled` reports true during the scan (e.g. the view was closed).
 */
export async function findConflictFiles(vault: Vault, cancelled: () => boolean = () => false): Promise<TFile[] | null> {
	const found: TFile[] = [];
	for (const f of vault.getMarkdownFiles()) {
		if (cancelled()) return null;
		if (hasConflictMarkers(await vault.cachedRead(f))) found.push(f);
	}
	return cancelled() ? null : found;
}

/** The log folder as used for device discovery (falls back to the default name). */
export function deviceLogFolder(logFolder: string): string {
	return trimSlashes(logFolder || DEFAULT_LOG_FOLDER) || DEFAULT_LOG_FOLDER;
}

/** The sync logs directly inside the log folder: one note per device. */
export function deviceLogFiles(vault: Vault, logFolder: string): TFile[] {
	const folder = deviceLogFolder(logFolder);
	return vault
		.getFiles()
		.filter((f) => f.path.startsWith(folder + "/") && !f.path.slice(folder.length + 1).includes("/") && f.extension === "md");
}
