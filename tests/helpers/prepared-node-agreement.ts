// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7354 M1) Probes of the strict Prepared entry against node. A program computes a string `out` from many guarded
// sub-checks (the realm costs ~20 s per compile, so sub-checks are batched); node evaluates the same source for the
// answer, and the Prepared program asserts it: once with node's answer (must return) and once with a wrong one (must
// throw), so a check that cannot fail is caught.
import { expect, vi } from "vitest";
import * as gc from "../../src/codegen/index.js";
import type { CompileResult } from "../../src/index.js";
import * as linear from "../../src/codegen-linear/index.js";
import { instantiatePreparedArtifact } from "../../src/test262/test262-prepared-runtime.js";
import {
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../../src/test262/test262-prepared-entry.js";
import { abortSiteOf, wasmErrorSite } from "../../scripts/lib/wasm-exn-render.mjs";
import { captureNativeStdout } from "../../scripts/test262-native-drain.mjs";
import { nodeOut } from "./node-out.js";
import { compileAfterRpc } from "./prepared-compile-after-rpc.js";

export { freshRealmOut, nodeOut, scriptRealmOut } from "./node-out.js";
export { yieldToRpc } from "./prepared-compile-after-rpc.js";

export const preparedOptions = (): Test262CompileOptions =>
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

/**
 * (#7354 O1) The options `scripts/test262-worker.mjs` compiles an original-harness script row with: no semantic
 * diagnostics (a test262 script passes values the lib's signatures do not admit, e.g. `{get: 1}`), a script goal.
 */
export const runnerOptions = (): Test262CompileOptions => ({
  ...preparedOptions(),
  skipSemanticDiagnostics: true,
  deferTopLevelInit: true,
  scriptGoal: true,
  inferModuleStrictArguments: false,
});

/** Error diagnostics only: a catch binding read is a harmless warning (`'e' is of type 'unknown'`). */
const errors = (result: { errors: readonly { message: string; severity?: string }[] }) =>
  result.errors.filter((error) => error.severity !== "warning").map((error) => error.message);

/**
 * (#8016) Compile `source` as the standalone lane compiles a typed module (the host calls `__module_init`, then the
 * program's exports); it must compile without errors.
 */
export async function compileDeferredModule(source: string, extra: Partial<Test262CompileOptions> = {}) {
  const result = await compileAfterRpc(source, {
    ...preparedOptions(),
    fileName: "test.ts",
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    ...extra,
  });
  expect(errors(result)).toEqual([]);
  return result;
}

/** Compile `source` through the strict Prepared entry; it must compile and validate. */
async function compilePrepared(source: string, options: Test262CompileOptions): Promise<CompileResult> {
  for (const spy of [
    vi.spyOn(gc, "generateModule"),
    vi.spyOn(gc, "generateMultiModule"),
    vi.spyOn(linear, "generateLinearModule"),
    vi.spyOn(linear, "generateLinearMultiModule"),
  ])
    spy.mockImplementation(() => {
      throw new Error("strict request entered a direct generator");
    });
  const result = await compileAfterRpc(source, options);
  expect(errors(result)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(WebAssembly.validate(result.binary)).toBe(true);
  return result;
}

function runCompiled(result: CompileResult): "returned" | "threw" {
  try {
    const exports = instantiatePreparedArtifact(result).instance.exports;
    (exports.__module_init as (() => void) | undefined)?.();
    return "returned";
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return "threw";
  }
}

/** Compile and run `source` through the strict Prepared entry. */
export const runPrepared = async (
  source: string,
  options: Test262CompileOptions = preparedOptions(),
): Promise<"returned" | "threw"> => runCompiled(await compilePrepared(source, options));

/**
 * `source` compiles and validates, and ends at the run-time abort (`js.value.unsupported`) where node returns. The
 * realm's RuntimeError class is not this vitest context's, so the trap is matched by its class name. (#7486) With
 * `reason`, the abort is the site with that reason, read as the census reads it (`abortSiteOf`): the options must
 * defer the top-level code, so the instance exists when it traps. `node` runs the source in node: `freshRealmOut` for
 * a program that writes a built-in, which must not reach this worker's compiler; (#7609) a script in a fresh realm,
 * for a program that reads the global object. (#7739) Answers the trap's innermost Wasm frame, the function it fired in.
 */
export async function abortsAtRunTime(
  source: string,
  options: Test262CompileOptions = preparedOptions(),
  reason?: string,
  node: (source: string) => unknown = (body) => new Function(body)(),
): Promise<string | undefined> {
  expect(() => node(source)).not.toThrow();
  const result = await compileAfterRpc(source, options);
  expect(errors(result)).toEqual([]);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  let instance: WebAssembly.Instance | undefined;
  let trap: unknown;
  try {
    instance = instantiatePreparedArtifact(result).instance;
    (instance.exports.__module_init as (() => void) | undefined)?.();
  } catch (error) {
    trap = error;
  }
  expect((trap as Error | undefined)?.constructor.name).toBe("RuntimeError");
  expect((trap as Error).message).toBe("unreachable");
  if (reason !== undefined) expect(abortSiteOf(instance, requiredPreparedAbortSites(result))?.detail).toBe(reason);
  return wasmErrorSite(trap).frames[0];
}

/** `body`, which throws unless its `out` is `answer`. */
const asserting = (body: string, answer: string) => `${body}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;

/** `body`'s `out` equals node's (`node`), and a program asserting a wrong `out` throws. */
export async function agreesWithNode(
  body: string,
  withWrong = true,
  options: Test262CompileOptions = preparedOptions(),
  node: (body: string) => string = nodeOut,
): Promise<void> {
  const expected = node(body);
  expect(await runPrepared(asserting(body, expected), options)).toBe("returned");
  if (withWrong) expect(await runPrepared(asserting(body, `${expected}!`), options)).toBe("threw");
}

/** `source` throws in node and in the Prepared program. */
export async function throwsAsNode(source: string): Promise<void> {
  expect(() => new Function(source)()).toThrow(TypeError);
  expect(await runPrepared(source)).toBe("threw");
}

const abortBodyRows = (result: CompileResult): string[] =>
  requiredPreparedAbortBodies(result)!.map((row) => `${row.name}: ${row.detail}`);

/** (#8712) The lines that `source` prints. None of its functions is the run-time abort. */
export async function printedWithoutAborts(source: string, options: Test262CompileOptions): Promise<string[]> {
  const result = await compilePrepared(source, options);
  expect(abortBodyRows(result)).toEqual([]);
  const { exports } = instantiatePreparedArtifact(result).instance;
  (exports.__module_init as () => void)();
  const lines: string[] = [];
  captureNativeStdout(exports, (line) => lines.push(line));
  return lines;
}

/** The slot types of the locals `names` in `source` (WAT), each named with its function: `f.x`. */
export async function slotTypes(
  source: string,
  names: readonly string[],
  options: Test262CompileOptions,
): Promise<string[]> {
  // Else the top-level code runs while compiling, and the module may have no functions left (#9059).
  const kept = { ...options, emitWat: true, deferTopLevelInit: true } as Test262CompileOptions;
  const result = await compileAfterRpc(source, kept);
  return (result.wat ?? "").split("(func $").flatMap((fn) =>
    [...fn.matchAll(/\(local \$\$slot_(\w+) (\w+)\)/g)]
      .map(([, slot, type]) => [`${/^\w+/.exec(fn)}.${slot}`, type] as const)
      .filter(([name]) => names.includes(name))
      .map(([name, type]) => `${name}:${type}`),
  );
}

/** (#7354 U) The functions of `source`, which must compile, whose body is the run-time abort: `name: refusal`. */
export async function abortBodies(
  source: string,
  options: Test262CompileOptions = preparedOptions(),
): Promise<string[]> {
  const result = await compileAfterRpc(source, options);
  expect(errors(result)).toEqual([]);
  return abortBodyRows(result);
}

/**
 * The error diagnostics of `source`, which must not compile: the name the path refuses it by. (#7354 U) Compiled
 * without abort bodies, under which a refusal inside a function becomes that function's run-time abort
 * ({@link abortBodies}).
 */
export async function refusal(source: string, options: Test262CompileOptions = preparedOptions()): Promise<string> {
  const result = await compileAfterRpc(source, options, undefined, "refuse");
  expect(result.success).toBe(false);
  return errors(result).join("\n");
}

/** (#7689) A RegExp literal the in-module engine does not compile: its repeat exceeds `MAX_REPEAT_EXPANSION` (1000). */
export const ENGINE_REFUSED_REGEXP = "/a{1001}/";

/** The gap wrapper of the dynamic-value legalization around `operation`. */
export const gapText = (operation: string) => `dynamic operation ${operation} has no Prepared intrinsic`;
