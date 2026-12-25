// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9225) An agent whose [[CanBlock]] is false on the Prepared path, which the harness assembly makes for the test262
// flag `CanBlockIsFalse`. Node's main thread may always block, so the answers are the specification's (§25.4.3.14).
import { expect, it } from "vitest";
import { printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";

const BODY = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + fn() + ";"; } catch (e) { out += name + "!" + e.name + ";"; }
}
var shared = new Int32Array(new SharedArrayBuffer(16));
note("equal", function () { return Atomics.wait(shared, 0, 0, 0); });
note("not equal", function () { return Atomics.wait(shared, 0, 1, 0); });
note("index", function () { return Atomics.wait(shared, 9, 0, 0); });
note("timeout", function () { return Atomics.wait(shared, 0, 0, { valueOf() { throw new RangeError(); } }); });
note("bigint", function () { return Atomics.wait(new BigInt64Array(new SharedArrayBuffer(16)), 0, 0n, 0); });
note("async", function () { return Atomics.waitAsync(shared, 0, 0, 0).value; });
note("notify", function () { return Atomics.notify(shared, 0); });
console.log(out);`;
const AFTER_WAIT = "index!RangeError;timeout!RangeError;";
const REST = "async=timed-out;notify=0;";

it.each([
  [["CanBlockIsFalse"], `equal!TypeError;not equal!TypeError;${AFTER_WAIT}bigint!TypeError;${REST}`],
  [["CanBlockIsTrue"], `equal=timed-out;not equal=not-equal;${AFTER_WAIT}bigint=timed-out;${REST}`],
])(
  "Atomics.wait under the flags %s",
  async (flags, printed) => {
    const { source } = assembleOriginalHarness(BODY, { flags }).primary;
    expect(await printedWithoutAborts(source, runnerOptions())).toEqual([printed]);
  },
  600_000,
);
