import { describe, expect, it } from "vitest";
import { extractMessage, StegoError } from "../src/lib/stego";

describe("extractMessage preserves CAPACITY errors", () => {
  it("rethrows CAPACITY from the v4 attempt instead of reporting authentication failure", async () => {
    const tooShort = new Int16Array(32);

    await expect(extractMessage(tooShort, "password")).rejects.toMatchObject({
      code: "CAPACITY",
    });
    try {
      await extractMessage(tooShort, "password");
    } catch (error) {
      expect(error).toBeInstanceOf(StegoError);
      expect((error as StegoError).code).toBe("CAPACITY");
      expect((error as StegoError).message).toMatch(/too short/i);
    }
  });
});