// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7840 (step 1 of #7838) — on the standalone Prepared path a class is a value: a function object over its
// constructor unit with an ordinary prototype that holds its methods, made at the class statement (or where a class
// expression is evaluated). Methods, constructors and implicit constructors compile through `lowerFunctionAstToIr` and
// run as node runs them. What the step does not take is refused at select, by name: accessors and static members
// (#7841), computed keys, nesting, TDZ reads and the inner name (#7842), and every use of a class binding that could
// call its constructor without `new` (#7844).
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

  // (#7844) A call without `new` must throw a TypeError, which needs the new.target protocol: every use of a class
  // binding that could reach [[Call]] is refused at select.
  it.each([
    ["a bare call", "class C {}\nC();", "`C()`"],
    ["call", "class C {}\nC.call({});", "`C.call`"],
    ["apply", "class C {}\nC.apply({}, []);", "`C.apply`"],
    ["bind", "class C {}\nC.bind(null)();", "`C.bind`"],
    ["valueOf", "class C {}\nC.valueOf()();", "`C.valueOf`"],
    ["Reflect.apply", "class C {}\nReflect.apply(C, undefined, []);", "`Reflect.apply(C, undefined, [])`"],
    ["an argument", "class C {}\nfunction f(g) {}\nf(C);", "`f(C)`"],
    ["a store", "class C {}\nvar g = C;", "`g = C`"],
    ["a comparison", "class C {}\nvar same = C === C;", "`C === C`"],
    ["a class expression argument", "function f(g) {}\nf(class {});", "`f(class {})`"],
    ["an optional call", "class C {}\nC?.();", "`C?.()`"],
    ["a tagged template", "class C {}\nC`x`;", "`C`x``"],
    ["a comma callee", "class C {}\n(0, C)();", "`0, C`"],
    // A key the program gives Object.prototype is read on the class too: `C.k` is the class again.
    [
      "a key added to Object.prototype",
      "Object.prototype.k = function () { return this; };\nclass C {}\nC.k()();",
      "`C.k`",
    ],
    [
      "a getter added to Object.prototype",
      'Object.defineProperty(Object.prototype, "s", { get: function () { return this; } });\nclass C {}\nC.s();',
      "`C.s`",
    ],
  ])(
    "refuses %s of a class binding",
    async (_label, source, use) => {
      expect(await refusal(source)).toContain(
        `${use} may call a class constructor without \`new\`, whose TypeError needs the new.target protocol (#7844)`,
      );
    },
    SLOW,
  );

  it(
    "refuses a `constructor` key read in a program with a class value",
    async () => {
      expect(await refusal("class C { m() {} }\nvar c = new C();\nc.constructor;")).toContain(
        "a `constructor` key read (`c.constructor`) may call a class constructor without `new`",
      );
    },
    SLOW,
  );

  // A literal `"constructor"`, parentheses and commas aside, is admitted only as the key of an element read whose value
  // is strictly compared or read: anywhere else its value may reach a call of the class.
  it.each([
    [
      "a parenthesised element key (an implicit constructor: node throws, the class would return)",
      'class C { m() {} }\nC.prototype[("constructor")]();',
      '`C.prototype[("constructor")]`',
    ],
    [
      "a parenthesised argument",
      'class C { m() {} }\nObject.getOwnPropertyDescriptor(C.prototype, ("constructor")).value();',
      '`Object.getOwnPropertyDescriptor(C.prototype, ("constructor"))`',
    ],
    [
      "a comma argument",
      'class C { m() {} }\nObject.getOwnPropertyDescriptor(C.prototype, (0, "constructor")).value();',
      '`0, "constructor"`',
    ],
    [
      "an array element passed to apply",
      'class C { m() {} }\nObject.getOwnPropertyDescriptor.apply(null, [C.prototype, "constructor"]).value();',
      '`[C.prototype, "constructor"]`',
    ],
  ])(
    'refuses a `"constructor"` literal as %s',
    async (_label, source, where) => {
      expect(await refusal(source)).toContain(`a \`"constructor"\` key (${where}`);
    },
    SLOW,
  );

  it.each([
    ["a binding pattern", "class C { m() {} }\nvar { constructor: K } = C.prototype;", "`constructor: K`"],
    [
      "a parameter pattern",
      "class C { m() {} }\nfunction f({ constructor: K }) { K(); }\nf(C.prototype);",
      "`constructor: K`",
    ],
    ["an assignment pattern", "class C { m() {} }\nvar K;\n({ constructor: K } = C.prototype);", "`constructor: K`"],
  ])(
    "refuses a `constructor` key read by %s",
    async (_label, source, where) => {
      expect(await refusal(source)).toContain(`a \`constructor\` destructuring (${where})`);
    },
    SLOW,
  );

  // `==` converts its operand, and ToPrimitive may call a method the program gives Function.prototype.
  it(
    "refuses a `constructor` read compared with `==`",
    async () => {
      const source =
        "Function.prototype.valueOf = function () { this(); return 1; };\nclass C { m() {} }\nvar same = C.prototype.constructor == 1;";
      expect(await refusal(source)).toContain(
        "a `constructor` key read (`C.prototype.constructor`) may call a class constructor without `new`",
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

  // (#7844) Known holes: a class constructor can run without `new` only through a computed `constructor` key or a
  // reflective read, whose key is built at run time (a literal `"constructor"` is refused above). Each program below throws in node (the TypeError), so `r === 7` never holds; here the constructor
  // body runs, `r` is 7 and the program throws its `1`. #7844's new.target protocol flips each to a TypeError, and this
  // test to "returned". Refusing every computed element read instead would cost every class row (the harness's `b[i]`).
  it.each([
    ["a computed key on the prototype", "C.prototype[k]();", ""],
    ["a reflective read", "Object.getOwnPropertyDescriptor(C.prototype, k).value();", ""],
    ["a computed key on an instance", "c[k]();", "var c = new C();\n"],
  ])(
    "pins the hole through %s: the constructor runs without `new` (#7844)",
    async (_label, call, setup) => {
      const source = `var k = "constr" + "uctor";
var made = 0;
class C { constructor() { made += 1; if (made > ${setup ? 1 : 0}) throw 7; } m() {} }
${setup}var r = 0;
try { ${call} } catch (e) { r = e; }
if (r === 7) throw 1;
`;
      expect(() => new Function(source)()).not.toThrow();
      expect(await runPrepared(source, options())).toBe("threw");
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
