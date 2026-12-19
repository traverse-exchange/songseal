/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcmAudio } from "../src/lib/wav";
import {
  activeGateCountForTests,
  decryptWithWorkerOrMain,
  encryptWithWorkerOrMain,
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
});