/** 小型异步任务池：限制同时进行的请求数，不创建额外依赖。 */
export async function forEachConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  action: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('concurrency 必须是正整数');
  let nextIndex = 0;
  let stopped = false;
  let failure: unknown;

  async function worker(): Promise<void> {
    while (!stopped && nextIndex < items.length) {
      const index = nextIndex++;
      try {
        await action(items[index]!, index);
      } catch (error) {
        // 不再派发新任务；等待其他已发出请求结束后才把错误交给调用方。
        if (!stopped) failure = error;
        stopped = true;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (stopped) throw failure;
}

/** 全局有界并发限流器：支持边抓取边投递模型分析任务（流水线并行）。 */
export function createConcurrencyLimiter(concurrency: number): {
  run<T>(task: () => Promise<T>): Promise<T>;
} {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error('concurrency 必须是正整数');
  }
  let active = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    if (active >= concurrency) return;
    const resume = queue.shift();
    if (resume) {
      active += 1;
      resume();
    }
  };

  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const execute = () => {
          task()
            .then(resolve, reject)
            .finally(() => {
              active -= 1;
              next();
            });
        };
        if (active < concurrency) {
          active += 1;
          execute();
        } else {
          queue.push(execute);
        }
      });
    },
  };
}
