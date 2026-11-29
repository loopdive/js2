// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 slice O, step O2b — OrdinaryToPrimitive of an ordinary object, decided at run time
// (src/ir/program/ordinary-to-primitive.ts). No admitted kind is callable, so the answer for every hint is
// "[object Object]" when the object has no `toString` up to the realm's Object.prototype, and a TypeError when it
// holds one. ToNumber of that string is NaN, and `+` concatenates it. A program that names `Symbol` refuses by name.
// A catch that does not read the synthesized TypeError catches it; (#7354 M1) a program that reads a caught value
// refuses it by name. Every answer program runs twice: node's answer (returns) and a wrong one (throws).
import { afterEach, describe, expect, it, vi } from "vitest";
import * as gc from "../src/codegen/index.js";
import * as linear from "../src/codegen-linear/index.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { buildSourceObjectHasDefinition } from "../src/runtime/wasmgc/values/source-object-bodies.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  compile,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const options = (): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target: "standalone",
    sourceMap: false,
    optimize: false,
    emitWat: false,
    fileName: "test.js",
    allowJs: true,
  }) as Test262CompileOptions;

afterEach(() => vi.restoreAllMocks());

const messages = (result: { errors: readonly { message: string }[] }) => result.errors.map((error) => error.message);

/** How the strict Prepared program ends: it returns, throws a Wasm exception, or traps. */
async function run(source: string, unchecked = false): Promise<"returned" | "threw"> {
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
  const result = await compile(source, { ...options(), skipSemanticDiagnostics: unchecked });
  expect(messages(result)).toEqual([]);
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
 * `@A` is node's answer in the right program and the other one in the wrong program. `unchecked`: the checker rejects
 * the program's JavaScript (an object operand of `>>>`), so it compiles as the test262 runner does, without semantic
 * diagnostics. (#7667) A JSDoc cast is a comment on this lane and silences nothing.
 */
const PROGRAMS: readonly { name: string; source: string; answers: [string, string]; unchecked?: true }[] = [
  {
    name: "a numeric binary evaluates the RHS before converting either object, then converts left first",
    source:
      "var order = 0; function step(n) { order = order * 10 + n; return 8; }" +
      " var n = ({valueOf: function(){return step(2)}}) >>>" +
      " ({x: step(1), valueOf: function(){step(3); return 1}});" +
      " if (n !== 4 || order !== @A) throw 1;",
    answers: ["123", "213"],
    unchecked: true,
  },
  {
    // `typeof Object` made this program refuse under O's old static plainness rule (removed by M1, C1).
    // (#7354 T) The name sits in an uncalled function: `typeof Object` now refuses by name, so that function aborts.
    name: "ToString, `+` and ToNumber of a plain object in a program that names 'Object'",
    source:
      "function f(a) { return 1 / a; } var o = { a: 1 }; function n() { return typeof Object; }" +
      " if ('' + o !== @A) throw 1; if (o + '!' !== @A + '!') throw 2; if ((+o === +o) !== false) throw 3;" +
      " if ((f(o) === f(o)) !== false) throw 4;",
    answers: ["'[object Object]'", "'[object]'"],
  },
  {
    // assert.js: `message += ' '` on a parameter whose admitted kinds include the object kind.
    name: "`+=` on a string-valued dynamic value in a program that builds objects",
    source:
      "function f(message) { if (message === undefined) { message = ''; } else { message += ' '; } return message; }" +
      " var o = { a: 1 }; if (f('x') !== @A) throw 1;",
    answers: ["'x '", "'x'"],
  },
  {
    // A `valueOf` that is not callable is skipped; the realm Object.prototype's `toString` answers.
    name: "a non-callable own `valueOf`",
    source: "var o = { valueOf: 1 }; if ('' + o !== @A) throw 1;",
    answers: ["'[object Object]'", "'1'"],
  },
];

describe("#7354 O2b — OrdinaryToPrimitive of an ordinary object", () => {
  it("converts direct object and function operands of unary signs", async () => {
    const body =
      "var calls = 0; var n = -({ valueOf: function () { calls = calls + 1; return 6; } });" +
      "var out = n === -6 && calls === 1 && isNaN(+function () { return 1; }) ? 'yes' : 'no';";
    await agreesWithNode(body, true, runnerOptions());
  }, 180_000);

  for (const { name, source, answers, unchecked } of PROGRAMS) {
    it(
      name,
      async () => {
        const [right, wrong] = answers.map((answer) => source.replaceAll("@A", answer));
        expect(() => new Function(right!)()).not.toThrow();
        expect(() => new Function(wrong!)()).toThrow();
        expect(await run(right!, unchecked)).toBe("returned");
        expect(await run(wrong!, unchecked)).toBe("threw");
      },
      180_000,
    );
  }

  // An own `toString` that is not callable is skipped, the realm Object.prototype's `valueOf` answers the object
  // itself, and no method is left: node throws a TypeError, and so does the program.
  it.each([
    ["ToString of `{ toString: undefined }`", "var o = { toString: undefined }; var s = '' + o;"],
    ["ToNumber of `{ toString: 1 }`", "var o = { toString: 1 }; var n = +o;"],
  ])(
    "throws a TypeError for %s, as node does",
    async (_label, source) => {
      expect(() => new Function(source)()).toThrow(TypeError);
      expect(await run(source)).toBe("threw");
    },
    180_000,
  );

  it("catches the TypeError in a catch that does not read it, as node does", async () => {
    const source =
      "var o = { toString: undefined }; var r = 0; try { var s = '' + o; } catch (e) { r = 1; } if (r !== 1) throw 1;";
    const wrong = source.replace("!==", "===");
    expect(() => new Function(source)()).not.toThrow();
    expect(() => new Function(wrong)()).toThrow();
    expect(await run(source)).toBe("returned");
    expect(await run(wrong)).toBe("threw");
  }, 180_000);

  // (#7354 M2) Node's catch reads the TypeError; here it is the realm's error, a kind of the dynamic value.
  it("catches the TypeError in a catch that reads it, as node does", async () => {
    const source =
      "var o = { toString: undefined }; var r; try { var s = '' + o; } catch (e) { r = String(e); }" +
      " if (r !== 'TypeError: Cannot convert object to primitive value') throw 1;";
    expect(() => new Function(source)()).not.toThrow();
    expect(await run(source)).toBe("returned");
    expect(await run(source.replace("r !==", "r ==="))).toBe("threw");
  }, 180_000);

  // (#7354 T) The name sits in an uncalled function: `typeof Symbol` now refuses by name, so that function aborts.
  it("refuses by name in a program that names 'Symbol'", async () => {
    const result = await compile("var o = { a: 1 }; function n() { return typeof Symbol; } var t = '' + o;", options());
    expect(result.success).toBe(false);
    expect(messages(result).join("\n")).toContain("ToPrimitive of an object in a program that names 'Symbol'");
  });
});

// The kernel's HasProperty answers lookup's status: 0 absent, 1 found, 2 a miss at the realm's Object.prototype
// (which does not hold the specification's properties yet, so OrdinaryToPrimitive takes the method for its own), 3
// not an object. The adapter answers found for 1, absent for 0 and 2, and traps on 3 and on any other status, exactly
// like the get adapter (tests/issue-7354-o-objects.test.ts): an unknown status is never read as absent.
describe("#7354 O2b — the js.object.has adapter over the kernel's HasProperty", () => {
  const ext = { kind: "externref" } as const;
  function adapter(answer: (target: unknown, key: unknown) => number) {
    const module = createEmptyModule(),
      tx = new PhysicalModuleReservations(module);
    const has = tx.reserveFunctionImport("kernel:has", "kernel", "has", {
      params: [ext, ext],
      results: [{ kind: "i32" }],
    });
    const fn = tx.reserveFunction("adapter:has", "has", { params: [ext, ext], results: [{ kind: "i32" }] });
    tx.freezeReservations();
    tx.fillFunction(fn, buildSourceObjectHasDefinition({ has: has.handle }));
    tx.defineExport("export:has", "has", fn);
    tx.seal();
    const wasm = new WebAssembly.Module(emitBinary(module) as BufferSource);
    return new WebAssembly.Instance(wasm, { kernel: { has: answer } }).exports.has as (...args: unknown[]) => unknown;
  }
  const target = {},
    key = {};

  it.each([
    [0, 0],
    [1, 1],
    [2, 0],
  ])("answers status %i as %i, forwarding both operands", (status, found) => {
    const seen: unknown[][] = [];
    const has = adapter((...args) => {
      seen.push(args);
      return status;
    });
    expect(has(target, key)).toBe(found);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.map((operand, i) => operand === [target, key][i])).toEqual([true, true]);
  });

  it.each([3, 4, 0x7fffffff, -1])("traps on a non-object or unknown answer (status %i)", (status) => {
    const has = adapter(() => status);
    expect(() => has(target, key)).toThrow(WebAssembly.RuntimeError);
  });
});
