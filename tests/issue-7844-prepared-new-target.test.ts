// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7844 step A — the new.target protocol on the standalone Prepared path. [[Construct]] records the callee it
// dispatches to; a class's trampoline takes the record at its first instruction (its own function object, by `ref.eq`)
// and always clears it, so a [[Call]] without `new` throws a TypeError and a stale record can never be read by
// another callable. A throw between the record and the take unwinds through the dispatcher's catch, which clears it.
import { describe, expect, it } from "vitest";
import { buildClosureInvocationBoundary } from "../src/runtime/wasmgc/values/closure-method-body.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { agreesWithNode, preparedOptions, refusal } from "./helpers/prepared-node-agreement.js";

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
      constructCallee: 9,
    };
    const slots = { previousThis: 10, previousArgc: 11, previousExtras: 12, result: 13 };
    const body = buildClosureInvocationBoundary(state, 0, slots, []);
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
          JSON.stringify(instrs[index + 1]) === JSON.stringify({ op: "global.set", index: 9 }) &&
          instrs[index + 2]?.op === "throw",
      );
    const clearing = lists.filter(({ instrs }) => instrs.some((instr) => instr.op === "ref.null.eq"));
    expect(clearing).toHaveLength(1);
    expect(clearing[0]!.top).toBe(false);
    expect(clearThenThrow(clearing[0]!.instrs)).toBe(true);
    const without = buildClosureInvocationBoundary({ ...state, constructCallee: undefined }, 0, slots, []);
    expect(JSON.stringify(without).includes("ref.null.eq")).toBe(false);
  });

  // A member whose body lowering would refuse it at build time is refused at select: no unit is claimed and withdrawn.
  it.each([
    ["a `super` reference", "class C { m() { return super.toString; } }\nnew C().m();", "a `super` reference"],
    ["a pattern parameter", "class C { m([a]) { return a; } }\nnew C().m([1]);", "a parameter list that is not simple"],
    [
      "a default parameter",
      "class C { constructor(a = 1) { this.a = a; } }\nnew C();",
      "a parameter list that is not simple",
    ],
    [
      "an `arguments` use beyond its length",
      "class C { constructor() { this.a = arguments; } }\nnew C();",
      "an `arguments` use beyond `arguments.length`",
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
