// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#4365) The Node reference for `$262.agent`: each agent a worker thread, as test262 hosts run them on Node.
//   node tests/helpers/test262-node-agents.cjs <test file>
// runs the test after assert.js, sta.js and its includes, and prints `pass` or `fail <error>`.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInThisContext } = require("node:vm");
const { MessageChannel, Worker, receiveMessageOnPort } = require("node:worker_threads");

const AGENT = `
const { parentPort, workerData } = require("node:worker_threads");
let callback = null;
globalThis.$262 = {
  agent: {
    receiveBroadcast(cb) { callback = cb; },
    report(value) { workerData.port.postMessage(String(value)); },
    leaving() {},
    sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
    monotonicNow() { return performance.now(); },
  },
};
parentPort.once("message", (text) => {
  (0, eval)(text);
  parentPort.on("message", ({ buffer, id }) => callback(buffer, id));
});`;

const workers = [];
const reports = [];
globalThis.$262 = {
  global: globalThis,
  agent: {
    start(text) {
      const { port1, port2 } = new MessageChannel();
      const worker = new Worker(AGENT, { eval: true, workerData: { port: port2 }, transferList: [port2] });
      worker.postMessage(text);
      workers.push(worker);
      reports.push(port1);
    },
    broadcast(buffer, id) {
      for (const worker of workers) worker.postMessage({ buffer, id });
    },
    getReport() {
      for (const port of reports) {
        const message = receiveMessageOnPort(port);
        if (message) return message.message;
      }
      return null;
    },
    sleep(ms) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    },
    monotonicNow() {
      return performance.now();
    },
  },
};

const harness = join(__dirname, "../../test262/harness");
const body = readFileSync(process.argv[2], "utf8");
const isAsync = /flags:\s*\[[^\]]*\basync\b/.test(body);
const includes = (/includes:\s*\[([^\]]*)\]/.exec(body)?.[1] ?? "").split(",").map((name) => name.trim());
const own = isAsync ? ["assert.js", "sta.js", "doneprintHandle.js"] : ["assert.js", "sta.js"];
const prefix = [...own, ...includes.filter(Boolean)].map((name) => readFileSync(join(harness, name), "utf8"));
// An async test ends when `$DONE` prints; the workers keep Node alive until then.
const end = (verdict) => {
  for (const worker of workers) worker.terminate();
  console.log(verdict);
};
globalThis.print = (line) => end(line === "Test262:AsyncTestComplete" ? "pass" : `fail ${line}`);
try {
  runInThisContext(prefix.join("\n") + "\n" + body);
  if (!isAsync) end("pass");
} catch (error) {
  end(`fail ${error}`);
}
