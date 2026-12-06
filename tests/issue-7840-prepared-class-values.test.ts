// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7840 (step 1 of #7838) — on the standalone Prepared path a class is a value: a function object over its
// constructor unit with an ordinary prototype that holds its methods, made at the class statement (or where a class
// expression is evaluated). Methods, constructors and implicit constructors compile through `lowerFunctionAstToIr` and
// run as node runs them. What the step does not take is refused at select, by name: accessors and static members
// (#7841), computed keys, nesting, TDZ reads and the inner name (#7842). (#7844) A call without `new` throws.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as directCalls from "../src/ir/program-source-direct-calls.js";
import { agreesWithNode, preparedOptions, refusal, runPrepared } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
// Semantic diagnostics off, as the test262 runner compiles: a constructor's object result is a TypeScript type error.
const options = () => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

const METHODS = `var out = "";
class C {
  constructor(a, b) { this.a = a; this.b = b; }
  sum() { return this.a + this.b; }
  scaled(k) { return this.sum() * k; }
  none() {}
}
var c = new C(2, 3);
out += c.sum() + "," + c.scaled(2) + "," + typeof c.none() + ",";
out += C.name + C.length + "," + C.prototype.sum.name + C.prototype.scaled.length + ",";
var keys = [];
for (var k in c) keys.push(k);
var methods = [];
for (var p in C.prototype) methods.push(p);
out += keys.join("|") + "," + methods.length + "," + Object.getOwnPropertyDescriptor(C.prototype, "sum").enumerable;
out += "," + (c.sum === new C(0, 0).sum);
`;

