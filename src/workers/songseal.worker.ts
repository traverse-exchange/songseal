/// <reference lib="webworker" />
import {
  runDecryptPipeline,
  runEncryptPipeline,
  type PipelineProgress,
} from "../lib/songseal-pipeline";
import { StegoError } from "../lib/stego";
import type { PcmAudio } from "../lib/wav";

export type WorkerRequest =
  | {
      id: string;
      type: "encrypt";
      file?: ArrayBuffer;
      fileName?: string;
      fileType?: string;
      pcm?: { sampleRate: number; channels: number; samples: ArrayBuffer };
      message: string;
      password: string;
    }
  | {
      id: string;
      type: "decrypt";
      file: ArrayBuffer;
      fileName: string;
      fileType: string;
      password: string;
    };

export type WorkerResponse =
  | { id: string; type: "progress"; progress: PipelineProgress }
  | {
      id: string;
      type: "encrypt-result";
      encodedWav: ArrayBuffer;
      original: { sampleRate: number; channels: number; samples: ArrayBuffer };
      encoded: { sampleRate: number; channels: number; samples: ArrayBuffer };
      integrity: import("../lib/audio-integrity").AudioIntegrityReport;
    }
  | { id: string; type: "decrypt-result"; message: string }
  | { id: string; type: "error"; message: string; name?: string; code?: StegoError["code"] }
  | { id: string; type: "aborted" };

const controllers = new Map<string, AbortController>();

function pcmFromTransfer(pcm: {
  sampleRate: number;
  channels: number;
  samples: ArrayBuffer;
}): PcmAudio {
  return {
    sampleRate: pcm.sampleRate,
    channels: pcm.channels,
    samples: new Int16Array(pcm.samples),
  };
}

self.addEventListener("message", (event: MessageEvent<WorkerRequest | { type: "cancel"; id: string }>) => {
  const data = event.data;
  if ("type" in data && data.type === "cancel") {
    controllers.get(data.id)?.abort();
    controllers.delete(data.id);
    const response: WorkerResponse = { id: data.id, type: "aborted" };
    self.postMessage(response);
    return;
  }

  const request = data as WorkerRequest;
  const controller = new AbortController();
  controllers.set(request.id, controller);

  void (async () => {
    try {
      if (request.type === "encrypt") {
        let input: Parameters<typeof runEncryptPipeline>[0];
        if (request.pcm) {
          input = { pcm: pcmFromTransfer(request.pcm) };
        } else if (request.file) {
          const file = new File([request.file], request.fileName ?? "audio", {
            type: request.fileType ?? "application/octet-stream",
          });
          input = { file };
        } else {
          throw new Error("Missing audio input.");
        }

        const result = await runEncryptPipeline(input, request.message, request.password, {
          signal: controller.signal,
          onProgress: (progress) => {
            const msg: WorkerResponse = { id: request.id, type: "progress", progress };
            self.postMessage(msg);
          },
        });

        // Handed over rather than copied, because this worker is finished with them. Samples read from a file can be
        // part of the file's memory, and those are copied.
        const handOver = ({ samples, ...pcm }: PcmAudio) => ({
          ...pcm,
          samples: (samples.byteLength === samples.buffer.byteLength ? samples : samples.slice()).buffer as ArrayBuffer,
        });
        const response: WorkerResponse = {
          id: request.id,
          type: "encrypt-result",
          encodedWav: result.encodedWav.buffer,
          original: handOver(result.original),
          encoded: handOver(result.encoded),
          integrity: result.integrity,
        };
        self.postMessage(response, [response.encodedWav, response.original.samples, response.encoded.samples]);
      } else {
        const file = new File([request.file], request.fileName, {
          type: request.fileType,
        });
        const result = await runDecryptPipeline(file, request.password, {
          signal: controller.signal,
          onProgress: (progress) => {
            const msg: WorkerResponse = { id: request.id, type: "progress", progress };
            self.postMessage(msg);
          },
        });
        const response: WorkerResponse = {
          id: request.id,
          type: "decrypt-result",
          message: result.message,
        };
        self.postMessage(response);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        const response: WorkerResponse = { id: request.id, type: "aborted" };
        self.postMessage(response);
      } else {
        const response: WorkerResponse = {
          id: request.id,
          type: "error",
          message: error instanceof Error ? error.message : "Operation failed.",
          name: error instanceof Error ? error.name : undefined,
          code: error instanceof StegoError ? error.code : undefined,
        };
        self.postMessage(response);
      }
    } finally {
      controllers.delete(request.id);
    }
  })();
});