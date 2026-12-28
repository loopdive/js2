// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10124) `$262.agent` of test262 on top of `Worker`: each agent runs on a thread of its own, and a test is not changed.
 * The text goes in front of a test, and works in Node and in js2 programs that are WASI commands.
 */

/** Runs in the main program, where `startOfAgent` is the text in front of an agent, and in each agent, without it. */
function hostOfAgents({ isMainThread, parentPort, Worker, workerData }, startOfAgent) {
  // A ring of reports: whether one is there, its length and its UTF-16 code units.
  const REPORTS = 256;
  const REPORT_SIZE = 256;
  const [RECEIVED, WRITTEN, FIRST_REPORT] = [0, 1, 2];
  const shared = isMainThread
    ? new Int32Array(new SharedArrayBuffer(4 * (FIRST_REPORT + REPORTS * REPORT_SIZE)))
    : workerData;
  const placeOf = (report) => FIRST_REPORT + (report % REPORTS) * REPORT_SIZE;
  const nobody = new Int32Array(new SharedArrayBuffer(4));
  const sleep = (milliseconds) => void Atomics.wait(nobody, 0, 0, milliseconds);
  const common = { sleep, monotonicNow: () => performance.now() };

  if (!isMainThread) {
    let receive;
    // It also keeps an agent alive that waits for nothing else than `Atomics.waitAsync`.
    parentPort.on("message", ({ buffer, id }) => {
      Atomics.add(shared, RECEIVED, 1);
      Atomics.notify(shared, RECEIVED);
      receive(buffer, id);
    });
    return {
      ...common,
      receiveBroadcast(receiver) {
        receive = receiver;
      },
      report(value) {
        const text = String(value).slice(0, REPORT_SIZE - 2);
        const place = placeOf(Atomics.add(shared, WRITTEN, 1));
        while (Atomics.load(shared, place) !== 0) sleep(1);
        shared[place + 1] = text.length;
        for (let i = 0; i < text.length; i++) shared[place + 2 + i] = text.charCodeAt(i);
        Atomics.store(shared, place, 1);
      },
      leaving() {},
    };
  }

  const agents = [];
  let read = 0;
  return {
    ...common,
    start(text) {
      const agent = new Worker(startOfAgent + text, { eval: true, workerData: shared });
      agent.unref();
      agents.push(agent);
    },
    broadcast(buffer, id) {
      Atomics.store(shared, RECEIVED, 0);
      for (const agent of agents) agent.postMessage({ buffer, id });
      for (let received; (received = Atomics.load(shared, RECEIVED)) < agents.length; )
        Atomics.wait(shared, RECEIVED, received);
    },
    getReport() {
      const place = placeOf(read);
      if (Atomics.load(shared, place) === 0) return null;
      let text = "";
      for (let i = 0; i < shared[place + 1]; i++) text += String.fromCharCode(shared[place + 2 + i]);
      Atomics.store(shared, place, 0);
      read++;
      return text;
    },
  };
}

const call = (...rest) =>
  `var $262 = { agent: (${[`${hostOfAgents})(require("node:worker_threads")`, ...rest].join(", ")}) };\n`;

/** The text in front of a test. It is a script. */
export const agentsOnWorker = call(JSON.stringify(call()));
