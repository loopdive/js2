// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7844 step A — the new.target protocol on the standalone Prepared path. [[Construct]] records the callee it
// dispatches to; a class's trampoline takes the record at its first instruction (its own function object, by `ref.eq`)
// and always clears it, so a [[Call]] without `new` throws a TypeError and a stale record can never be read by
// another callable. A throw between the record and the take unwinds through the dispatcher's catch, which clears it.
import { describe, expect, it } from "vitest";
import { buildClosureInvocationBoundary } from "../src/runtime/wasmgc/values/closure-method-body.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { agreesWithNode, preparedOptions, refusal, runPrepared } from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { neutralToGc } from "../src/wasm/physical/neutral-to-gc.js";

const SLOW = 240_000;
const options = () => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

describe("#7844 step A — the new.target protocol (Prepared path)", () => {
  it(
    "never lets a stale record leak: a non-observer's `new` leaves its record, and a class call still throws",
    async () => {
      await agreesWithNode(
        `var out = "";
function F() { this.f = 1; }
class C { constructor(x) { this.x = x; } }
class D {}
new F();
try { C(1); out += "called,"; } catch (e) { out += (e instanceof TypeError) + ","; }
out += new C(new D()).x instanceof D;
try { D(); out += ",called"; } catch (e) { out += "," + (e instanceof TypeError); }
try { new C(D()); } catch (e) { out += "," + (e instanceof TypeError); }
out += "," + (new D() instanceof D);
`,
        true,
        options(),
      );
    },
    SLOW,
  );

  it(
    "names the class in the TypeError as its `name` property does, a class expression's binding included",
    async () => {
      await agreesWithNode(
        `var out = "";
var D = class {};
class E {}
try { D(); } catch (e) { out += e.message + "|"; }
try { E(); } catch (e) { out += e.message; }
`,
        true,
        options(),
      );
    },
    SLOW,
  );

  it(
    "takes the record for the constructed class only: a constructor that calls another class without `new` throws",
    async () => {
      await agreesWithNode(
        `var out = "";
class B {}
class A { constructor() { try { B(); out += "called"; } catch (e) { out += e instanceof TypeError; } } }
new A();
`,
        true,
        options(),
      );
    },
    SLOW,
  );

  it("clears the record on the dispatcher's catch path only, before the rethrow", () => {
    const state = {
      currentThis: 1,
      argc: 2,
      extrasArgv: 3,
      extrasVecTypeIdx: 4,
      extrasArrTypeIdx: 5,
      undefinedGlobal: 6,
      anyValueTypeIdx: 7,
      construct: { callee: 9, target: 8 },
    };
    const slots = { previousThis: 10, previousArgc: 11, previousExtras: 12, result: 13 };
    const body = neutralToGc(buildClosureInvocationBoundary(state, 0, slots, []));
    // Every instruction list in the boundary, nested ones included, with whether it is the top level.
    const lists: { readonly top: boolean; readonly instrs: readonly Instr[] }[] = [];
    const walk = (value: unknown, top: boolean): void => {
      if (Array.isArray(value)) {
        if (value.every((item) => typeof item === "object" && item !== null && "op" in item))
          lists.push({ top, instrs: value as Instr[] });
        for (const item of value) walk(item, false);
      } else if (typeof value === "object" && value !== null)
        for (const field of Object.values(value)) walk(field, false);
    };
    walk(body, true);
    const clearThenThrow = (instrs: readonly Instr[]) =>
      instrs.some(
        (instr, index) =>
          instr.op === "ref.null.eq" &&
          JSON.stringify(instrs[index + 1]) === JSON.stringify({ op: "global.set", index: 8 }) &&
          instrs[index + 2]?.op === "ref.null.eq" &&
          JSON.stringify(instrs[index + 3]) === JSON.stringify({ op: "global.set", index: 9 }) &&
          instrs[index + 4]?.op === "throw",
      );
    const clearing = lists.filter(({ instrs }) => instrs.some((instr) => instr.op === "ref.null.eq"));
    expect(clearing).toHaveLength(1);
    expect(clearing[0]!.top).toBe(false);
    expect(clearThenThrow(clearing[0]!.instrs)).toBe(true);
    const without = neutralToGc(buildClosureInvocationBoundary({ ...state, construct: undefined }, 0, slots, []));
    expect(JSON.stringify(without).includes("ref.null.eq")).toBe(false);
  });

  it(
    "preserves strict arguments objects after construction and default forwarding",
    async () => {
      await agreesWithNode(
        `class Base {
  constructor(x) { this.a = arguments; x = 7; }
}
class Child extends Base {}
var first = new Child(1,2).a, second = new Child().a;
var out = [first[0],first[1],first.length,second.length,first === second].join(",");
try { first.callee; } catch (e) { out += "|" + e.name; }`,
        true,
        options(),
      );
    },
    SLOW,
  );

  // A member whose body lowering would refuse it at build time is refused at select: no unit is claimed and withdrawn.
  it.each([
    ["a `super` reference", "class C { m() { return super.toString; } }\nnew C().m();", "a `super` reference"],
    [
      "a method returning its arguments object",
      "class C { m() { return arguments; } }\nnew C().m();",
      "an `arguments` use",
    ],
    ["a direct eval", "var s = 'x';\nclass C { f() { eval(s); } }\nnew C().f();", "a direct `eval` call"],
    [
      "a parenthesised direct eval",
      "var s = 'x';\nclass C { f() { (eval)(s); return 1; } }\nnew C().f();",
      "a direct `eval` call",
    ],
  ])(
    "refuses %s in a member at select",
    async (_label, source, detail) => {
      expect(await refusal(source, options())).toContain(detail);
    },
    SLOW,
  );
});

