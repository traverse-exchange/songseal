/** Rejected when a crypto Web Worker is terminated or cancelled before finishing. */
export class WorkerCancelledError extends Error {
  constructor(message = "Songseal operation cancelled.") {
    super(message);
    this.name = "WorkerCancelledError";
  }
}