// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("continues TypedArray primitive conversion after a live symbol miss", async () => {
  await agreesWithNode(
    `
var proto = Object.getPrototypeOf(Int8Array.prototype);
var key = Symbol.toPrimitive;
var events = "";
function check(TA) {
  var a = new TA([1, 2, 3, 4]);
  a.set(new Float32Array([42, 43]), 1);
  var text = "result: " + a;
  Object.defineProperty(proto, key, {
    configurable: true,
    get: function () {
      events += this === a ? "g" : "?";
      return function (hint) { return hint + (this === a); };
    }
  });
  text += "|" + a;
  Object.defineProperty(proto, key, { configurable: true, get: function () { throw 17; } });
  try { text += "|" + a; } catch (e) { events += e; }
  delete proto[key];
  return text + "|" + a;
}
var out = check(Int8Array) + "|" + events;`,
    true,
    runnerOptions(),
  );
}, 180_000);
