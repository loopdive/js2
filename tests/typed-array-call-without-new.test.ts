// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("rejects numeric TypedArray calls by identity after evaluating arguments", async () => {
  await agreesWithNode(
    `
var log = "";
function arg() { log += "a"; return {get length() { log += "x"; return 2; }}; }
function check(C) {
  try { C(arg()); } catch (e) {log += e.constructor === TypeError;}
  try { C.call({}, 3); } catch (e) {log += e.constructor === TypeError;}
  log += new C(2).length;
}
var constructors = [Int8Array, Uint8ClampedArray, Float64Array];
for (var i = 0; i < constructors.length; i++) check(constructors[i]);
function other(x) { return x + 1; }
var out = log + "|" + other(3);`,
    true,
    runnerOptions(),
  );
}, 180000);
