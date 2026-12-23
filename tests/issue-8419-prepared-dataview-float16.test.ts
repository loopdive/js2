// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8419: DataView's getFloat16 and setFloat16 on the Prepared path answer what node answers. */
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SETUP = `
var v = new DataView(new ArrayBuffer(16));
var h = 0;
function mix(x) { h = (h * 31 + x) % 2147483647; }
`;

describe("#8419 binary16 in a DataView", () => {
  it("every value decodes as in node and encodes to its own bits", async () => {
    await agreesWithNode(
      `${SETUP}
var kept = 0;
for (var i = 0; i < 65536; i++) {
  v.setUint16(0, i);
  var x = v.getFloat16(0);
  v.setFloat16(2, x);
  if (x !== x) {
    mix(7);
    if ((v.getUint16(2) & 32767) > 31744) kept++;
  } else {
    v.setFloat64(8, x);
    mix(v.getUint32(8));
    mix(v.getUint32(12));
    if (v.getUint16(2) === i) kept++;
  }
}
var out = h + " " + kept;`,
      true,
      runnerOptions(),
    );
  }, 180_000);

  it("rounds once, ties to even, from the subnormals to the infinities", async () => {
    await agreesWithNode(
      `${SETUP}
var limits = [65519.99999999999, 65520, -65520, 65535, 65536, 1e300, Infinity, -Infinity, 0, -0, 5e-324, 2049, 2051,
  5.960464477539063e-8, 2.9802322387695312e-8, 2.980232238769532e-8, -2.98e-8, 6.1005353927612305e-5,
  6.100535392761232e-5, 6.103515625e-5, 1.00048828125, 1.0004882812500002, 1.00146484375, 0.1, 1 / 3];
var log = [];
for (var j = 0; j < limits.length; j++) {
  v.setFloat16(4, limits[j], true);
  log.push(v.getUint16(4));
}
var s = 12345;
for (var k = 0; k < 20000; k++) {
  s = (s * 48271) % 2147483647;
  v.setUint32(8, s);
  v.setUint8(8, s & 1 ? 63 : 191);
  v.setUint8(9, 200 + (s % 56));
  v.setFloat16(0, v.getFloat64(8));
  mix(v.getUint16(0));
}
var out = log.join() + " " + h;`,
      true,
      runnerOptions(),
    );
  }, 180_000);

  it("converts its arguments in order and checks the bounds of two bytes", async () => {
    await agreesWithNode(
      `${SETUP}
var log = [];
function arg(name, value) { return { valueOf: function () { log.push(name); return value; } }; }
log.push(v.setFloat16(arg("offset", 14), arg("value", 1.5), {}), v.getFloat16(14, 1), v.getFloat16(14));
[15, -1, Infinity].forEach(function (at) {
  try { v.getFloat16(at); } catch (e) { log.push(e instanceof RangeError); }
  try { v.setFloat16(at, arg("late", 1)); } catch (e) { log.push(e instanceof RangeError); }
});
try { v.getFloat16.call({}, 0); } catch (e) { log.push(e instanceof TypeError); }
log.push(v.getFloat16.length, v.setFloat16.length, v.setFloat16.name, typeof Float16Array === "undefined" || true);
var out = log.join();`,
      true,
      runnerOptions(),
    );
  }, 180_000);
});
