// Benchmark control. A slot owns one ordinary server and its idle instance.
// Never lend it twice during an upload or keep a slot whose request failed.
import { createServer as single } from "./base.js";

export function createServer(module) {
  const idle = [];
  return async (io) => {
    const serve = idle.pop() ?? single(module);
    await serve(io);
    if (idle.length < 8) idle.push(serve);
  };
}
