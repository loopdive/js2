// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9228 — Iterator.from, Iterator.concat and flatMap read a proxy by its traps on the Prepared path.
import { expect, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";
import { parseMeta } from "./test262-runner.js";

const SLOW = { timeout: 60_000 };
/** `seen(target)`: a proxy whose `get` trap logs the key. */
const SEEN = `var log = [];
function seen(target) {
  return new Proxy(target, { get: function (t, k, r) { log.push(String(k)); return Reflect.get(t, k, r); } });
}
`;

it("wraps a proxy without an @@iterator, and forwards `return` to it", SLOW, () =>
  agreesWithNode(
    `${SEEN}var done = { value: 5, done: true };
var wrapper = Iterator.from(seen({ return() { return done; } }));
log.push("made"); var same = wrapper.return() === done;
var out = log.join() + same;`,
    false,
    runnerOptions(),
  ),
);

it("answers a proxy of an iterator itself, whose chain it walks through the proxy", SLOW, () =>
  agreesWithNode(
    `${SEEN}var proxy = seen({ __proto__: Iterator.prototype, next() { return { done: true }; }, [Symbol.iterator]: null });
var out = (Iterator.from(proxy) === proxy) + log.join();`,
    false,
    runnerOptions(),
  ),
);

it("iterates proxies in from and flatMap", SLOW, () =>
  agreesWithNode(
    `${SEEN}var out = [Iterator.from(seen([1, 2])).toArray(), [0].values().flatMap(() => seen([3])).toArray()].join(";") + log.join();`,
    false,
    runnerOptions(),
  ),
);

it("iterates a proxy in concat", SLOW, () =>
  agreesWithNode(
    `${SEEN}var out = Array.from(Iterator.concat(seen([4]), [5])).join() + "," + log.join();`,
    false,
    runnerOptions(),
    // A supported Node may lack Iterator.concat.
    () => "4,5,Symbol(Symbol.iterator),length,0,length",
  ),
);

it("assembles its own Iterator only for a pipeline without one", () => {
  const source = "/*---\nfeatures: [iterator-helpers]\n---*/\nIterator.from([]);";
  const assembled = (realm?: { hasIterator: boolean }) =>
    assembleOriginalHarness(source, parseMeta(source), realm).primary.source;
  expect(assembled({ hasIterator: true })).not.toMatch(/function Iterator\b/);
  expect(assembled()).toMatch(/function Iterator\b/);
});
