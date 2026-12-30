import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPicture } from "../src/transport/pictures.js";

describe("fetchPicture", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("answers with the bytes and their type, over the bridge token", async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(new Response(new Uint8Array([1, 2]), { headers: { "Content-Type": "image/png; charset=x" } })),
    );
    vi.stubGlobal("fetch", fetch);

    expect(await fetchPicture("https://mot/p", "mtb_1")).toEqual({
      status: 200, bytes: new Uint8Array([1, 2]), contentType: "image/png",
    });
    expect(fetch).toHaveBeenCalledWith("https://mot/p", expect.objectContaining({
      headers: { Authorization: "Bearer mtb_1", Accept: "image/*" },
    }));
  });

  it("reports a refusal rather than throwing it", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("no", { status: 404 })));
    expect(await fetchPicture("https://mot/p", "t")).toEqual({ status: 404, bytes: null, contentType: null });
  });

  it("gives up on one that never comes", async () => {
    vi.stubGlobal("fetch", (_url: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    );
    await expect(fetchPicture("https://mot/p", "t", 5)).rejects.toThrow(/timeout/i);
  });
});
