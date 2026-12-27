// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 slice H — a dynamic home for a script `var` on the Prepared whole-program path. Every top-level script `var`
// without a proven typed home (slice V) lives in an `externref` global holding the D1 dynamic value; the module-init
// stores `undefined` into it before its first statement, so a read before the initializer observes `undefined`. A
// value read from such a home stays dynamic through what passes it on (a local, a returned value, a call, another
// var), whatever the checker infers; a typed position it would reach refuses by name.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as gc from "../src/codegen/index.js";
import * as linear from "../src/codegen-linear/index.js";
import type { IrFunction, IrGlobalRef, IrInstr } from "../src/ir/core/nodes.js";
import { legalizeDynamicGlobals } from "../src/ir/program/dynamic-value-legalization.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compile,
  compileMulti,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import type { IrSourceId, IrUnitId } from "../src/shared/contracts/ir-identity.js";
import { irModuleGlobalBindingId, irSourceGlobalRef } from "../src/ir/abi-bindings.js";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { eachWithKnownFailures } from "./helpers/known-failures.js";

const options = (fileName = "test.js"): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target: "standalone",
    sourceMap: false,
    optimize: false,
    emitWat: false,
    fileName,
    ...(fileName.endsWith(".js") ? { allowJs: true } : {}),
  }) as Test262CompileOptions;

afterEach(() => vi.restoreAllMocks());

const messages = (result: { errors: readonly { message: string }[] }) => result.errors.map((error) => error.message);

/**
 * Compile a script through the strict Prepared entry, run its top-level code and report whether it threw. The
 * checker's use-before-assignment warning is the only diagnostic a program here may carry: it does not stop the
 * compile, and a read before the initializer is what the dynamic home is for.
 */
async function run(source: string, fileName = "test.js"): Promise<"returned" | "threw"> {
  for (const spy of [
    vi.spyOn(gc, "generateModule"),
    vi.spyOn(gc, "generateMultiModule"),
    vi.spyOn(linear, "generateLinearModule"),
    vi.spyOn(linear, "generateLinearMultiModule"),
  ])
    spy.mockImplementation(() => {
      throw new Error("strict request entered a direct generator");
    });
  await yieldToRpc();
  const result = await compile(source, options(fileName));
  expect(
    messages(result).filter((message) => !/^Variable '\w+' is used before being assigned\.$/.test(message)),
  ).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  try {
    const exports = instantiatePreparedArtifact(result).instance.exports;
    (exports.__module_init as (() => void) | undefined)?.();
    return "returned";
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return "threw";
  }
}

/**
 * The name the path refuses `source` by. (#7354 U) Compiled without abort bodies: under them a refusal inside a
 * function becomes that function's abort body, and these cases are about the name of the refusal.
 */
async function refusal(source: string, fileName = "test.js") {
  const result = await compile(source, options(fileName), undefined, "refuse");
  expect(result.success).toBe(false);
  return messages(result).join("\n");
}

const NO_HOME = "has no exact typed storage: not-direct";
/** `x` is read by a hoisted function before its initializer runs, so it has the dynamic home. */
const HOISTED_X = "var e = f(); var x = 1; function f() { return x; } ";

