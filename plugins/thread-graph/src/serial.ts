export function createSerialLoader<T>(load: () => Promise<T>) {
  let tail: Promise<unknown> = Promise.resolve();
  let queued: Promise<T> | null = null;

  return {
    load(): Promise<T> {
      if (queued !== null) return queued;
      const next = tail.then(() => {
        queued = null;
        return load();
      });
      queued = next;
      tail = next.catch(() => undefined);
      return next;
    },
    settled: (): Promise<unknown> => tail,
  };
}
