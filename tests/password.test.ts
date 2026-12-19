import { describe, expect, it } from "vitest";
import {
  buildCharset,
  generatePassphrase,
  generatePassword,
  passphraseEntropyBits,
  passwordEntropyBits,
  strengthFromBits,
  WORDLIST,
} from "../src/lib/password";

describe("password generator", () => {
  it("ships the EFF large wordlist", () => {
    expect(WORDLIST).toHaveLength(7776);
    expect(WORDLIST[0]).toBe("abacus");
    expect(WORDLIST.at(-1)).toBe("zoom");
  });

  it("honors length and character-set options", () => {
    const options = {
      length: 24,
      uppercase: true,
      lowercase: true,
      digits: true,
      symbols: false,
      avoidAmbiguous: true,
    };
    const password = generatePassword(options);
    const charset = buildCharset(options);
    expect(password).toHaveLength(24);
    expect([...password].every((ch) => charset.includes(ch))).toBe(true);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[0-9]/);
    expect(password).not.toMatch(/[O0Il1|`]/);
  });

  it("increases entropy with length and charset size", () => {
    const short = passwordEntropyBits({
      length: 8,
      uppercase: false,
      lowercase: true,
      digits: false,
      symbols: false,
      avoidAmbiguous: false,
    });
    const long = passwordEntropyBits({
      length: 20,
      uppercase: true,
      lowercase: true,
      digits: true,
      symbols: true,
      avoidAmbiguous: false,
    });
    expect(short).toBeCloseTo(8 * Math.log2(26), 5);
    expect(long).toBeGreaterThan(short);
    expect(strengthFromBits(long).score).toBeGreaterThan(strengthFromBits(short).score);
  });

  it("builds Diceware-style passphrases from the local word list", () => {
    const options = {
      words: 6,
      separator: "-",
      capitalize: false,
      includeNumber: false,
    };
    const passphrase = generatePassphrase(options);
    const words = passphrase.split("-");
    expect(words).toHaveLength(6);
    expect(words.every((word) => WORDLIST.includes(word))).toBe(true);
    expect(passphraseEntropyBits(options)).toBeCloseTo(6 * Math.log2(7776), 5);
  });
});
