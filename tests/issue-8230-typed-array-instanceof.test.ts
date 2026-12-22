// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("follows inherited hasInstance after a TypedArray constructor miss and observes live getters", async () => {
  await agreesWithNode(
    `var a = new Int8Array(2), shared = Object.getPrototypeOf(Int8Array);
var k = Symbol.hasInstance, calls = 0;
var out = [a instanceof Int8Array, a instanceof Uint16Array].join(",");
Object.defineProperty(shared, k, {configurable:true,get:function(){ calls++; return null; }});
out += "|" + (a instanceof Int8Array) + "|" + calls;
delete shared[k];
out += "|" + (a instanceof Int8Array) + "|" + calls;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