// #7844 step B — `new.target` as a value. A function with [[Construct]] that reads it binds it at entry: a closure takes
// [[Construct]]'s record of its own function object, and a top-level declaration's or a class constructor's unit
// receives its trampoline's take as a leading parameter, which a direct call passes as `undefined`. Every other
// function's `new.target` is `undefined`.
describe("#7844 step B — new.target as a value (Prepared path)", () => {
  it.each([
    [
      "distinct explicit newTarget through bindings, a throw and a later normal call",
      `function F(fail) {
  if (fail) throw 1;
  return new.target;
}
function G() {}
var B = F.bind(null);
out += Reflect.construct(B, [], G) === G;
try { Reflect.construct(F, [true], G); } catch (e) { out += e; }
out += typeof F() + "," + (new F() === F) + "," + typeof G();`,
    ],
    [
      "a declaration under `new`, a call, `call` and `apply`",
      `function f() { return new.target; }
function g() { this.t = new.target; }
out += typeof f() + "," + (new f() === f) + "," + (new g().t === g) + ",";
var o = {};
g.call(o); out += typeof o.t + ",";
g.apply(o, []); out += typeof o.t;`,
    ],
    [
      "a function expression under `new` and a call",
      `var F = function () { this.t = new.target; };
var x = new F(); out += (x.t === F) + ",";
var y = {}; F.call(y); out += typeof y.t;`,
    ],
    [
      "a class constructor, and a method (undefined)",
      `class C { constructor() { this.t = new.target; } m() { return new.target; } }
var c = new C(); out += (c.t === C) + "," + typeof c.m();`,
    ],
    [
      "a direct call from another declaration (the call graph's plan)",
      `function reader() { return new.target; }
function caller() { return reader(); }
out += typeof caller() + "," + (new caller() === reader);`,
    ],
    [
      "a direct call from top-level code, a closure and a class member (`plan()`)",
      `function reader() { return new.target; }
var fromClosure = function () { return reader(); };
class K { m() { return reader(); } }
out += typeof reader() + "," + typeof fromClosure() + "," + typeof new K().m();`,
    ],
    [
      "a nested declaration called by name and under `new`",
      `function outer() { function inner() { return new.target; } return typeof inner() + "," + (new inner() === inner); }
out += outer();`,
    ],
    [
      "a nested `new` in an argument list, which does not leak its target",
      `function A(x) { this.t = new.target; this.x = x; }
function B() { this.t = new.target; }
var a = new A(new B()); out += (a.t === A) + "," + (a.x.t === B) + ",";
function reads() { return new.target; }
function Outer() { this.inner = reads(); }
out += typeof new Outer().inner;`,
    ],
  ])(
    "reads new.target as node does: %s",
    async (_label, body) => {
      await agreesWithNode(`var out = "";\n${body}\n`, true, options());
    },
    SLOW,
  );

  // An arrow inherits its function's new.target: it captures its function's binding, like `this`, through any depth of
  // arrows, for a declaration (whose binding is its unit's leading parameter) and a function expression alike.
  it.each([
    ["an expression", "var F = function () { var a = () => new.target; out += (a() === F) + ','; };\nnew F(); F();"],
    ["a declaration", "function F() { var a = () => () => new.target; out += (a()() === F) + ','; }\nnew F(); F();"],
    ["a class constructor", "class C { constructor() { out += ((() => new.target)() === C) + ','; } }\nnew C();"],
    [
      "a nested function",
      "function G() { function F() { var a = () => new.target; return a(); } return new F(); }\nout += typeof G();",
    ],
    [
      "a method of a class whose constructor reads it (undefined)",
      "class C { constructor() { out += (new.target === C) + ','; } m() { return (() => new.target)(); } }\n" +
        "out += typeof new C().m();",
    ],
    [
      "a function, reading this as well",
      "function F() { this.v = 1; var a = () => this.v + ':' + (new.target === F); out += a() + ','; }\n" +
        "new F(); F.call({});",
    ],
  ])(
    "lets an arrow read its function's new.target, inside %s",
    async (_label, body) => {
      await agreesWithNode(`var out = "";\n${body}\n`, true, options());
    },
    SLOW,
  );

  // (Review) Once class fields are defined on the Prepared path, a field's arrow must read the field initializer's
  // new.target (undefined), not the constructor's binding: `environmentRead` consults `cx.scope` before
  // `newTargetOwner`, so a field initializer lowered inside the constructor's scope would capture the constructor's.
  it.todo(
    "keeps a class field arrow's new.target undefined: class C { f = () => new.target; constructor() { new.target } }",
  );

  // (Review B1) The leading parameter is the Prepared lane's ABI only: on the JS-host lanes the function keeps its old
  // shape (its new.target read stays an abort body there), so a typed caller still compiles.
  it.each(["wasi"])(
    "keeps the %s Prepared lane's contract: no leading new.target parameter off the standalone lane",
    async (target) => {
      const result = await compile(
        "function f(x: number): number { if (new.target) x = 2; return x + 1; }\n" +
          "export function g(): number { return f(1); }",
        { ...preparedOptions(), target, fileName: "test.ts", skipSemanticDiagnostics: true } as never,
      );
      expect(result.errors.filter((error) => error.severity !== "warning").map((error) => error.message)).toEqual([]);
    },
    SLOW,
  );

  // (Review B2) An export presents its own signature, which has no slot for new.target: refused by name.
  it(
    "refuses an exported function with a primitive signature that reads new.target, by name",
    async () => {
      expect(
        await refusal("export function f(x: number): number { if (new.target) x = 2; return x + 1; }", {
          ...options(),
          fileName: "test.ts",
        }),
      ).toContain("an exported function that reads new.target has no slot for it in its export's signature (#7844)");
    },
    SLOW,
  );

  // (Review B5) `new.target`'s `target` is no read of the enclosing declaration: a typed observer called by name
  // stays a direct call and gets no function object (whose trampoline would refuse its typed parameter).
  it(
    "keeps a typed observer's direct call: new.target is no value read of its function",
    async () => {
      const source = "function f(x: number): number { if (new.target) x = 2; return x + 1; }\nif (f(1) !== 2) throw 1;";
      expect(await runPrepared(source, { ...options(), fileName: "test.ts" })).toBe("returned");
    },
    SLOW,
  );
  // A field initializer and a static block run as methods of the class (§15.7.10, §15.7.11): new.target is undefined
  // there.
  it(
    "new.target is undefined in a class field initializer and in a static block",
    async () => {
      const source =
        "var b = 1; class C { x = new.target; static y = new.target; static { b = new.target; } }\n" +
        "if (new C().x !== undefined || C.y !== undefined || b !== undefined) throw 1;";
      expect(await runPrepared(source, options())).toBe("returned");
    },
    SLOW,
  );
});
