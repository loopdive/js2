// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8651) Object.getOwnPropertyDescriptors on the Prepared path, against node.
import { afterAll, describe, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

/** Each program compiles twice, with a realm. */
const SLOW = 120_000;

const ADD = `var out = ""; function add(value) { out += value + "|"; }`;
const PRELUDE = `${ADD}
  function show(d) {
    Object.keys(d).forEach(function (key) {
      add(key + ":" + d[key].value + d[key].writable + d[key].enumerable + d[key].configurable);
    });
  }`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "data and accessor properties, Symbols included": `
    var s = Symbol(), o = { a: 1, get b() { return 2; } };
    o[s] = 3; Object.defineProperty(o, "c", { value: 4 });
    var d = Object.getOwnPropertyDescriptors(o);
    show(d); add(typeof d.b.get); add(d.b.set); add(d[s].value); add(Reflect.ownKeys(d).length);`,
  "the answer is an ordinary object with plain data properties": `
    Object.defineProperty(Object.prototype, "z", { set: function () { add("called"); }, configurable: true });
    var d = Object.getOwnPropertyDescriptors({ x: 1 }), e = Object.getOwnPropertyDescriptor(d, "x");
    add(Object.getPrototypeOf(d) === Object.prototype); add(e.writable); add(e.enumerable); add(e.configurable);
    show(Object.getOwnPropertyDescriptors(Object.defineProperty({}, "z", { value: 1 })));`,
  "an inherited property is left out, and keys keep their order": `
    var o = Object.create({ p: 1 }); o.b = 1; o[2] = 1; o.a = 1; o[1] = 1; delete o.b; o.b = 1;
    show(Object.getOwnPropertyDescriptors(o));`,
  primitives: `
    show(Object.getOwnPropertyDescriptors(Object("ab"))); show(Object.getOwnPropertyDescriptors(1));
    show(Object.getOwnPropertyDescriptors(true)); show(Object.getOwnPropertyDescriptors(Symbol()));
    [undefined, null].forEach(function (value) { try { Object.getOwnPropertyDescriptors(value); } catch (e) { add(e.name); } });`,
  "arrays, classes and arguments objects": `
    function f() { return arguments; }
    class C { static m() {} static get z() { return 1; } n() {} }
    show(Object.getOwnPropertyDescriptors([5, 6]));
    add(Object.keys(Object.getOwnPropertyDescriptors(f(7))).join()); add(Object.getOwnPropertyDescriptors(f(7))[0].value);
    add(Object.keys(Object.getOwnPropertyDescriptors(C)).sort().join());
    add(Object.keys(Object.getOwnPropertyDescriptors(C.prototype)).join());`,
  "a call through a value, and a copy by Object.create": `
    var all = Object.getOwnPropertyDescriptors;
    add(all.name + all.length); show(all({ q: 1 }));
    var copy = Object.create({}, all(Object.defineProperty({}, "x", { value: 1 })));
    add(copy.x); add(Object.keys(copy).length);`,
  // The static alone makes the realm hold every own key (`listsOwnKeys`), as Reflect.ownKeys does.
  "a strict function, whose restricted keys Function.prototype holds, and built-in prototypes": `
    function f(a) { "use strict"; }
    var d = Object.getOwnPropertyDescriptors(f), p = Object.getOwnPropertyDescriptors(Function.prototype);
    var root = Object.getOwnPropertyDescriptors(Object.prototype), a = Object.getOwnPropertyDescriptors(Array.prototype);
    add(Object.keys(d).sort().join()); add("caller" in d); add("arguments" in d);
    add(Object.keys(p).sort().join()); add(typeof p.caller.get); add(typeof p.arguments.set);
    add(Object.keys(root).sort().join()); add(typeof root.toString.value); add(root.toString.enumerable);
    add(typeof a.push.value); add(typeof a[Symbol.iterator].value);`,
};

describe("#8651 Object.getOwnPropertyDescriptors on the Prepared path", () => {
  for (const [name, source] of Object.entries(PROGRAMS)) {
    it(
      `agrees with node: ${name}`,
      async () => {
        await agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut);
      },
      SLOW,
    );
  }

  // Without `show`: a program with computed reads holds no String object for a literal (#8399).
  it(
    "agrees with node: a string",
    async () => {
      const source = `${ADD}
        var d = Object.getOwnPropertyDescriptors("ab");
        add(Object.keys(d).join()); add(d[1].value); add(d[1].writable); add(d[1].enumerable); add(d[1].configurable);
        add(d.length.value); add(d.length.enumerable);`;
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it.each(["new Proxy({}, {})", "new Uint8Array(2)"])("aborts at %s", async (object) => {
    await abortsAtRunTime(`Object.getOwnPropertyDescriptors(${object});`, runnerOptions());
  });

  // Its traps are program code: a Proxy may not be answered as if it were its target.
  it("aborts at a Proxy with traps", async () => {
    await abortsAtRunTime(
      `var handler = {
        ownKeys: function () { return ["a"]; },
        getOwnPropertyDescriptor: function (target, key) { return Object.getOwnPropertyDescriptor(target, key); },
      };
      Object.getOwnPropertyDescriptors(new Proxy({ a: 1 }, handler));`,
      runnerOptions(),
      "call of a Proxy",
    );
  });
});
