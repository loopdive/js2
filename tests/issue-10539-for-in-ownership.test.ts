// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { buildNumberProgram } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const guardedCopy = `
const own = Object.prototype.hasOwnProperty;
function owns(o, k) { return own.call(o, k); }
function copy(source, dest) {
  for (const k in source) {
    if (owns(dest, k) || !owns(source, k)) continue;
    if (k === "skip") continue;
    dest[k] = source[k];
  }
  return dest;
}`;
const cases = {
  "own hits and inherited misses on an ordinary receiver": `
    const source = Object.create({ inherited: 4, hidden: 5 });
    Object.defineProperty(source, "hidden", { value: 7 });
    source.own = 8;
    const keys = [];
    for (const k in source) keys.push(k);
    const clone = copy(source,{});
    return keys.join() + [clone.inherited, clone.hidden, clone.own];`,
  "destination and source checks precede the read": `
    const out = [];
    const source = { get a() { out.push("get"); delete this.b; return this.c; }, b: 2, c: 3 };
    const dest = new Proxy({}, {
      getOwnPropertyDescriptor(t,k) {
        out.push("dest:" + k);
        if (k === "a") source.c = 9;
        return Reflect.getOwnPropertyDescriptor(t,k);
      },
      set(t,k,v) { out.push("set:" + k + v); t[k] = v; return true; }
    });
    const clone = copy(source,dest);
    return out.join() + [clone.a, clone.b, clone.c];`,
  "non-enumerable shadowing and inherited proxy descriptors": `
    const out = [];
    const proto = new Proxy({ inherited: 4, hidden: 5, own: 6 }, {
      getOwnPropertyDescriptor(t,k) { out.push("proto:" + k); return Reflect.getOwnPropertyDescriptor(t,k); },
      has(t,k) { out.push("has:" + k); return k in t; },
      get(t,k) { out.push("get:" + k); return t[k]; }
    });
    const source = Object.create(proto);
    Object.defineProperty(source,"hidden",{ value: 7 });
    Object.defineProperty(source,"own",{ value: 8, enumerable: true });
    const clone = copy(source,{});
    out.push("hidden" in source, source.hidden, "inherited" in source, source.inherited);
    return out.join() + [clone.inherited, clone.hidden, clone.own];`,
  "symbol filtering and string indices from a proxy-owned key list": `
    const out = [], sym = Symbol("q");
    const source = new Proxy({ 2: 7, b: 6, [sym]: 9 }, {
      ownKeys(t) { return [sym, "b", "2"]; },
      getOwnPropertyDescriptor(t,k) { out.push(typeof k, k); return Reflect.getOwnPropertyDescriptor(t,k); },
      get(t,k) { out.push("get", k); return t[k]; }
    });
    const clone = copy(source,{});
    return out.join() + [clone[2], clone.b, clone[sym]];`,
  "a replaced ownership check changes the current value": `
    const source = { a: 2, b: 3, skip: 8, 1: 5 };
    own.call = function(o,k) {
      if (o === source) source[k] = 9;
      return Object.hasOwn(o,k);
    };
    const clone = copy(source,{ b: 7 });
    delete own.call;
    return [clone.a, clone.b, clone.skip, clone[1]].join();`,
};
const source = textProgram(guardedCopy, Object.values(cases));
const expected = expectedTexts(source, Object.keys(cases).length);

describe.each(["linear", "wasmgc"] as const)("proxy-aware for-in (%s)", (backend) => {
  it.each([false, true])(
    "uses string keys and checks enumerability with forced misses %s",
    async (forced) => {
      const { value, run, wat } = await buildNumberProgram(source, backend, false, {
        emitWat: true,
        ...(forced && { forcedMisses: { every: 1, first: 0 } }),
      });
      Object.keys(cases).forEach((name, i) => expect(i ? run() : value, name).toBe(expected[i]));
      const own = watFunctionNames(wat!).findIndex((name) => name.endsWith("js.object.has-own"));
      const visits = watFunction(wat!, "__object_for-in-visits");
      const enumerable = new RegExp(`i32\\.const 1\\s+call ${own}\\b`);
      expect(enumerable.test(visits)).toBe(!forced);
      const calls = watCallTargets(wat!, watFunction(wat!, "copy"));
      expect(calls).not.toContain("__to_primitive_object_string");
      expect(calls).not.toContain("__to_primitive_function_string");
    },
    120_000,
  );
});
