// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8741) A buffer longer than the realm allocates is a RangeError the program can catch, not the engine's trap. node
// allocates these lengths itself, so the program checks its own answer.
import { afterEach, expect, it } from "vitest";
import { runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

it("throws the RangeError for a length just below 2^30", { timeout: 300_000 }, async () => {
  const source = `
var makes = [
  function (n) { return new ArrayBuffer(n); },
  function (n) { return new SharedArrayBuffer(n); },
  function (n) { return new ArrayBuffer(1).transfer(n); },
  function (n) { return new ArrayBuffer(1, { maxByteLength: n }); },
  function (n) { return new Uint8Array(n); },
  function (n) { return new Float64Array((n + 1) / 8); }
];
for (var i = 0; i < makes.length; i++) {
  var name = "";
  try { makes[i](1073741823); } catch (e) { name = e.name; }
  if (name !== "RangeError") throw i;
}`;
  expect(await runPrepared(source, runnerOptions())).toBe("returned");
});
