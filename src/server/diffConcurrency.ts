export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.active < this.limit) this.active += 1;
    else
      await new Promise<void>((resolve, reject) => {
        const grant = () => {
          signal?.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          const index = this.waiters.indexOf(grant);
          if (index < 0) return;
          this.waiters.splice(index, 1);
          reject(signal?.reason);
        };
        this.waiters.push(grant);
        signal?.addEventListener('abort', abort, { once: true });
      });

    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

export const diffConcurrency = new Semaphore(6);
