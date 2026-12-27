import { parentPort, workerData as d } from "node:worker_threads";
const { exports: e } = new WebAssembly.Instance(d.module, { env: { memory: d.memory } });
e.__stack_pointer.value = d.stack;
parentPort.postMessage("ready");
for (let round = 0; ; round++) {
  Atomics.wait(d.control, 0, round);
  for (let row; (row = Atomics.add(d.control, 1, 8)) < d.rows; )
    e.js2_dead_code(d.table, row, Math.min(8, d.rows - row), d.scratch, d.words, d.dropped);
  Atomics.add(d.control, 2, 1);
  Atomics.notify(d.control, 2);
}
