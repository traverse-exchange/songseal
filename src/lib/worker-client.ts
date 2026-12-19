import {
  runDecryptPipeline,
  runEncryptPipeline,
  type EncryptPipelineResult,
  type PipelineProgress,
} from "./songseal-pipeline";
import type { PcmAudio } from "./wav";

export interface EncryptJobResult extends EncryptPipelineResult {}

let workerFactory: (() => Worker) | null = null;

export function preferSongsealWorker(factory: () => Worker): void {
  workerFactory = factory;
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
  if (options?.forceMainThread || !canUseWorker()) {
    return runEncryptPipeline(input, message, password, options);
  }

  const worker = workerFactory!();
  const id = createId();
  const signal = options?.signal;
  const onAbort = () => worker.postMessage({ type: "cancel", id });
  signal?.addEventListener("abort", onAbort);

  try {
    let fileBuffer: ArrayBuffer | undefined;
    if (input.file) {
      fileBuffer = await input.file.arrayBuffer();
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    }

    return await new Promise<EncryptJobResult>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (data.id !== id) return;
        if (data.type === "progress") {
          options?.onProgress?.(data.progress);
          return;
        }
        if (data.type === "aborted") {
          reject(new DOMException("Songseal operation cancelled.", "AbortError"));
          worker.terminate();
          return;
        }
        if (data.type === "error") {
          reject(Object.assign(new Error(data.message), { name: data.name ?? "Error" }));
          worker.terminate();
          return;
        }
        if (data.type === "encrypt-result") {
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
      worker.onerror = (err) => {
        reject(err.error ?? new Error("Worker failed."));
        worker.terminate();
      };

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
  if (options?.forceMainThread || !canUseWorker()) {
    const result = await runDecryptPipeline(file, password, options);
    return result.message;
  }

  const worker = workerFactory!();
  const id = createId();
  const signal = options?.signal;
  const onAbort = () => worker.postMessage({ type: "cancel", id });
  signal?.addEventListener("abort", onAbort);

  try {
    const fileBuffer = await file.arrayBuffer();
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");

    return await new Promise<string>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (data.id !== id) return;
        if (data.type === "progress") {
          options?.onProgress?.(data.progress);
          return;
        }
        if (data.type === "aborted") {
          reject(new DOMException("Songseal operation cancelled.", "AbortError"));
          worker.terminate();
          return;
        }
        if (data.type === "error") {
          reject(new Error(data.message));
          worker.terminate();
          return;
        }
        if (data.type === "decrypt-result") {
          resolve(data.message);
          worker.terminate();
        }
      };
      worker.onerror = (err) => {
        reject(err.error ?? new Error("Worker failed."));
        worker.terminate();
      };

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
}