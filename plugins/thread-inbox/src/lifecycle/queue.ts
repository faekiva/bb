export interface ThreadQueue {
  run<T>(threadId: string, task: () => Promise<T>): Promise<T>;
}

export function createThreadQueue(): ThreadQueue {
  const queues = new Map<string, Promise<unknown>>();

  return {
    run(threadId, task) {
      const previous = queues.get(threadId) ?? Promise.resolve();
      const next = previous.then(
        () => task(),
        () => task(),
      );
      queues.set(threadId, next);
      return next.finally(() => {
        if (queues.get(threadId) === next) queues.delete(threadId);
      });
    },
  };
}
