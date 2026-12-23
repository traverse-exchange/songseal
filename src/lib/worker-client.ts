import { assertAudioFileSize } from "./audio-limits";
import {
  EncryptVerificationError,
  runDecryptPipeline,
  runEncryptPipeline,
  type EncryptPipelineResult,
  type PipelineProgress,
} from "./songseal-pipeline";
import { StegoError } from "./stego";
import type { PcmAudio } from "./wav";
import { WorkerCancelledError } from "./worker-errors";

export interface EncryptJobResult extends EncryptPipelineResult {}

let workerFactory: (() => Worker) | null = null;

/** Errors lose their class on the way out of a worker, and the interface decides what to say by class. */
function errorFromWorker(data: { message: string; name?: string; code?: StegoError["code"] }): Error {
  if (data.code) return new StegoError(data.code, data.message);
  if (data.name === "EncryptVerificationError") return new EncryptVerificationError(data.message);
  return Object.assign(new Error(data.message), { name: data.name ?? "Error" });
}

/** True for a stopped operation, whether it ran in a worker or not. */
export function isCancelled(error: unknown): boolean {
  return error instanceof WorkerCancelledError || (error instanceof DOMException && error.name === "AbortError");
}

interface PendingWorkerJob {
  worker: Worker;
  reject: (error: Error) => void;
  detachListeners: () => void;
}

interface CancellableGate {
  readonly cancelled: boolean;
  throwIfCancelled(): void;
  race<T>(promise: Promise<T>): Promise<T>;
  cancel(error: Error): void;
  dispose(): void;
}

const pendingJobs = new Map<string, PendingWorkerJob>();
const activeGates = new Set<CancellableGate>();

function settleJob(id: string, outcome: "resolve" | "reject", error?: Error): boolean {
  const job = pendingJobs.get(id);
  if (!job) return false;
  pendingJobs.delete(id);
  job.detachListeners();
  if (outcome === "reject") {
    job.reject(error ?? new WorkerCancelledError());
  }
  return true;
}

function rejectAllJobsOnWorker(worker: Worker, error: Error): void {
  for (const [id, job] of pendingJobs) {
    if (job.worker === worker) {
      pendingJobs.delete(id);
      job.detachListeners();
      job.reject(error);
    }
  }
}

function createCancellableGate(signal?: AbortSignal): CancellableGate {
  let cancelled = false;
  let pendingReject: ((error: Error) => void) | null = null;

  const cancel = (error: Error) => {
    if (cancelled) return;
    cancelled = true;
    pendingReject?.(error);
  };

  const onAbort = () => cancel(new WorkerCancelledError());
  signal?.addEventListener("abort", onAbort);

  const gate: CancellableGate = {
    get cancelled() {
      return cancelled;
    },
    throwIfCancelled() {
      if (cancelled) throw new WorkerCancelledError();
    },
    cancel,
    race<T>(promise: Promise<T>): Promise<T> {
      if (cancelled) {
        return Promise.reject(new WorkerCancelledError());
      }
      return new Promise<T>((resolve, reject) => {
        pendingReject = reject;
        void promise.then(
          (value) => {
            pendingReject = null;
            if (cancelled) {
              reject(new WorkerCancelledError());
              return;
            }
            resolve(value);
          },
          (err) => {
            pendingReject = null;
            reject(err);
          },
        );
      });
    },
    dispose() {
      signal?.removeEventListener("abort", onAbort);
      activeGates.delete(gate);
    },
  };

  activeGates.add(gate);
  return gate;
}

export function preferSongsealWorker(factory: () => Worker): void {
  workerFactory = factory;
}

export function terminateActiveCryptoWorker(): void {
  const err = new WorkerCancelledError();
  for (const gate of [...activeGates]) {
    gate.cancel(err);
  }
  const workers = new Set<Worker>();
  for (const job of pendingJobs.values()) {
    workers.add(job.worker);
  }
  for (const worker of workers) {
    rejectAllJobsOnWorker(worker, err);
    worker.terminate();
  }
}

function canUseWorker(): boolean {
  return typeof Worker !== "undefined" && workerFactory !== null;
}

function createId(): string {
  return crypto.randomUUID();
}

