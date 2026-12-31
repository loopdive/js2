// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8917) setTimeout and its siblings on the Prepared path: the timer library of `src/stdlib/timers`, which only a
// program that names one of them gets. The delays lie far enough apart that node's own order does not depend on its
// start-up time.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { type PreparedBenchmarkTarget, compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printedBy } from "./helpers/prepared-stdout.js";

type Files = Readonly<Record<string, string>>;

function printedByNode(files: Files): string {
  const directory = mkdtempSync(join(tmpdir(), "issue-8917-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  return execFileSync(process.execPath, [join(directory, "main.mjs")], { encoding: "utf8" });
}

async function printsAsNode(files: Files, target: PreparedBenchmarkTarget): Promise<void> {
  await yieldToRpc();
  const build = await compilePreparedBenchmark({ files, entry: "main.mjs" }, { target });
  if (!build.ok) throw new Error(build.error);
  expect(printedBy(build.binary)).toBe(printedByNode(files));
}

const ORDER = `
const unused = setTimeout(() => console.log("cleared"), 30); clearTimeout(unused); clearTimeout(undefined);
setTimeout(() => console.log("50"), 50);
setTimeout((a, b) => console.log("sum " + (a + b)), 0, 1, 2);
let ticks = 0;
const every = setInterval(() => { console.log("tick " + ++ticks); if (ticks === 2) clearInterval(every); }, 40);
Promise.resolve().then(() => console.log("job"));
console.log("main " + typeof setTimeout);`;

it.each(["standalone", "linear"] as const)(
  "runs timers after the jobs, in the order of their deadlines: %s",
  (target) => printsAsNode({ "main.mjs": ORDER }, target),
  240_000,
);

it("settles a promise that setTimeout resolves, in a function, at the top level and in an imported module", async () => {
  await printsAsNode(
    {
      "wait.mjs": `export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));`,
      "main.mjs": `import { wait } from "./wait.mjs";
async function main() { await wait(40); console.log("waited"); return "done"; }
main().then((end) => console.log("main " + end));
const five = await new Promise((resolve) => { setTimeout(() => resolve(5), 10); });
console.log("top level " + five);`,
    },
    "standalone",
  );
}, 240_000);

it("ends when no timer keeps the program running, and restarts a refreshed one", async () => {
  await printsAsNode(
    {
      "main.mjs": `setTimeout(() => console.log("never"), 200).unref();
setTimeout(() => console.log("while others run"), 20).unref();
const late = setTimeout(() => console.log("refreshed"), 60);
setTimeout(() => { console.log("40 " + late.hasRef()); late.refresh(); }, 40);
setTimeout(() => console.log("80"), 80);`,
    },
    "standalone",
  );
}, 240_000);

it("gives a callback its timer, waits once for a refreshed interval, and leaves a cleared timer cleared", async () => {
  await printsAsNode(
    {
      "main.mjs": `let count = 0;
const every = setInterval(() => { count++; if (count === 1) every.refresh(); }, 40);
setTimeout(() => { clearInterval(every); console.log("count " + count); }, 220);
setInterval(function () { console.log("own " + typeof this); clearInterval(this); }, 10);
const cleared = setTimeout(() => console.log("never"), 20);
clearTimeout(cleared); cleared.refresh();
let again = 2;
setTimeout(function () { console.log("again " + again); if (again-- > 0) this.refresh(); }, 30);`,
    },
    "standalone",
  );
}, 240_000);

it("waits for an unawaited timer again once another keeps the program running, and calls no replaced built-in", async () => {
  await printsAsNode(
    {
      "main.mjs": `Function.prototype.apply = Reflect.apply = Date.now = Atomics.notify =
  () => console.log("replaced");
setTimeout(Object.assign(() => console.log("own call"), { call() {}, apply() {} }), 50);
const back = setTimeout(() => console.log("back"), 40).unref();
const often = setInterval(() => console.log("often"), 25); often.unref();
setTimeout(() => console.log("60"), 60);
setTimeout(() => { console.log("first"); back.ref(); }, 10).unref().ref();`,
    },
    "standalone",
  );
}, 240_000);

it.each(["standalone", "linear"] as const)(
  "(#10682) an unawaited immediate has its turn as soon as something keeps the program running: %s",
  (target) =>
    printsAsNode(
      {
        "main.mjs": `let rounds = 0;
const round = () => {
  if (++rounds > 3) return;
  setImmediate(() => console.log("unawaited " + rounds)).unref();
  setImmediate(() => { console.log("awaited " + rounds); round(); });
};
round();`,
      },
      target,
    ),
  240_000,
);
