import { randomBytes, toArrayBuffer, utf8Bytes, utf8Text, wipe } from "./bytes";

export const PBKDF2_ITERATIONS = 600_000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const AES_KEY_BYTES = 32;
export const STEGO_KEY_BYTES = 32;

export class AuthError extends Error {
  constructor(message = "Authentication failed.") {
    super(message);
    this.name = "AuthError";
  }
}

export interface DerivedKeys {
  aesKey: CryptoKey;
  stegoKey: Uint8Array;
}

export interface EncryptedPayload {
  salt: Uint8Array;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  stegoKey: Uint8Array;
}

async function importPassword(password: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", toArrayBuffer(utf8Bytes(password)), "PBKDF2", false, [
    "deriveBits",
  ]);
}

export async function deriveBitsFromPassword(
  password: string,
  salt: Uint8Array,
  bitLength: number,
  iterations = PBKDF2_ITERATIONS,
): Promise<Uint8Array> {
  const baseKey = await importPassword(password);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    bitLength,
  );
  return new Uint8Array(bits);
}

export async function deriveMessageKeys(
  password: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<DerivedKeys> {
  const raw = await deriveBitsFromPassword(password, salt, 512, iterations);
  const aesRaw = raw.slice(0, AES_KEY_BYTES);
  const stegoKey = raw.slice(AES_KEY_BYTES, AES_KEY_BYTES + STEGO_KEY_BYTES);
  const aesKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(aesRaw),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  wipe(aesRaw);
  wipe(raw);
  return { aesKey, stegoKey };
}

export async function encryptMessage(
  password: string,
  message: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<EncryptedPayload> {
  if (!password) {
    throw new Error("A password is required.");
  }
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(utf8Bytes(message)),
    ),
  );
  return { salt, iv, ciphertext, stegoKey };
}

export async function decryptMessage(
  password: string,
  salt: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  const { aesKey } = await deriveMessageKeys(password, salt, iterations);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ciphertext),
    );
    return utf8Text(new Uint8Array(plain));
  } catch {
    throw new AuthError();
  }
}

export async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", toArrayBuffer(raw), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
