// What scripts/mutation-test.mjs has to know about Songseal.

/** Quick tests come first, because they notice most changes and the rest then need not run. */
const VAULT_TESTS = ["vault-security-checks", "fuzz/vault", "vault-restore-loss", "vault-operation-ordering"];
const FORMAT_TESTS = ["tests/security-checks", "fuzz/stego", "extract-message-capacity", "spec-vectors"];
const STORAGE_TESTS = ["messenger-storage-audit", "messenger-storage-faults", "vault-security-checks", "vault-restore-loss", "model/storage-conformance", "tests/messenger.test"];
const TARGETS = {
  "src/lib/wav.ts": ["tests/security-checks", "fuzz/wav", "audio-limits"],
  "src/lib/audio-limits.ts": ["audio-limits", "fuzz/import-header", "tests/security-checks"],
  "src/lib/audio-decode.ts": ["audio-limits", "fuzz/wav", "tests/security-checks"],
  "src/lib/crypto.ts": FORMAT_TESTS,
  "src/lib/stego.ts": FORMAT_TESTS,
  "src/lib/prng.ts": ["fuzz/scatter", ...FORMAT_TESTS],
  "src/lib/index-bitmap.ts": ["fuzz/scatter"],
  "src/lib/songseal-pipeline.ts": ["tests/security-checks", "encode-fail-closed"],
  "src/lib/worker-client.ts": ["fuzz/worker-client", "worker-cancel", "audio-limits", "tests/security-checks"],
  "src/lib/vault-kdf.ts": VAULT_TESTS,
  "src/lib/vault-payload.ts": VAULT_TESTS,
  "src/lib/vault.ts": VAULT_TESTS,
  "src/lib/vault-persist.ts": VAULT_TESTS,
  "src/lib/vault-lifecycle.ts": VAULT_TESTS,
  "src/lib/vault-session.ts": VAULT_TESTS,
  "src/lib/vault-unlock-flow.ts": VAULT_TESTS,
  "src/lib/messenger/limits.ts": ["tests/security-checks", "fuzz/vault", "messenger.test", "messenger-storage-faults"],
  "src/lib/idb.ts": STORAGE_TESTS,
  "src/lib/messenger/blob-store.ts": STORAGE_TESTS,
  "src/lib/messenger/reconcile.ts": STORAGE_TESTS,
  "src/lib/messenger/set-aside.ts": STORAGE_TESTS,
  "src/lib/messenger/normalize.ts": ["vault-security-checks", "fuzz/vault", "messenger-storage-faults"],
};
/** Only tests use these: writers for old formats, builders for the published test vectors, and helpers. */
const TEST_ONLY = /^(embedMessageV[123]|build\w+WirePayload|payloadPositionsV[23]|embedMessage\w+Legacy|bufferContainsAscii|\w+LooksEncrypted|\w+ForTests|__test_\w+)$/;

export default {
  targets: TARGETS,
  testOnly: TEST_ONLY,
  /** Delays and failures that only tests turn on. */
  skipCondition: /DelayMs|BlobFailure/,
  /** Calls that refuse something. The run tries the app without each of them. */
  guards: /^(await )?(assert|validate|throwIf|checkSize|mayApply|gate\.throwIf)\w*\(/,
  acceptedFile: "tests/mutation-survivors.json",
  vitestConfig: "vitest.mutation.config.ts",
  env: { FUZZ_RUNS: "1" },
};
