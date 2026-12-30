import type { SceneBackgroundResponse } from "../commands/scenes.js";

/** A picture that takes longer than this is not coming, and other sends are waiting behind it. */
export const PICTURE_TIMEOUT_MS = 60_000;

/**
 * One picture as bytes: a map's background, or a tile of its hidden areas.
 *
 * It reports what happened rather than throwing, except where the network itself
 * refused or gave no answer in time, which `commands/scenes.ts` catches and turns
 * into a sentence on the keeper's screen.
 */
export async function fetchPicture(
  url: string,
  token: string,
  timeoutMs: number = PICTURE_TIMEOUT_MS,
): Promise<SceneBackgroundResponse> {
  const response = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "image/*" },
    // Covers the body as well as the answer.
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (response.status !== 200) return { status: response.status, bytes: null, contentType: null };

  return {
    status: response.status,
    bytes: new Uint8Array(await response.arrayBuffer()),
    // Split on `;` because a served picture may carry a charset it does not
    // need, and the extension comes from the type alone.
    contentType: (response.headers.get("Content-Type") ?? "").split(";")[0]?.trim() || null,
  };
}
