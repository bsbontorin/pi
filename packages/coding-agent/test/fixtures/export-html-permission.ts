import { accessSync, constants, copyFileSync, type Stats, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

type NodeError = {
	code?: unknown;
	errno?: unknown;
	cause?: unknown;
	message?: unknown;
	path?: unknown;
	dest?: unknown;
	stack?: unknown;
};

type PermissionProbe = {
	stat(path: string): Stats;
	access(path: string, mode: number): void;
};

type EvidenceLabel = "source" | "destination" | "source_parent" | "destination_parent";

const defaultProbe: PermissionProbe = { stat: statSync, access: accessSync };
const safeErrnos = new Set(["EACCES", "EPERM", "EIO", "ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG", "EINVAL"]);
const fallbackEvidence =
	"[export-html-runtime] operation=copyFileSync diagnostic=unavailable source destination source_parent destination_parent";

function nodeError(error: unknown): NodeError {
	return error && typeof error === "object" ? (error as NodeError) : {};
}

function errorCode(error: unknown): string {
	const code = nodeError(error).code;
	return typeof code === "string" ? code : "";
}

function safeErrno(error: unknown): string {
	const code = errorCode(error);
	return safeErrnos.has(code) ? code : "other";
}

function safeMetadata(path: string, probe: PermissionProbe): string {
	try {
		const file = probe.stat(path);
		const mode = file.mode & 0o7777;
		const uid = Number.isSafeInteger(file.uid) ? file.uid : 0;
		const gid = Number.isSafeInteger(file.gid) ? file.gid : 0;
		return `mode=${mode} uid=${uid} gid=${gid}`;
	} catch {
		return "mode=0 uid=0 gid=0";
	}
}

function safeAccess(path: string, mode: number, probe: PermissionProbe): string {
	try {
		probe.access(path, mode);
		return "access=ok errno=none";
	} catch (error) {
		return `access=denied errno=${safeErrno(error)}`;
	}
}

function pathEvidence(label: EvidenceLabel, path: string, mode: number, probe: PermissionProbe): string {
	return `${label} ${safeMetadata(path, probe)} ${safeAccess(path, mode, probe)}`;
}

function permissionEvidence(
	sourcePath: string,
	targetPath: string,
	error: unknown,
	probe: PermissionProbe = defaultProbe,
): string {
	try {
		return [
			"[export-html-runtime]",
			"operation=copyFileSync",
			`errno=${safeErrno(error)}`,
			pathEvidence("source", sourcePath, constants.R_OK, probe),
			pathEvidence("destination", targetPath, constants.W_OK, probe),
			pathEvidence("source_parent", dirname(sourcePath), constants.R_OK | constants.X_OK, probe),
			pathEvidence("destination_parent", dirname(targetPath), constants.W_OK | constants.X_OK, probe),
		].join(" ");
	} catch {
		return fallbackEvidence;
	}
}

function safeFrames(): string {
	// Keep one fixed, internal frame so Vitest can locate the annotation without retaining untrusted stack text.
	return `    at copyAssetWithDiagnostic (${fileURLToPath(import.meta.url)}:1:1)`;
}

function enrichPermissionError(error: Error, sourcePath: string, targetPath: string, probe: PermissionProbe): void {
	const evidence = permissionEvidence(sourcePath, targetPath, error, probe);
	const frames = safeFrames();
	// The original fs message and locations contain arbitrary path text, so the message is replaced with fixed text.
	// The Error object, code, errno, cause, and throw identity remain unchanged; only unsafe display fields are sanitized.
	error.message = `copyFileSync failed: permission denied\n${evidence}`;
	const details = nodeError(error);
	if ("path" in details) details.path = "source";
	if ("dest" in details) details.dest = "destination";
	error.stack = [error.message, frames].filter(Boolean).join("\n");
}

export function permissionEvidenceForTest(
	sourcePath: string,
	targetPath: string,
	error: unknown,
	probe: PermissionProbe,
): string {
	return permissionEvidence(sourcePath, targetPath, error, probe);
}

export function enrichPermissionErrorForTest(
	error: Error,
	sourcePath: string,
	targetPath: string,
	probe: PermissionProbe = defaultProbe,
): Error {
	enrichPermissionError(error, sourcePath, targetPath, probe);
	return error;
}

/** Copy a test asset while enriching only EACCES errors with sanitized evidence for CI annotations. */
export function copyAssetWithDiagnostic(sourcePath: string, targetPath: string): void {
	try {
		copyFileSync(sourcePath, targetPath);
	} catch (error) {
		if (errorCode(error) === "EACCES" && error instanceof Error) {
			try {
				enrichPermissionError(error, sourcePath, targetPath, defaultProbe);
			} catch {
				// Diagnostic enrichment must never replace the original failure.
			}
		}
		throw error;
	}
}