describe("#7354 H — the dynamic home of a script var", () => {
  it("uses a script var's current type after it stores a constructor", async () => {
    await agreesWithNode(
      'var receiver = 0; var before = typeof receiver; var found = (receiver = Number, "MAX_VALUE") in receiver; var out = before + "," + found;',
      true,
      runnerOptions(),
      freshRealmOut,
    );
  }, 180_000);

  // Each program carries node's answer and runs twice: as written (returns) and with a wrong answer (throws), so a
  // pass cannot come from a check that never ran.
  it.each(
    [
      ["assigned after a bare declaration", "var x; x = 1;", "x !== 1", "x !== 2"],
      [
        "read as undefined before its first store, then a boolean",
        "var x; if (x !== undefined) throw 9; x = true;",
        "x !== true",
        "x !== false",
      ],
      ["read before its declaration statement", "if (y !== undefined) throw 9; var y = 5;", "y !== 5", "y !== 6"],
      [
        "read by a hoisted function called before and after the initializer",
        "var r1 = f(); var z = 3; var r2 = f(); function f() { return z; }",
        "r1 !== undefined || r2 !== 3",
        "r1 !== 3",
      ],
      [
        "read through another hoisted function before the initializer",
        "function g() { return f(); } function f() { return x; } var r = g(); var x = 1;",
        "r !== undefined || g() !== 1",
        "r !== 1",
      ],
      [
        "holding a number, a boolean and undefined in turn",
        "var x; x = 1; var a = x === 1; x = true; var b = x === true; x = undefined; var c = x === undefined;",
        "!a || !b || !c",
        "a",
      ],
      ["written in a function and read at top level", "var x; function w() { x = 2; } w();", "x !== 2", "x !== 3"],
      // (#7354 O3) A member write is no second declaration: the binding keeps its home, and the write lands.
      [
        "given a property by a member write",
        "var o; o = { a: 1 }; function p() { o.a = 2; } p();",
        "o.a !== 2",
        "o.a !== 1",
      ],
      [
        "written at top level and read in a function",
        "var x; function r() { return x; } x = true;",
        "r() !== true",
        "r() !== false",
      ],
      [
        "beside a typed home it is copied from",
        "var a = 1; var b; b = a; b = undefined;",
        "a !== 1 || b !== undefined",
        "b !== 1",
      ],
      ["initialized from a var of its own statement", "var x = 1, y = x;", "y !== 1", "y !== 2"],
      [
        "stored into another var from a call result",
        "var b = f(); var a = 1; function f() { return a; } a = b;",
        "a !== undefined || b !== undefined",
        "a !== 1",
      ],
      [
        "copied into a local and returned",
        "var e = f(); var x = 1; function f() { return x; } function k() { var t = x; return t; }",
        "k() !== 1",
        "k() !== 2",
      ],
      // A nested `var` is a module-init local, not a global: it gets no home at all.
      ["declared in a for head (a module-init local)", "for (var i = 0; i < 2; i++) {}", "i !== 2", "i !== 3"],
      // A typed home needs every stored value typed: each of these stores may be the dynamic value.
      ["stored from an untyped parameter", "var y = 1; function s(v) { y = v; } s(2);", "y !== 2", "y !== 1"],
      ["stored from a conditional of dynamic reads", "%svar y = 1; y = e === undefined ? x : x;", "y !== 1", "y !== 2"],
      ["stored from a comma expression", "%svar y = 1; y = (f(), x);", "y !== 1", "y !== 2"],
      ["stored from an assignment", "%svar w; var y = 1; y = (w = x);", "y !== 1 || w !== 1", "w !== 2"],
      ["initialized under a JSDoc number type", "%s/** @type {number} */ var y = x;", "y !== 1", "y !== 2"],
      // `x` and `y` store each other before `x` stores the dynamic `z`: the cycle must not leave `y` typed.
      [
        "in a cycle of stores with a dynamic one",
        "var e = g(); var z = 1; function g() { return z; } var x = 1; var y = 1; x = y; y = x; x = z;",
        "y !== 1 || x !== 1",
        "y !== 2",
      ],
    ].map(([name, program, holds, fails]) => [name, program.replace("%s", HOISTED_X), holds, fails]),
  )(
    "runs a script var %s",
    async (_, program, holds, fails) => {
      expect(await run(`${program} if (${holds}) throw 1;`)).toBe("returned");
      expect(await run(`${program} if (${fails}) throw 1;`)).toBe("threw");
    },
    // (#7354 M1) a member write selects the realm: ~20 s per compile on this base
    180_000,
  );

  // (#8117) The listed rows already failed on main before the gc target was removed.
  eachWithKnownFailures(
    [
      // Each script's module-init stores `undefined` into its own globals; a script that runs first would read null.
      ["declared in one of two scripts", ["var u; u = 1;", "var v; v = 2;"], NO_HOME],
      // (#7564) `Math.abs(x)` converts the dynamic home now (below).
      // (#7354 Str2-c) `x + 1` on the dynamic home runs now (below).
      // (#7354 T) `x || 0` runs now (below).
      // (#7354 O3) A member write on the binding runs now (below).
      // (#7354 S, O1) `Object.defineProperty(o, …)` is no second declaration: the binding keeps its home, and the call
      // runs (tests/issue-7354-s-script-var-define-target.test.ts).
      // A value kind the carrier cannot hold yet is refused at its store, by the slice that owns it. Each binding is
      // read, so the #3418 dead-binding elision (#7354 F0) keeps it.
      // (#7354 O2) An object literal is the object kind of the dynamic value now (tests/issue-7354-o2-object-values.test.ts).
      // (#7579) An array literal is the realm's array now (tests/issue-7579-array-literals.test.ts).
      // (#7354 Fa) A function expression is stored now (tests/issue-7354-fa-function-values.test.ts).
      // (#7354 F1b) A function declaration read as a value is stored now (tests/issue-7354-f1b-declaration-values.test.ts).
      // (#7745) `Math.min` and `Math.max` are stored now (tests/issue-7564-prepared-math.test.ts): `sin` has no function yet.
      ["holding a built-in member (slice B)", "var g = Math.sin;", 'identifier "Math" is not in scope'],
      // (#7829) An exported var is a global of the dynamic-value carrier now (tests/issue-7829-prepared-carrier-exports.test.ts).
    ] as const,
    (row) => row[0] === "holding a built-in member (slice B)",
  )("refuses a script var %s", async (name, program, message) => {
    if (typeof program !== "string") {
      const [a, b] = program;
      const result = await compileMulti({ "a.js": a, "test.js": b }, "test.js", options());
      expect(result.success).toBe(false);
      expect(messages(result).join("\n")).toContain(message);
      return;
    }
    const fileName = name.includes("TypeScript") ? "entry.ts" : "test.js";
    expect(await refusal(program, fileName)).toContain(message);
  });

  // An ES module's `var` is not a script var: the resolver types its global, so a function returning it keeps the
  // checker's result (a dynamic one could not flow into `main`'s annotated number).
  // Review round 1: a function-local `let`/`const` initialised from a dynamic home holds the dynamic value; the
  // provenance once missed block-scoped initializers and left the result f64 (an invariant error).
  it.each([
    ["a const", "function k() { const a = x; return a; } var r = k(); var x = 1;", "r !== undefined", "r !== 1"],
    ["a let", "function k() { let a = x; return a; } var r = k(); var x = 1;", "r !== undefined", "r !== 1"],
    [
      "a let in a block",
      "function k(c) { if (c === 1) { let a = x; return a; } return 2; } var q = k(1); var x = 1;",
      "q !== undefined",
      "q !== 2",
    ],
    [
      "a let copied into a let",
      "function k() { let a = x; let b = a; return b; } var r = k(); var x = 1;",
      "r !== undefined",
      "r !== 1",
    ],
    [
      "a let stored into a var",
      "var y = 1; function k() { let a = x; return a; } y = k(); var x = 1;",
      "y !== undefined",
      "y !== 1",
    ],
    // (#7354 T) ToBoolean, and `||` yielding its operand.
    ["tested for truth", `${HOISTED_X}var y = 1; y = x || 0;`, "y !== 1", "y !== 0"],
    // (#7354 T/X) A catch binding and `null` are dynamic values now.
    [
      "a catch binding returned from an unannotated function",
      "function k() { try { throw 1; } catch (e) { return e; } } var r = k();",
      "r !== 1",
      "r !== 2",
    ],
    [
      "null returned from an unannotated function",
      "function k() { return null; } var r = k();",
      "r !== null",
      "r === null",
    ],
    // (#7354 M1) The object kind (O2): this refused ("concrete return needs a dynamic box") before the port.
    [
      "an object literal returned from an unannotated function",
      "function k() { return { a: 1 }; } var r = k();",
      "r.a !== 1",
      "r.a !== 2",
    ],
  ])(
    "runs %s holding a dynamic home's value",
    async (_, program, holds, fails) => {
      expect(await run(`${program} if (${holds}) throw 1;`)).toBe("returned");
      expect(await run(`${program} if (${fails}) throw 1;`)).toBe("threw");
    },
    180_000,
  );

  // Review round 1: every binding and expression kind the provenance does not model answers "may be dynamic", so
  // its value meets a named refusal, never a typed slot it does not fit.
  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails.each([
    [
      "a local declared without an initializer",
      "function k() { let a; a = 1; return a; } k();",
      "requires an initializer",
    ],
    [
      "a binding element",
      "function k() { var [a] = [x]; return a; } var r = k(); var x = 1;",
      "a dynamic value flows into [any] without a conversion",
    ],
    // (#7689) A RegExp literal returned is a value now (tests/issue-7689-prepared-regexp-values.test.ts).
    // (#7354 F1b) A function read as a value is a value now (tests/issue-7354-f1b-declaration-values.test.ts).
  ])("refuses the value of %s returned from an unannotated function", async (_, program, message) => {
    expect(await refusal(program)).toContain(message);
  });

  // (#7354 Str2-c) The dynamic home added to a number: the legalization's dynamic `+`.
  it("runs the dynamic home added to a number", async () => {
    expect(await run(`${HOISTED_X}var y = 1; y = x + 1;\nif (y !== 2 || e !== undefined) throw 1;`)).toBe("returned");
    expect(await run(`${HOISTED_X}var y = 1; y = x + 1;\nif (y !== 3) throw 1;`)).toBe("threw");
  });

  // (#7564) An inline Math member converts its dynamic argument (ToNumber) instead of refusing it.
  it("runs the dynamic home passed to Math.abs", async () => {
    const program = "var e = f(); var x = -3; function f() { return x; } function k() { return Math.abs(x); }";
    expect(new Function(`${program} return [k(), e];`)()).toEqual([3, undefined]);
    expect(await run(`${program} if (k() !== 3 || e !== undefined) throw 1;`)).toBe("returned");
    expect(await run(`${program} if (k() !== -3) throw 1;`)).toBe("threw");
  });

  // `void 0` is not modelled: the result is dynamic and still compares like JavaScript.
  it.each([["void", "function k() { return void 0; }", "k() !== undefined", "k() === undefined"]])(
    "runs %s returned from an unannotated function",
    async (_, program, holds, fails) => {
      expect(await run(`${program} if (${holds}) throw 1;`)).toBe("returned");
      expect(await run(`${program} if (${fails}) throw 1;`)).toBe("threw");
    },
  );

  // Each modelled kind stays typed. The probe is an operation the dynamic value has no intrinsic for yet (`+`,
  // ToBoolean): a value wrongly taken as dynamic would refuse there instead of running.
  it.each([
    ["a number literal", "function k() { return 2; }", "k() + 1 !== 3", "k() + 1 !== 4"],
    ["a Boolean literal", "function k(c) { return true; }", "!k(0)", "k(0)"],
    ["a prefix operator", "function k(c) { return -c; }", "k(1) + 1 !== 0", "k(1) + 1 !== 1"],
    [
      "a conditional of typed branches",
      "function k(c) { return c === 1 ? 2 : 3; }",
      "k(1) + 1 !== 3",
      "k(1) + 1 !== 4",
    ],
    ["an ambient global", "function k() { return NaN; }", "!(k() + 1 !== k() + 1)", "k() + 1 !== k() + 1"],
    ["a var only updated by ++", "var y = 1; y++;", "y + 1 !== 3", "y + 1 !== 2"],
    // Its own read inside its own store does not make a var dynamic.
    ["a var updated from itself", "var y = 1; y = y + 1;", "y + 1 !== 3", "y + 1 !== 2"],
  ])("keeps %s typed", async (_, program, holds, fails) => {
    expect(await run(`${program} if (${holds}) throw 1;`)).toBe("returned");
    expect(await run(`${program} if (${fails}) throw 1;`)).toBe("threw");
  });

  // TypeScript: an `any` parameter is the dynamic value (checker `any`), an annotated one is typed, and the global
  // `undefined` has no declaration, so it may be dynamic.
  it.each([
    ["stores an `any` parameter", "var y = 1; function s(v: any) { y = v; } s(2);", "y !== 2", "y !== 1"],
    ["returns an annotated parameter", "function k(n: number) { return n; }", "k(1) + 1 !== 2", "k(1) + 1 !== 3"],
    ["returns undefined", "function k() { return undefined; } var r = k();", "r !== undefined", "r === undefined"],
  ])("runs a TypeScript script that %s", async (_, program, holds, fails) => {
    expect(await run(`${program} if (${holds}) throw 1;`, "entry.ts")).toBe("returned");
    expect(await run(`${program} if (${fails}) throw 1;`, "entry.ts")).toBe("threw");
  });

  // (#9018) An annotation is a hint, so an annotated script var has the home of an unannotated one.
  it.each([
    [
      "an `any` value stored into it",
      "var g: number = 0; function s(v: any) { g = v; } s('1'); if ((g as any) !== '1') throw 1;",
    ],
    [
      "a read before its initializer",
      "function f(): number { return x; } if (f() !== undefined) throw 1; var x: number = 1;",
    ],
    [
      "a store into a local of numbers",
      "var e = f(); var x: number = 1; function f() { return x; } function k() { var t = 0; t = x; return t; } if (k() !== 1) throw 1;",
    ],
    [
      "a pass to a number parameter",
      "var e = f(); var x = 1; function f() { return x; } function h(n: number) { return n; } if (h(x) !== 1) throw 1;",
    ],
  ])("an annotated script var with %s", async (_, program) => {
    expect(await run(program, "entry.ts")).toBe("returned");
  });

  it("keeps an ES module var read by a hoisted function typed", async () => {
    const result = await compile(
      "export function main(): number { return f(); }\nfunction f() { return x; }\nvar x = 1;\n",
      options("entry.ts"),
    );
    expect(messages(result)).toEqual([]);
    const exports = instantiatePreparedArtifact(result).instance.exports;
    (exports.__module_init as (() => void) | undefined)?.();
    expect((exports.main as () => number)()).toBe(1);
  });

  // JavaScript has no type error here. The same source in a TypeScript file is checked before lowering.
  const storeUndefined = "var a = 1; var b = a; b = undefined;";

  it("observes undefined after a JavaScript store into an initially numeric var", async () => {
    expect(await run(storeUndefined + " if (b !== undefined) throw 1;")).toBe("returned");
  });

  it("refuses the front-end type error of an undefined store into a number-typed TypeScript var", async () => {
    expect(await refusal(storeUndefined, "entry.ts")).toContain("Type 'undefined' is not assignable to type 'number'.");
  });
});

