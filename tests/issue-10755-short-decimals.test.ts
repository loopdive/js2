// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10755: the text of a number, with few decimals and with many, is the one Node writes. */
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const EDGES = `
  var out = "";
  function put(x) { out += String(x) + " " + String(-x) + " " + x.toExponential() + " " + x.toPrecision(4) + ";"; }
  // Around the limits: six and seven decimals, 10^9, 15 to 17 digits, and where the exponent starts.
  [0.1, 0.5, 12.25, 19.99, 0.000001, 0.0000015, 1e-7, 1.5e-7, 1.234567, 1.2345678, 0.1 + 0.2, 1 / 3, 4.35, 1.005,
   999999999.999999, 999999999.9999999, 1000000000.5, 1000000000.000001, 123456789.123456, 123456789.1234567,
   4503599627370495.5, 9007199254740993, 123456789012345680000, 1e20, 1e21, 1.5e21, 1.7976931348623157e308, 5e-324,
   2.2250738585072014e-308, 100.5, 1000.25, 0.00001, 0.000123456789012345].forEach(put);
  for (var e = -323; e < 309; e += 7) { put(Number("1e" + e)); put(Number("1.2345678901234567e" + e)); }
  // Beside a short decimal: the next number up and down has its own text.
  var view = new DataView(new ArrayBuffer(8));
  [0.1, 2.5, 19.99, 0.000001, 123456.789012, 999999999.999999].forEach(function (x) {
    [-2, -1, 1, 2].forEach(function (by) {
      view.setFloat64(0, x); view.setInt32(4, view.getInt32(4) + by); put(view.getFloat64(0));
    });
  });
  var h = 0, seed = 5;
  for (var i = 0; i < 4000; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0;
    var text = String((seed >>> 1) % Math.pow(10, 1 + i % 9) / Math.pow(10, i % 9));
    for (var j = 0; j < text.length; j++) h = (Math.imul(h, 31) + text.charCodeAt(j)) | 0;
  }
  out += h + JSON.stringify([0.5, -1.25, 1e21, -1e-7, NaN, -0, Infinity, 1 / 3]);
`;

it("writes numbers as Node does", () => agreesWithNode(EDGES, true, runnerOptions(), freshRealmOut), 120_000);
