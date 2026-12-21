// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("accepts a shorter nested array and keeps an explicit undefined in an object argument", async () => {
  await agreesWithNode(
    `function unpack({ w: [x, y, z] = [4, 5, 6] }) { return "" + x + ":" + y + ":" + z; }
var out = unpack({ w: [7, undefined, ] }) + "/" + unpack({});`,
    true,
    runnerOptions(),
  );
}, 120000);

it("distinguishes supplied falsy values from missing properties on generator entry", async () => {
  await agreesWithNode(
    `var count = 0;
function fallback() { count++; }
function* read({ a = fallback(), b = fallback(), c = fallback(), d = fallback() }) {
  yield "" + a + ":" + b + ":" + c + ":" + d;
}
var out = read({a: null, b: false, c: 0}).next().value + "/" + count;`,
    true,
    runnerOptions(),
  );
}, 120000);
