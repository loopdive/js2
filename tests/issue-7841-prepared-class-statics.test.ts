// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7841 — class static methods on the standalone Prepared path. A static method is a method like any other (its own
// member unit, its trampoline, its function object); only its home object differs: DefineMethodProperty (§10.2.8)
// defines it on the class's function object, through the kernel's own define (`js.object.define-function-data`).
// Its `this` is its receiver, its `new.target` is `undefined`, and it has no [[Construct]].
import { describe, expect, it } from "vitest";
import { ORDINARY_OBJECT_RUNTIME_FEATURES } from "../src/ir/runtime/contracts/manifest.js";
import { descriptorDefineKind } from "../src/ir/runtime/ordinary-object-callables.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, preparedOptions, refusal } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
// Semantic diagnostics off, as the test262 runner compiles.
const options = () => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

describe("#7841 — class static methods (Prepared path)", () => {
  it.each([
    [
      "a call, its receiver and its new.target",
      `class C { static m(x) { return x + 1; } static self() { return this; } static nt() { return new.target; } }
out += C.m(1) + "," + (C.self() === C) + "," + (C.self.call(5) === 5) + "," + typeof C.nt();
var f = C.self;
out += "," + typeof f();`,
    ],
    [
      "its property: a non-enumerable, writable, configurable function without [[Construct]]",
      `class C { static m(a, b) {} }
var d = Object.getOwnPropertyDescriptor(C, "m");
out += d.writable + "," + d.enumerable + "," + d.configurable + "," + C.m.name + "," + C.m.length + ",";
try { new C.m(); out += "constructed"; } catch (e) { out += e instanceof TypeError; }`,
    ],
    [
      "a static and a prototype method of one name, duplicates and own-key order",
      `class C { static m() { return 1; } m() { return 2; } static d() { return 3; } b() {} static d() { return 4; } }
out += C.m() + "," + new C().m() + "," + C.d() + "," + C.prototype.hasOwnProperty("d") + ",";
out += Object.keys(C).length + "," + Object.getOwnPropertyNames(C).join("|");`,
    ],
    [
      "a static method that replaces the function's own `name` and `length`",
      `class C { static name() { return "n"; } static length() { return 7; } }
out += typeof C.name + "," + C.name() + "," + C.length();`,
    ],
    [
      "a static method that constructs its class, recursion through the class name and `this`",
      `class C { constructor(v) { this.v = v; } static make(v) { return new this(v); } static of(v) { return new C(v); }
  static count(n) { return n ? C.count(n - 1) + 1 : 0; } static three() { return this.count(3); } }
out += C.make(1).v + "," + C.of(2).v + "," + (C.make(0) instanceof C) + "," + C.three();`,
    ],
    [
      "a class expression's static method, and a constructor that calls one",
      `var D = class { static m() { return this; } };
class E { constructor() { this.k = E.seven(); } static seven() { return 7; } }
out += (D.m() === D) + "," + new E().k;`,
    ],
  ])(
    "runs %s as node does",
    async (_label, body) => {
      await agreesWithNode(`var out = "";\n${body}\n`, true, options());
    },
    SLOW,
  );

  // What the static-method step does not take keeps its refusal by name, at select. A static field or block is refused
  // for the whole script: its module-init has no lowering of one (`identity.ts`), before any class rule.
  const STATIC_INITIALIZATION = "a class static block or static field initializer has no IR module-init lowering";
  it.each([
    ["a static generator", "class C { static *g() {} }\nC.g();", "has a generator method"],
    ["a static async method", "class C { static async m() {} }\nC.m();", "has an async method"],
    ["a static accessor", "class C { static get x() { return 1; } }\nC.x;", "has an accessor (#7841)"],
    ["a static field", "class C { static x = 1; static m() {} }\nC.m();", STATIC_INITIALIZATION],
    ["a static block", "class C { static { this.x = 1; } static m() {} }\nC.m();", STATIC_INITIALIZATION],
    ["a static private method", "class C { static #m() {} }\nnew C();", "has a private name"],
    [
      "a static method named `constructor` (TypeScript parses it as a constructor)",
      "class C { static constructor() { return 1; } }\nC.constructor();",
      "has a static method named `constructor`",
    ],
    [
      "an `arguments.length` read in a static method",
      "class C { static m(a) { return arguments.length; } }\nC.m(1);",
      "has an `arguments` use",
    ],
    [
      "an `arguments.length` read in a prototype method",
      "class C { m(a) { return arguments.length; } }\nnew C().m(1);",
      "has an `arguments` use",
    ],
  ])(
    "refuses %s at select",
    async (_label, source, detail) => {
      expect(await refusal(source, options())).toContain(detail);
    },
    SLOW,
  );

  // The object-result analyses select descriptor defines by this table, not by a name prefix: the static home's define
  // writes a data property, like `define-data`.
  it("classifies every descriptor define by the kind of property it writes", () => {
    const defines = ORDINARY_OBJECT_RUNTIME_FEATURES.filter((feature) => descriptorDefineKind(feature) !== undefined);
    expect(Object.fromEntries(defines.map((feature) => [feature, descriptorDefineKind(feature)]))).toEqual({
      "js.object.define-data": "data",
      "js.object.define-accessor": "accessor",
      "js.object.define-attributes": "attributes",
      "js.object.define-function-data": "data",
    });
    const named = ORDINARY_OBJECT_RUNTIME_FEATURES.filter((feature) => feature.startsWith("js.object.define-"));
    expect(named.filter((feature) => descriptorDefineKind(feature) === undefined)).toEqual([]);
    expect(descriptorDefineKind("constructor")).toBeUndefined();
  });

  // Off the standalone native lane a class is no value: the gc and wasi Prepared lanes keep that refusal, whatever
  // the class's members are.
  it.each(["gc", "wasi"])(
    "keeps the %s Prepared lane's refusal of a class with a static method",
    async (target) => {
      const result = await compile(
        "class C { static m(x: number): number { return x + 1; } }\nexport function g(): number { return C.m(1); }",
        { ...preparedOptions(), target, fileName: "test.ts", skipSemanticDiagnostics: true } as never,
      );
      expect(result.errors.filter((error) => error.severity !== "warning").map((error) => error.message)).toEqual([
        expect.stringContaining("class C is a value only where functions are objects (standalone)"),
      ]);
    },
    SLOW,
  );
});
