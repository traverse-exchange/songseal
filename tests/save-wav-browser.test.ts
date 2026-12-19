/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { saveWavBlob } from "../src/lib/save-wav";

describe("saveWavBlob browser fallback", () => {
  it("uses a download link when no desktop bridge or picker exists", async () => {
    const blob = new Blob([new Uint8Array([9])], { type: "audio/wav" });
    const click = vi.fn();
    const anchor = document.createElement("a");
    anchor.click = click;
    const createElement = vi.spyOn(document, "createElement").mockReturnValue(anchor);
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const result = await saveWavBlob(blob, "fallback.wav", null);
    expect(result).toBe("saved");
    expect(anchor.download).toBe("fallback.wav");
    expect(click).toHaveBeenCalledOnce();

    createElement.mockRestore();
    createObjectURL.mockRestore();
    revokeObjectURL.mockRestore();
  });
});