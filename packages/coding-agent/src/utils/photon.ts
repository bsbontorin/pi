import type * as Photon from "@silvia-odwyer/photon-node";

export type { PhotonImage as PhotonImageType } from "@silvia-odwyer/photon-node";

let loadPromise: Promise<typeof Photon | null> | null = null;

/** Load the Node image-processing module once, returning null if it is unavailable. */
export function loadPhoton(): Promise<typeof Photon | null> {
	loadPromise ??= import("@silvia-odwyer/photon-node").catch(() => null);
	return loadPromise;
}