describe("#7354 H — legalizeDynamicGlobals", () => {
  const unit = (name: string) => `unit:${name}` as IrUnitId;
  const ref = (name: string): IrGlobalRef =>
    irSourceGlobalRef(irModuleGlobalBindingId("ir-source:v1:test" as IrSourceId, name.charCodeAt(0)), name);
  const fn = (name: string, instrs: readonly IrInstr[]): IrFunction =>
    ({
      unitId: unit(name),
      name,
      params: [],
      resultTypes: [],
      blocks: [{ id: 0, blockArgs: [], blockArgTypes: [], instrs, terminator: { kind: "return", values: [] } }],
      exported: false,
      valueCount: 3,
    }) as unknown as IrFunction;
  const global = (name: string, type: object, owner: string) => ({
    binding: { globalRef: ref(name), type: type as never },
    identity: { storageOwnerUnitId: unit(owner) },
  });
  const storedBy = ({ identity }: ReturnType<typeof global>) => identity.storageOwnerUnitId;
  const f64 = { kind: "val", val: { kind: "f64" } };
  const marker = { kind: "const", value: { kind: "f64", value: 1 }, result: 0, resultType: f64 } as unknown as IrInstr;

  it("returns the program unchanged without a dynamic global", () => {
    const functions = [fn("init", [marker])];
    const globals = [global("n", f64, "init")];
    const out = legalizeDynamicGlobals(functions, globals, storedBy);
    expect(out.functions).toBe(functions);
    expect(out.globals).toBe(globals);
  });

  it("resolves each dynamic owner once and leaves evaluation-only globals without a store", () => {
    const functions = [fn("init", []), fn("other", [])];
    const globals = [
      global("a", { kind: "dynamic" }, "init"),
      global("n", f64, "init"),
      global("b", { kind: "dynamic" }, "other"),
    ];
    const calls: typeof globals = [];
    const result = legalizeDynamicGlobals(functions, globals, (entry) => {
      calls.push(entry);
      return entry === globals[2] ? undefined : storedBy(entry);
    });
    expect(calls).toEqual([globals[0], globals[2]]);
    expect(result.functions[0]!.blocks[0]!.instrs.map((instr) => instr.kind)).toEqual(["intrinsic", "global.set"]);
    expect(result.functions[1]).toBe(functions[1]);
    expect(result.globals[2]!.binding.type).toEqual({ kind: "val", val: { kind: "externref" } });
  });

  it("stores undefined into each dynamic global first, in its owner only, and types it as the carrier", () => {
    const init = fn("init", [marker]);
    const other = fn("other", [marker]);
    const globals = [
      global("a", { kind: "dynamic" }, "init"),
      global("n", f64, "init"),
      global("b", { kind: "dynamic" }, "init"),
    ];
    const out = legalizeDynamicGlobals([init, other], globals, storedBy);
    expect(out.functions[1]).toBe(other);
    const instrs = out.functions[0]!.blocks[0]!.instrs;
    expect(instrs.map((instr) => instr.kind)).toEqual(["intrinsic", "global.set", "global.set", "const"]);
    expect(instrs[0]).toMatchObject({ id: "js.value.undefined", args: [], result: 3 });
    expect(instrs.slice(1, 3)).toMatchObject([
      { target: { name: "a" }, value: 3 },
      { target: { name: "b" }, value: 3 },
    ]);
    expect(out.functions[0]!.valueCount).toBe(4);
    expect(out.globals.map((row) => row.binding.type)).toEqual([
      { kind: "val", val: { kind: "externref" } },
      f64,
      { kind: "val", val: { kind: "externref" } },
    ]);
  });
});
