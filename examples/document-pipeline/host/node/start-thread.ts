import { once } from "node:events";
import { Worker } from "node:worker_threads";
import type { Thread } from "../modules.ts";

export function startThread(program: string): Thread {
  const worker = new Worker(program);
  return {
    async ask(call) {
      worker.postMessage(call);
      const [answer] = await once(worker, "message");
      return answer;
    },
    stop: () => void worker.terminate(),
  };
}
