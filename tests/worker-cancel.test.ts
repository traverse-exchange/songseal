/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maxAudioFileBytes } from "../src/lib/audio-limits";
import { EncryptVerificationError } from "../src/lib/songseal-pipeline";
import { StegoError } from "../src/lib/stego";
import { encodeWav, type PcmAudio } from "../src/lib/wav";
import {
  activeGateCountForTests,
  decryptWithWorkerOrMain,
  encryptWithWorkerOrMain,
  isCancelled,
  pendingWorkerJobCountForTests,
  preferSongsealWorker,
  terminateActiveCryptoWorker,
} from "../src/lib/worker-client";
import { WorkerCancelledError } from "../src/lib/worker-errors";

class SlowMockWorker {
  static instances: SlowMockWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  postMessageCalls = 0;

  constructor() {
    SlowMockWorker.instances.push(this);
  }

  addEventListener(type: string, listener: EventListener): void {
    if (type === "message") {
      this.onmessage = listener as (event: MessageEvent) => void;
    } else if (type === "error") {
      this.onerror = listener as (event: ErrorEvent) => void;
    }
  }

  removeEventListener(): void {}

  postMessage(_data: unknown): void {
    this.postMessageCalls += 1;
  }

  terminate(): void {
    this.terminated = true;
  }
}

const pcm: PcmAudio = {
  sampleRate: 44_100,
  channels: 1,
  samples: new Int16Array(2048),
};

function slowFile(): File {
  let resolveRead: ((buffer: ArrayBuffer) => void) | null = null;
  const pending = new Promise<ArrayBuffer>((resolve) => {
    resolveRead = resolve;
  });
  const file = {
    name: "slow.wav",
    type: "audio/wav",
    arrayBuffer: () => pending,
  } as unknown as File & { _finish(): void };
  (file as File & { _finish(): void })._finish = () => {
    resolveRead?.(new ArrayBuffer(8));
  };
  return file;
}

describe("worker cancellation", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", SlowMockWorker as unknown as typeof Worker);
    preferSongsealWorker(() => new SlowMockWorker() as unknown as Worker);
  });

  afterEach(() => {
    SlowMockWorker.instances.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("rejects immediately when AbortSignal is already aborted (no worker spawned)", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      encryptWithWorkerOrMain({ pcm }, "hello", "password", { signal: controller.signal }),
    ).rejects.toBeInstanceOf(WorkerCancelledError);
    expect(SlowMockWorker.instances).toHaveLength(0);
    expect(pendingWorkerJobCountForTests()).toBe(0);
  });

  it("rejects promptly when terminateActiveCryptoWorker is called mid-flight", async () => {
    const started = performance.now();
    const job = encryptWithWorkerOrMain({ pcm }, "hello", "password");
    await Promise.resolve();
    expect(pendingWorkerJobCountForTests()).toBe(1);
    terminateActiveCryptoWorker();
    await expect(job).rejects.toBeInstanceOf(WorkerCancelledError);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(500);
    expect(pendingWorkerJobCountForTests()).toBe(0);
    expect(SlowMockWorker.instances[0]?.terminated).toBe(true);
  });

  it("rejects when AbortSignal aborts before the worker finishes", async () => {
    const controller = new AbortController();
    const job = encryptWithWorkerOrMain({ pcm }, "hello", "password", { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(job).rejects.toBeInstanceOf(WorkerCancelledError);
    expect(pendingWorkerJobCountForTests()).toBe(0);
  });

  it("rejects during a pending file read without posting to a worker", async () => {
    const file = slowFile() as File & { _finish(): void };
    const job = decryptWithWorkerOrMain(file, "password");
    await Promise.resolve();
    expect(activeGateCountForTests()).toBe(1);
    expect(SlowMockWorker.instances).toHaveLength(0);

    terminateActiveCryptoWorker();
    await expect(job).rejects.toBeInstanceOf(WorkerCancelledError);
    expect(SlowMockWorker.instances).toHaveLength(0);
    expect(pendingWorkerJobCountForTests()).toBe(0);
    expect(activeGateCountForTests()).toBe(0);

    file._finish();
    await Promise.resolve();
    expect(SlowMockWorker.instances).toHaveLength(0);
    for (const instance of SlowMockWorker.instances) {
      expect(instance.postMessageCalls).toBe(0);
    }
  });

  it("starts nothing for work that was cancelled before it began", async () => {
    const controller = new AbortController();
    controller.abort();
    const file = slowFile();
    const read = vi.spyOn(file, "arrayBuffer");
    for (const run of [encryptWithWorkerOrMain({ file }, "hello", "password", { signal: controller.signal }), decryptWithWorkerOrMain(file, "password", { signal: controller.signal })]) {
      await expect(run).rejects.toBeInstanceOf(WorkerCancelledError);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses an oversized file without reading it", async () => {
    const file = slowFile();
    Object.defineProperty(file, "size", { value: maxAudioFileBytes() + 1 });
    const read = vi.spyOn(file, "arrayBuffer");
    await expect(decryptWithWorkerOrMain(file, "password")).rejects.toThrow("too large");
    expect(read).not.toHaveBeenCalled();
  });

  it("tells stopped work from failed work", () => {
    expect(isCancelled(new WorkerCancelledError())).toBe(true);
    expect(isCancelled(new DOMException("stopped", "AbortError"))).toBe(true);
    expect(isCancelled(new DOMException("full", "QuotaExceededError"))).toBe(false);
    expect(isCancelled(Object.assign(new Error("other"), { name: "AbortError" }))).toBe(false);
  });

  it.each([
    [{ code: "AUTH_FAILED", name: "StegoError" }, StegoError],
    [{ name: "EncryptVerificationError" }, EncryptVerificationError],
    [{ name: "TypeError" }, Error],
  ])("keeps the kind of an error from the worker: %o", async (data, kind) => {
    const job = encryptWithWorkerOrMain({ pcm }, "hello", "password");
    const sent = vi.spyOn(SlowMockWorker.prototype, "postMessage");
    const second = encryptWithWorkerOrMain({ pcm }, "hello", "password");
    const { id } = sent.mock.calls[0]![0] as { id: string };
    SlowMockWorker.instances[1]!.onmessage!({ data: { id, type: "error", message: "it failed", ...data } } as MessageEvent);
    const error = await second.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(kind);
    expect(error).toMatchObject({ message: "it failed", ...data });
    expect(error instanceof StegoError || error instanceof EncryptVerificationError).toBe(kind !== Error);
    terminateActiveCryptoWorker();
    await expect(job).rejects.toBeInstanceOf(WorkerCancelledError);
  });

  it("works without a worker when there is none, or when asked to", async () => {
    const file = new File([encodeWav(pcm)], "song.wav");
    const forced = { forceMainThread: true };
    // No message inside, so each is refused by the real reader.
    await expect(decryptWithWorkerOrMain(file, "password", forced)).rejects.toBeInstanceOf(StegoError);
    await expect(encryptWithWorkerOrMain({ pcm }, "", "password", forced)).rejects.toBeInstanceOf(StegoError);
    vi.stubGlobal("Worker", undefined);
    await expect(decryptWithWorkerOrMain(file, "password")).rejects.toBeInstanceOf(StegoError);
    await expect(encryptWithWorkerOrMain({ pcm }, "", "password")).rejects.toBeInstanceOf(StegoError);
    expect(SlowMockWorker.instances).toHaveLength(0);
  }, 30_000);
});