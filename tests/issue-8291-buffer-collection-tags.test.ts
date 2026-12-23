// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("reads collection and buffer tags as configurable properties with the original receiver", async () => {
  await agreesWithNode(
    `
var key = Symbol.toStringTag, out = "", calls = 0;
function tag(v) { return Object.prototype.toString.call(v); }
function check(p, obj) {
  var d = Object.getOwnPropertyDescriptor(p, key);
  out += d.value + d.writable + d.enumerable + d.configurable + tag(p) + tag(obj);
  delete p[key];
  out += tag(p) + tag(obj);
  Object.defineProperty(p, key, { configurable: true, get: function () {
    calls++; return this === obj ? "custom" : 42;
  } });
  out += tag(p) + tag(obj) + calls;
}
check(Map.prototype, new Map());
check(ArrayBuffer.prototype, new ArrayBuffer(4));
out += Set.prototype[key] + WeakMap.prototype[key] + WeakSet.prototype[key] + DataView.prototype[key];`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);
