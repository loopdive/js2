// How the pages under /demos/ time their builds: each in a fresh worker or process, or cold is not cold.

/**
 * Cold: from the program in memory to its first result, in milliseconds. Warm: one round once the engine has optimized
 * it, in microseconds. `start` answers a function that calculates as many rounds as it is told.
 */
export async function measureStart(start) {
  const started = performance.now();
  const measure = await start();
  measure(1);
  const cold = performance.now() - started;

  const time = (rounds) => {
    const before = performance.now();
    measure(rounds);
    return performance.now() - before;
  };
  let rounds = 1;
  while (time(rounds) < 40) rounds *= 2;
  const warm = Math.min(...Array.from({ length: 5 }, () => time(rounds)));
  return { cold, warm: (warm * 1000) / rounds };
}

/** What the worker `script`, else that beside the page, answers to `question`. Each question has a worker of its own. */
export function askWorker(question, script = "./worker.js") {
  const worker = new Worker(script, { type: "module" });
  const answer = new Promise((resolve, reject) => {
    worker.addEventListener("error", ({ message }) => reject(new Error(message || "the worker did not start")));
    worker.addEventListener("message", ({ data }) =>
      "error" in data ? reject(new Error(data.error)) : resolve(data.value),
    );
  });
  worker.postMessage(question);
  return answer.finally(() => worker.terminate());
}

/** The worker's side of `askWorker`. */
export function answerPage(answer) {
  addEventListener("message", async ({ data }) => {
    try {
      postMessage({ value: await answer(data) });
    } catch (error) {
      postMessage({ error: String(error) });
    }
  });
}
