/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcmAudio } from "../src/lib/wav";
import {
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
    // Never respond — simulates a long-running crypto job.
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

describe("worker cancellation", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", SlowMockWorker as unknown as typeof Worker);
  });

  afterEach(() => {
    SlowMockWorker.instances.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("rejects promptly when terminateActiveCryptoWorker is called mid-flight", async () => {
    preferSongsealWorker(() => new SlowMockWorker() as unknown as Worker);
    const started = performance.now();
    const job = encryptWithWorkerOrMain(
      { pcm },
      "hello",
      "password",
    );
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
    preferSongsealWorker(() => new SlowMockWorker() as unknown as Worker);
    const controller = new AbortController();
    const job = encryptWithWorkerOrMain(
      { pcm },
      "hello",
      "password",
      { signal: controller.signal },
    );
    await Promise.resolve();
    controller.abort();
    await expect(job).rejects.toBeInstanceOf(WorkerCancelledError);
    expect(pendingWorkerJobCountForTests()).toBe(0);
  });
});