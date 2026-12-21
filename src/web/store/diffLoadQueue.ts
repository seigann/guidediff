import type { DiffFileSummary } from '../../shared/types.js';

export function shouldAutoLoadDiff(file: DiffFileSummary, failed: boolean) {
  return !file.patchLoaded && !file.isBinary && file.lazyReason === 'budget' && !failed;
}

export function createDiffLoadQueue() {
  const pending: Array<() => void> = [];
  let active = 0;

  const drain = () => {
    while (active < 4 && pending.length) pending.shift()?.();
  };

  return (load: () => Promise<void>, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const cancel = () => {
        const index = pending.indexOf(start);
        if (index >= 0) pending.splice(index, 1);
        resolve();
      };
      const start = () => {
        signal?.removeEventListener('abort', cancel);
        active += 1;
        void load()
          .finally(() => {
            active -= 1;
            drain();
          })
          .then(resolve, reject);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      pending.push(start);
      drain();
    });
}