describe("#7840 — classes as values on the standalone Prepared path", () => {
  it(
    "runs methods, the constructor and `this` as node does; methods are non-enumerable prototype properties",
    async () => {
      await agreesWithNode(METHODS, true, options());
    },
    SLOW,
  );

  it(
    "makes an implicit constructor, a constructor's object result, and class expressions",
    async () => {
      await agreesWithNode(
        `var out = "";
class E { m() { return 1; } }
var e = new E();
out += e.m() + "," + Object.keys(e).length + "," + E.length + ",";
class F { constructor() { this.x = 1; return { z: 2 }; } }
var f = new F();
out += f.z + "," + f.x + ",";
var D = class { m(v) { return "d" + v; } };
out += new D().m(3) + D.name + ",";
out += new (class { k() { return 7; } })().k() + (class {}).name.length;
`,
        true,
        options(),
      );
    },
    SLOW,
  );

  it(
    "plans no direct call of a class member unit: only its trampoline calls it, through the dispatcher",
    async () => {
      const targets: string[] = [];
      const plan = directCalls.prepareSourceDirectCalls;
      vi.spyOn(directCalls, "prepareSourceDirectCalls").mockImplementation((...args) => {
        const planned = plan(...args);
        for (const row of planned.values())
          if (row.target.binding.kind === "unit") targets.push(row.target.binding.unitId);
        return planned;
      });
      const source = `function helper(v) { return v + 1; }
class C {
  constructor(v) { this.v = helper(v); }
  get1() { return this.v; }
  twice() { return this.get1() + this.get1(); }
}
var c = new C(1);
if (c.twice() !== 4 || C.prototype.twice.call(c) !== 4) throw 1;
if (helper(1) !== 2) throw 2;
`;
      expect(await runPrepared(source, options())).toBe("returned");
      expect(targets.length).toBeGreaterThan(0);
      expect(targets.filter((unitId) => unitId.includes("class-"))).toEqual([]);
    },
    SLOW,
  );

  // (#7844) A class's [[Call]] throws a TypeError (§10.2.1 step 2): its trampoline takes no record of a [[Construct]], so
  // every route that reaches it without `new` throws, and every other use of the value is node's. (`C.valueOf()` and a
  // destructuring at top level meet walls of their own, Function.prototype's properties and the binding-pattern
  // producer, as a function's would.)
  const callWithoutNew = (setup: string, call: string) =>
    `${setup}\nvar out = "returned";\ntry { ${call}; } catch (e) { out = e instanceof TypeError ? "TypeError" : "other"; }`;
  it.each([
    ["a bare call", "class C {}", "C()"],
    ["call", "class C {}", "C.call({})"],
    ["apply", "class C {}", "C.apply({}, [])"],
    ["bind", "class C {}", "C.bind(null)()"],
    ["a comma callee", "class C {}", "(0, C)()"],
    ["a stored value", "class C {}\nvar g = C;", "g()"],
    ["an argument", "class C {}\nfunction f(g) { return g(); }", "f(C)"],
    ["a class expression", "var D = class { m() {} };", "D()"],
    ["a key added to Object.prototype", "Object.prototype.k = function () { return this; };\nclass C {}", "C.k()()"],
    [
      "a getter added to Object.prototype",
      'Object.defineProperty(Object.prototype, "s", { get: function () { return this; } });\nclass C {}',
      "C.s()",
    ],
    ["a `constructor` read", "class C { m() {} }", "new C().constructor()"],
    ["a literal `constructor` key", "class C { m() {} }", 'C.prototype["constructor"]()'],
    ["a reflective read", "class C { m() {} }", 'Object.getOwnPropertyDescriptor(C.prototype, "constructor").value()'],
    ["an explicit constructor", "class C { constructor(a) { this.a = a; } m() {} }", "C(1)"],
  ])(
    "throws a TypeError for %s of a class without `new`, as node does",
    async (_label, setup, call) => {
      await agreesWithNode(callWithoutNew(setup, call), false, options());
    },
    SLOW,
  );

  it(
    "keeps every other use of a class value: a store, a comparison, typeof, `new` through a stored value",
    async () => {
      await agreesWithNode(
        `var out = "";
class C { m() { return 1; } }
var g = C;
out += (g === C) + "," + typeof C + "," + (new g() instanceof C) + "," + (C.prototype.constructor === C) + ",";
out += new g().m() + "," + (new C().constructor === g);
`,
        true,
        options(),
      );
    },
    SLOW,
  );

  it(
    "refuses a nested class expression whose constructor the unit inventory gives no unit",
    async () => {
      expect(await refusal("var D = class { constructor(a) { this.a = a; } };\nnew D(1);")).toContain(
        "has a member the unit inventory gives no unit of its own",
      );
    },
    SLOW,
  );

  // (#7844) #7840's holes, closed: a key built at run time reaches the constructor without `new`, and the TypeError
  // comes before its body runs. Each program throws in node (the TypeError), so `r === 7` never holds.
  it.each([
    ["a computed key on the prototype", "C.prototype[k]();", ""],
    ["a reflective read", "Object.getOwnPropertyDescriptor(C.prototype, k).value();", ""],
    ["a computed key on an instance", "c[k]();", "var c = new C();\n"],
  ])(
    "throws a TypeError through %s before the constructor runs (#7844)",
    async (_label, call, setup) => {
      const source = `var k = "constr" + "uctor";
var made = 0;
class C { constructor() { made += 1; if (made > ${setup ? 1 : 0}) throw 7; } m() {} }
${setup}var r = 0;
try { ${call} } catch (e) { r = e; }
if (r === 7) throw 1;
`;
      expect(() => new Function(source)()).not.toThrow();
      expect(await runPrepared(source, options())).toBe("returned");
    },
    SLOW,
  );

  it.each([
    ["a direct eval", 'class C {}\neval("C()");'],
    ["a Function site", 'class C {}\nvar f = Function("return C");\nf();'],
  ])(
    "refuses a class in a program with %s, whose text may read it",
    async (_label, source) => {
      expect(await refusal(source)).toContain(
        "class C is in a program of more than one source, where another source may read it (#7842)",
      );
    },
    SLOW,
  );

  it.each([
    ["a static method", "class C { static m() {} }\nnew C();", "has a static method (#7841)"],
    [
      "new.target",
      "class C { constructor() { if (new.target === undefined) throw 1; } }\nnew C();",
      "class C reads `new.target` in a member, which needs the new.target protocol (#7844)",
    ],
    [
      "new.target in an arrow",
      "class C { m() { return () => new.target; } }\nnew C();",
      "class C reads `new.target` in a member",
    ],
    ["an accessor", "class C { get x() { return 1; } }\nnew C();", "has an accessor (#7841)"],
    ["a literal computed key", "class C { ['m']() {} }\nnew C();", "has a computed key (#7842)"],
    ["a generator method", "class C { *g() {} }\nnew C();", "has a generator method"],
    ["an async method", "class C { async m() {} }\nnew C();", "has an async method"],
    ["a field", "class C { x = 1; }\nnew C();", "has a field"],
    ["a private method", "class C { #m() {} }\nnew C();", "has a private name"],
    [
      "a class inside a function",
      "function f() { class C { m() {} } return new C(); }\nf();",
      "is declared inside a block or function",
    ],
    ["a read before the class statement", "var c = new C();\nclass C { m() {} }", "is read before its definition"],
    ["a written binding", "class C { m() {} }\nC = 1;", "has a binding the program writes (#7842)"],
    [
      "a class expression's inner name",
      "var D = class C { m() { return C.name; } };\nnew D().m();",
      "reads its inner name binding (`C.name`)",
    ],
  ])(
    "refuses %s at select",
    async (_label, source, detail) => {
      expect(await refusal(source)).toContain(detail);
    },
    SLOW,
  );

  it.each([
    ["an extends clause", "class C extends Object { m() {} }\nnew C();", "evaluates its extends clause"],
    ["an exported class", "export class C { m() {} }", "is exported"],
  ])(
    "keeps refusing %s",
    async (_label, source, detail) => {
      expect(await refusal(source, { ...preparedOptions(), fileName: "test.mjs" })).toContain(detail);
    },
    SLOW,
  );
});
