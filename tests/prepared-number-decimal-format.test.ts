// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("rounds exact binary values and uses the rounded exponent for significant digits", async () => {
  await agreesWithNode(
    `
      var out = (1.45).toFixed(1) + ":" + (0.615).toFixed(2) + ":" + (2.5).toFixed(0);
      out += ":" + (1000000000000000128).toFixed(0) + ":" + (-0.00001).toFixed(2);
      out += ":" + (-0).toFixed(2) + ":" + (1e21).toFixed(100) + ":" + (1.005).toFixed(100);
      out += ":" + (9.999).toPrecision(3) + ":" + (1.45).toPrecision(2);
      out += ":" + (9.99e-7).toPrecision(2) + ":" + (1e-7).toPrecision(8);
      out += ":" + (5e-324).toPrecision(100) + ":" + (1.7976931348623157e308).toPrecision(100);
    `,
    true,
    runnerOptions(),
  );
}, 180_000);

it("checks NumberData before coercion and applies the two range-check orders", async () => {
  await agreesWithNode(
    `
      var fixed = Number.prototype.toFixed, precision = Number.prototype.toPrecision;
      var trace = { value: "" };
      var count = { valueOf: function () { trace.value += "c"; return 101; } };
      var out = "";
      try { fixed.call({ valueOf: function () { trace.value += "v"; return 1; } }, count); }
      catch (e) { out += (e instanceof TypeError) + ":" + trace.value; }
      try { Number.NaN.toFixed(count); } catch (e) { out += ":" + (e instanceof RangeError); }
      out += ":" + Number.NaN.toPrecision(count) + ":" + trace.value;
      try { (42).toPrecision("no number"); } catch (e) { out += ":" + (e instanceof RangeError); }
      out += ":" + (42).toFixed("no number") + ":" + (42).toPrecision(undefined);
      out += ":" + fixed.call(new Number(1.45), 1) + ":" + precision.call(Number.prototype);
    `,
    true,
    runnerOptions(),
  );
}, 180_000);

it("dispatches the previously read Number method after an argument replaces the property", async () => {
  await agreesWithNode(
    `
      var fixed = Number.prototype.toFixed;
      var digits = function () {
        Number.prototype.toFixed = function (x) { return "new" + x; };
        return 1;
      };
      var out = (1.45).toFixed(digits()) + ":" + (4).toFixed(2) + ":" + fixed.call(1.45, 1);
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);
