// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, expect, afterEach, vi } from "vitest";
import { runPrepared, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "checks a present name once per resolution, skipping missing names and primitive masks",
  () =>
    agreesWithNode(
      `
var x = "outer", out = "", calls = 0, mask = { x: true };
var env = { x: "inner" };
Object.defineProperty(env, Symbol.unscopables, { get: function () { calls++; return mask; } });
with (env) {
  out += x;
  mask.x = false;
  out += x;
  mask = "ignore";
  out += x;
  out += typeof absent;
}
out += calls;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it("does not resolve a deleted binding again and preserves the strictness of captured references", async () => {
  // Node 25.9.0 omits the strict write error here. Follow Test262
  // set-mutable-binding-binding-deleted-in-get-unscopables-strict-mode.js.
  const source = `
var x = 7, out = "", env = { x: 1 };
Object.defineProperty(env, Symbol.unscopables, { get: function () { delete env.x; return null; } });
with (env) { out += x; }
env.x = 2;
with (env) { x = 4; }
out += env.x;
with (env) {
  (function () { "use strict"; try { x = 5; } catch (e) { out += e.name; } })();
}
out += x;
`;
  const run = (expected: string) =>
    runPrepared(source + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;", runnerOptions());
  expect(await run("undefined4ReferenceError7")).toBe("returned");
  expect(await run("undefined47")).toBe("threw");
}, 180000);
