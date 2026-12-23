// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8644) Object.getOwnPropertySymbols on the Prepared path, against node.
import { afterAll, describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

/** Each program compiles twice, with a realm. */
const SLOW = 120_000;

const PRELUDE = `var out = ""; function add(value) { out += value + "|"; }
  var s = Symbol("s"), t = Symbol(), symbols = Object.getOwnPropertySymbols;`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "an object's Symbol keys in order, not enumerable ones included": `
    var o = { x: 1 }; o[s] = 1; Object.defineProperty(o, t, { value: 2 });
    var r = Object.getOwnPropertySymbols(o);
    add(r.length); add(r[0] === s); add(r[1] === t); add(Array.isArray(r));
    delete o[s]; o[s] = 3; r = Object.getOwnPropertySymbols(o); add(r[0] === t); add(r[1] === s);`,
  "primitives, undefined and null": `
    add(Object.getOwnPropertySymbols("ab").length); add(Object.getOwnPropertySymbols(1).length);
    add(Object.getOwnPropertySymbols(true).length); add(Object.getOwnPropertySymbols(s).length);
    [undefined, null].forEach(function (value) { try { Object.getOwnPropertySymbols(value); } catch (e) { add(e.name); } });`,
  "a call through a value": `
    var o = {}; o[s] = 1;
    add(symbols(o)[0] === s); add(symbols.call(null, o).length); add(symbols.length); add(symbols.name);`,
  "functions, classes, instances and arguments objects": `
    function f() { return arguments; }
    f[s] = 1; add(symbols(f)[0] === s); add(symbols(f(1))[0] === Symbol.iterator);
    class C { static [s]() {} [t]() {} }
    var c = new C(), u = Symbol(); c[u] = f;
    add(symbols(C)[0] === s); add(symbols(C.prototype)[0] === t); add(symbols(c)[0] === u);`,
  "a built-in the realm holds whole": `
    add(Object.getOwnPropertySymbols(Object).length); add(symbols(Object).length);`,
  "arrays, typed arrays and wrappers": `
    var bytes = new Uint8Array(2); add(symbols(bytes).length); bytes[s] = 1; add(symbols(bytes)[0] === s);
    [[1, 2], new String("abc"), new Map(), /x/, new Date(0), new Error("e")]
      .forEach(function (value) { add(symbols(value).length); });`,
};

describe("#8644 Object.getOwnPropertySymbols on the Prepared path", () => {
  for (const [name, source] of Object.entries(PROGRAMS)) {
    it(
      `agrees with node: ${name}`,
      async () => {
        await agreesWithNode(PRELUDE + source, true, runnerOptions());
      },
      SLOW,
    );
  }

  for (const [name, source] of Object.entries({
    "a built-in the realm holds in part": `Object.getOwnPropertySymbols(Array.prototype);`,
    // (#8644) The list was empty: the elements are no stored keys.
    "Reflect.ownKeys of a typed array": `Reflect.ownKeys(new Uint8Array(2));`,
  })) {
    it(
      `aborts at ${name}`,
      async () => {
        await abortsAtRunTime(source, runnerOptions());
      },
      SLOW,
    );
  }
});
