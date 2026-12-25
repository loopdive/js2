// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9327 — `__js2wasm_track_rejections`, the realm's HostPromiseRejectionTracker (§27.2.1.9): a watcher hears of each
// promise that is rejected while nothing handles it, and of each later reaction to a rejected one. The expected strings
// are written out: Node has no such global.
import { afterEach, expect, it } from "vitest";
import { agreesWithNode, printedWithoutAborts, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
const answers = (body: string, expected: string) => agreesWithNode(body, true, runnerOptions(), () => expected);

/** `seen` gets the name of a promise in `names` with "-" when it is rejected unhandled and "+" when it is reacted to. */
const WATCH = `
var names = new Map(), seen = [];
__js2wasm_track_rejections(function (promise, handled) {
  seen.push((names.get(promise) || "?") + (handled ? "+" : "-"));
});
var rejected;
function make(name) {
  var promise = new Promise(function (_, reject) { rejected = reject; });
  names.set(promise, name);
  return promise;
}
`;

it(
  "tells of a rejection that nothing handles, and of its later handling",
  async () =>
    answers(
      `${WATCH}
make("a"); rejected(1);
var b = make("b"); b.catch(function () {}); rejected(2);
var c = make("c"); rejected(3); c.catch(function () {});
make("d").then(function () {}).catch(function () {}); rejected(4);
var out = seen.join() + "/" + typeof __js2wasm_track_rejections(function () { seen.push("other"); });
make("e"); rejected(5);
out += "/" + seen.join();`,
      "a-,c-,c+/undefined/a-,c-,c+,other",
    ),
  SLOW,
);

it(
  "tells of the promises that `then`, `Promise.reject` and async functions reject",
  async () =>
    expect(
      await printedWithoutAborts(
        `__js2wasm_track_rejections(function (promise, handled) {
  console.log(__js2wasm_slot(promise, "promiseResult") + (handled ? "+" : "-"));
});
new Promise(function (_, reject) { reject(1); }).then(function () {});
Promise.reject(2);
Promise.resolve().then(function () { throw 3; });
(async function () { throw 4; })();
(async function () { try { await Promise.reject(5); } catch (e) {} })();
console.log("jobs");`,
        runnerOptions(),
      ),
    ).toEqual(["1-", "1+", "2-", "4-", "5-", "5+", "jobs", "1-", "3-"]),
  SLOW,
);

it("does nothing in a program without promises, and calls nothing before a watcher is set", async () => {
  await answers("var out = String(__js2wasm_track_rejections(function () {}));", "undefined");
  await answers(
    `Promise.reject(1);
var seen = 0; __js2wasm_track_rejections(function () { seen++; }); Promise.reject(2);
var out = String(seen);`,
    "1",
  );
});
