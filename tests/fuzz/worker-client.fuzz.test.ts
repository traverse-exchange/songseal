import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeGateCountForTests,
  decryptWithWorkerOrMain,
  encryptWithWorkerOrMain,
  isCancelled,
  pendingWorkerJobCountForTests,
  preferSongsealWorker,
  terminateActiveCryptoWorker,
} from "../../src/lib/worker-client";
import { FUZZ_TIMEOUT, runs } from "./config";

/** Answers only when told to, and also after being stopped, as a message already on its way would. */
class FakeWorker extends EventTarget {
  request: { id: string; password: string; type: string } | null = null;
  stopped = false;
  postMessage(data: { id: string; type: string; password: string }): void {
    if (data.type !== "cancel") this.request = data;
  }
  terminate(): void {
    this.stopped = true;
  }
  say(data: object): void {
    this.dispatchEvent(new MessageEvent("message", { data: { id: this.request?.id, ...data } }));
  }
}

const step = fc.record({
  job: fc.nat(3),
  action: fc.constantFrom("read", "progress", "answer", "fail", "crash", "worker-stopped", "abort", "stop-all", "wrong-id"),
});

describe("fuzzing cancellation", () => {
  let workers: FakeWorker[] = [];
  beforeEach(() => {
    vi.stubGlobal("Worker", FakeWorker);
    preferSongsealWorker(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("never delivers a result or progress for stopped work, mixes up jobs, or leaves anything running", async () => {
    await fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }), fc.array(step, { maxLength: 25 }), async (kinds, steps) => {
        workers = [];
        const jobs = kinds.map((encrypt, i) => {
          const password = `job-${i}`;
          const abort = new AbortController();
          let finishRead = () => {};
          const file = new File([], `${password}.wav`);
          file.arrayBuffer = () => new Promise((resolve) => (finishRead = () => resolve(new ArrayBuffer(8))));
          const job = { stopped: false, ended: false, progress: 0, expectedProgress: 0, settled: [] as unknown[], password, abort, finishRead: () => finishRead() };
          const options = { signal: abort.signal, onProgress: () => void (job.progress += 1) };
          const work = encrypt
            ? encryptWithWorkerOrMain({ file }, "m", password, options).then((result) => `job-${result.encodedWav[0]}`)
            : decryptWithWorkerOrMain(file, password, options);
          work.then((value) => job.settled.push({ value }), (error) => job.settled.push({ error }));
          return job;
        });
        const settle = async () => {
          for (let i = 0; i < 10; i++) await Promise.resolve();
        };
        const stop = (job: (typeof jobs)[number]) => {
          if (!job.ended) job.stopped = true;
        };
        await settle();

        for (const { job: index, action } of steps) {
          const job = jobs[index % jobs.length]!;
          const worker = workers.find((candidate) => candidate.request?.password === job.password);
          if (action === "read") job.finishRead();
          else if (action === "abort") {
            stop(job);
            job.abort.abort();
          } else if (action === "stop-all") {
            jobs.forEach(stop);
            terminateActiveCryptoWorker();
          } else if (worker) {
            const pcm = { sampleRate: 8000, channels: 1, samples: new ArrayBuffer(2) };
            const number = Number(job.password.slice(4));
            const result =
              worker.request!.type === "encrypt"
                ? { type: "encrypt-result", original: pcm, encoded: pcm, encodedWav: Uint8Array.of(number).buffer, integrity: {} }
                : { type: "decrypt-result", message: job.password };
            if (action === "progress" && !job.stopped && !job.ended) job.expectedProgress += 1;
            if (action === "worker-stopped") {
              stop(job);
              worker.say({ type: "aborted" });
            }
            if (action === "progress") worker.say({ type: "progress", progress: { stage: "embed", percent: 50 } });
            if (action === "wrong-id") worker.say({ ...result, id: "someone-else" });
            if (action === "answer") worker.say(result);
            if (action === "fail") worker.say({ type: "error", message: "failed", name: "Error" });
            if (action === "crash") worker.dispatchEvent(Object.assign(new Event("error"), { error: new Error("crashed") }));
            if (action === "answer" || action === "fail" || action === "crash") job.ended ||= !job.stopped;
          }
          await settle();
          for (const each of jobs) {
            expect(each.settled.length).toBe(each.stopped || each.ended ? 1 : 0);
            expect(each.progress).toBe(each.expectedProgress);
          }
        }

        terminateActiveCryptoWorker();
        jobs.forEach(stop);
        jobs.forEach((job) => job.finishRead());
        await settle();
        for (const job of jobs) {
          const [result] = job.settled as [{ value?: string; error?: unknown }];
          if (job.stopped) expect(isCancelled(result.error)).toBe(true);
          else if (result.value !== undefined) expect(result.value).toBe(job.password);
        }
        expect(workers.every((worker) => worker.stopped)).toBe(true);
        expect([pendingWorkerJobCountForTests(), activeGateCountForTests()]).toEqual([0, 0]);
      }),
      runs(1_500),
    );
  }, FUZZ_TIMEOUT);
});
