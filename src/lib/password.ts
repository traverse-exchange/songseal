import wordlistRaw from "../data/eff_large_wordlist.txt?raw";

export const WORDLIST = wordlistRaw
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

export const AMBIGUOUS = new Set(["O", "0", "I", "l", "1", "|", "`"]);

export interface PasswordOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  digits: boolean;
  symbols: boolean;
  avoidAmbiguous: boolean;
}

export interface PassphraseOptions {
  words: number;
  separator: string;
  capitalize: boolean;
  includeNumber: boolean;
}

export interface Strength {
  bits: number;
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
}

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?/";

export function randomIndex(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error("Random range must be a positive integer.");
  }
  if (maxExclusive === 1) return 0;
  const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) {
      return buf[0]! % maxExclusive;
    }
  }
}

function filterCharset(source: string, avoidAmbiguous: boolean): string {
  if (!avoidAmbiguous) return source;
  return [...source].filter((ch) => !AMBIGUOUS.has(ch)).join("");
}

export function buildCharset(options: PasswordOptions): string {
  let charset = "";
  if (options.uppercase) charset += filterCharset(UPPER, options.avoidAmbiguous);
  if (options.lowercase) charset += filterCharset(LOWER, options.avoidAmbiguous);
  if (options.digits) charset += filterCharset(DIGITS, options.avoidAmbiguous);
  if (options.symbols) charset += filterCharset(SYMBOLS, options.avoidAmbiguous);
  return charset;
}

export function selectedSets(options: PasswordOptions): string[] {
  const sets: string[] = [];
  if (options.uppercase) sets.push(filterCharset(UPPER, options.avoidAmbiguous));
  if (options.lowercase) sets.push(filterCharset(LOWER, options.avoidAmbiguous));
  if (options.digits) sets.push(filterCharset(DIGITS, options.avoidAmbiguous));
  if (options.symbols) sets.push(filterCharset(SYMBOLS, options.avoidAmbiguous));
  return sets.filter(Boolean);
}

export function generatePassword(options: PasswordOptions): string {
  const length = Math.max(4, Math.min(128, Math.floor(options.length)));
  const sets = selectedSets(options);
  const charset = buildCharset(options);
  if (!charset) {
    throw new Error("Choose at least one character set.");
  }
  if (length < sets.length) {
    throw new Error("Password length is too short for the selected character sets.");
  }

  const chars: string[] = [];
  for (const set of sets) {
    chars.push(set[randomIndex(set.length)]!);
  }
  while (chars.length < length) {
    chars.push(charset[randomIndex(charset.length)]!);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join("");
}

export function generatePassphrase(
  options: PassphraseOptions,
  wordlist: string[] = WORDLIST,
): string {
  if (wordlist.length < 2) {
    throw new Error("The passphrase word list is unavailable.");
  }
  const count = Math.max(3, Math.min(12, Math.floor(options.words)));
  const words: string[] = [];
  for (let i = 0; i < count; i++) {
    let word = wordlist[randomIndex(wordlist.length)]!;
    if (options.capitalize) {
      word = word.charAt(0).toUpperCase() + word.slice(1);
    }
    words.push(word);
  }
  if (options.includeNumber) {
    const slot = randomIndex(words.length);
    words[slot] = `${words[slot]}${randomIndex(10)}`;
  }
  return words.join(options.separator);
}

export function passwordEntropyBits(options: PasswordOptions): number {
  const charset = buildCharset(options);
  if (!charset) return 0;
  const length = Math.max(0, Math.floor(options.length));
  return length * Math.log2(charset.length);
}

export function passphraseEntropyBits(
  options: PassphraseOptions,
  wordlistSize = WORDLIST.length,
): number {
  const count = Math.max(0, Math.floor(options.words));
  let bits = count * Math.log2(wordlistSize);
  if (options.includeNumber) bits += Math.log2(10);
  return bits;
}

export function estimatePasswordStrength(password: string): Strength {
  if (!password) {
    return { bits: 0, score: 0, label: "Empty" };
  }
  let charset = 0;
  if (/[a-z]/.test(password)) charset += 26;
  if (/[A-Z]/.test(password)) charset += 26;
  if (/[0-9]/.test(password)) charset += 10;
  if (/[^A-Za-z0-9]/.test(password)) charset += 32;
  const bits = password.length * Math.log2(Math.max(charset, 2));
  return strengthFromBits(bits);
}

export function strengthFromBits(bits: number): Strength {
  if (bits < 28) return { bits, score: 0, label: "Very weak" };
  if (bits < 36) return { bits, score: 1, label: "Weak" };
  if (bits < 60) return { bits, score: 2, label: "Fair" };
  if (bits < 80) return { bits, score: 3, label: "Strong" };
  return { bits, score: 4, label: "Excellent" };
}