export async function encryptWithWorkerOrMain(
  input: { file?: File; pcm?: PcmAudio },
  message: string,
  password: string,
  options?: {
    onProgress?: (progress: PipelineProgress) => void;
    signal?: AbortSignal;
    forceMainThread?: boolean;
  },
): Promise<EncryptJobResult> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw new WorkerCancelledError();
  }

  if (options?.forceMainThread || !canUseWorker()) {
    return runEncryptPipeline(input, message, password, options);
  }

  const gate = createCancellableGate(signal);
  try {
    let fileBuffer: ArrayBuffer | undefined;
    if (input.file) {
      fileBuffer = await gate.race(input.file.arrayBuffer());
    }
    gate.throwIfCancelled();

    const worker = workerFactory!();
    const id = createId();
    const onAbort = () => {
      worker.postMessage({ type: "cancel", id });
      if (!settleJob(id, "reject", new WorkerCancelledError())) {
        rejectAllJobsOnWorker(worker, new WorkerCancelledError());
      }
      worker.terminate();
    };
    signal?.addEventListener("abort", onAbort);

    try {
      gate.throwIfCancelled();

      return await new Promise<EncryptJobResult>((resolve, reject) => {
        const onMessage = (event: MessageEvent) => {
          const data = event.data;
          if (data.id !== id) return;
          if (data.type === "progress") {
            options?.onProgress?.(data.progress);
            return;
          }
          if (data.type === "aborted") {
            settleJob(id, "reject", new WorkerCancelledError());
            worker.terminate();
            return;
          }
          if (data.type === "error") {
            pendingJobs.delete(id);
            detach();
            reject(errorFromWorker(data));
            worker.terminate();
            return;
          }
          if (data.type === "encrypt-result") {
            pendingJobs.delete(id);
            detach();
            const original: PcmAudio = {
              sampleRate: data.original.sampleRate,
              channels: data.original.channels,
              samples: new Int16Array(data.original.samples),
            };
            const encoded: PcmAudio = {
              sampleRate: data.encoded.sampleRate,
              channels: data.encoded.channels,
              samples: new Int16Array(data.encoded.samples),
            };
            resolve({
              original,
              encoded,
              encodedWav: new Uint8Array(data.encodedWav),
              integrity: data.integrity,
            });
            worker.terminate();
          }
        };
        const onError = (err: ErrorEvent) => {
          pendingJobs.delete(id);
          detach();
          reject(err.error ?? new Error("Worker failed."));
          worker.terminate();
        };
        const detach = () => {
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
        };

        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
        pendingJobs.set(id, { worker, reject, detachListeners: detach });

        const msg = {
          id,
          type: "encrypt" as const,
          message,
          password,
          ...(input.pcm
            ? {
                pcm: {
                  sampleRate: input.pcm.sampleRate,
                  channels: input.pcm.channels,
                  samples: input.pcm.samples.buffer.slice(
                    input.pcm.samples.byteOffset,
                    input.pcm.samples.byteOffset + input.pcm.samples.byteLength,
                  ),
                },
              }
            : {
                file: fileBuffer,
                fileName: input.file!.name,
                fileType: input.file!.type,
              }),
        };
        const transfers: Transferable[] = [];
        if ("pcm" in msg && msg.pcm) transfers.push(msg.pcm.samples);
        if (fileBuffer) transfers.push(fileBuffer);
        worker.postMessage(msg, transfers);
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  } finally {
    gate.dispose();
  }
}

export async function decryptWithWorkerOrMain(
  file: File,
  password: string,
  options?: {
    onProgress?: (progress: PipelineProgress) => void;
    signal?: AbortSignal;
    forceMainThread?: boolean;
  },
): Promise<string> {
  assertAudioFileSize(file.size);
  const signal = options?.signal;
  if (signal?.aborted) {
    throw new WorkerCancelledError();
  }

  if (options?.forceMainThread || !canUseWorker()) {
    const result = await runDecryptPipeline(file, password, options);
    return result.message;
  }

  const gate = createCancellableGate(signal);
  try {
    const fileBuffer = await gate.race(file.arrayBuffer());
    gate.throwIfCancelled();

    const worker = workerFactory!();
    const id = createId();
    const onAbort = () => {
      worker.postMessage({ type: "cancel", id });
      if (!settleJob(id, "reject", new WorkerCancelledError())) {
        rejectAllJobsOnWorker(worker, new WorkerCancelledError());
      }
      worker.terminate();
    };
    signal?.addEventListener("abort", onAbort);

    try {
      gate.throwIfCancelled();

      return await new Promise<string>((resolve, reject) => {
        const onMessage = (event: MessageEvent) => {
          const data = event.data;
          if (data.id !== id) return;
          if (data.type === "progress") {
            options?.onProgress?.(data.progress);
            return;
          }
          if (data.type === "aborted") {
            settleJob(id, "reject", new WorkerCancelledError());
            worker.terminate();
            return;
          }
          if (data.type === "error") {
            pendingJobs.delete(id);
            detach();
            reject(errorFromWorker(data));
            worker.terminate();
            return;
          }
          if (data.type === "decrypt-result") {
            pendingJobs.delete(id);
            detach();
            resolve(data.message);
            worker.terminate();
          }
        };
        const onError = (err: ErrorEvent) => {
          pendingJobs.delete(id);
          detach();
          reject(err.error ?? new Error("Worker failed."));
          worker.terminate();
        };
        const detach = () => {
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
        };

        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
        pendingJobs.set(id, { worker, reject, detachListeners: detach });

        worker.postMessage(
          {
            id,
            type: "decrypt",
            file: fileBuffer,
            fileName: file.name,
            fileType: file.type,
            password,
          },
          [fileBuffer],
        );
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  } finally {
    gate.dispose();
  }
}

/** @internal Test hook — count of in-flight worker promises not yet settled. */
export function pendingWorkerJobCountForTests(): number {
  return pendingJobs.size;
}

/** @internal Test hook — active pre-worker cancellation gates. */
export function activeGateCountForTests(): number {
  return activeGates.size;
}