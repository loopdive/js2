// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7354 M1) Probes of the strict Prepared entry against node. A program computes a string `out` from many guarded
// sub-checks (the realm costs ~20 s per compile, so sub-checks are batched); node evaluates the same source for the
// answer, and the Prepared program asserts it: once with node's answer (must return) and once with a wrong one (must
// throw), so a check that cannot fail is caught.
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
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
import { HELD_OBJECT_STATICS, OBJECT_STATIC_NAMES } from "../../src/runtime/contracts/native-realm-catalog.js";
import { abortSiteOf, wasmErrorSite } from "../../scripts/lib/wasm-exn-render.mjs";
import { compileAfterRpc } from "./prepared-compile-after-rpc.js";

export { yieldToRpc } from "./prepared-compile-after-rpc.js";

/**
 * An `Object` static the realm catalogues without an algorithm, for the rows on what such a static does. A row that
 * calls it passes `null` second, as `setPrototypeOf` needs in node. Once each has an algorithm, those rows go.
 */
export function unbuiltObjectStatic(): string {
  const unbuilt = OBJECT_STATIC_NAMES.find((name) => !HELD_OBJECT_STATICS.includes(name));
  if (unbuilt === undefined)
    throw new Error("every Object static is built: delete the rows that use unbuiltObjectStatic");
  return unbuilt;
}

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

/** node's `out` for `body` (a script that assigns the string `out`). */
export const nodeOut = (body: string): string => String(new Function(`${body}\nreturn out;`)());

/**
 * (#7354 G1) node's `out` for `body` in a fresh realm: for a program that writes a built-in (`TypeError.prototype.name
 * = …`), which must reach neither this worker nor a later program.
 */
export const freshRealmOut = (body: string): string => String(runInNewContext(`${body}\n;String(out);`, {}));

/**
 * (#8045) node's `out` for the Script `body` in a fresh realm of a process of its own: for a program that enumerates
 * the global object, to which the vitest worker's V8 flags add an enumerable `gc` in every realm.
 */
export const scriptRealmOut = (body: string): string =>
  execFileSync(
    process.execPath,
    [
      "--no-expose-gc",
      "-e",
      'process.stdout.write(String(require("node:vm").runInNewContext(require("node:fs").readFileSync(0, "utf8"))))',
    ],
    { input: `${body}\n;out;`, encoding: "utf8" },
  );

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

/**
 * (#8579) No function of `body` is the run-time abort, and its `out` is `expected`: {@link abortBodies} and
 * {@link agreesWithNode} from one compile, for a program that takes minutes.
 */
export async function answersWithoutAborts(
  body: string,
  expected: string,
  options: Test262CompileOptions = preparedOptions(),
): Promise<void> {
  const result = await compilePrepared(asserting(body, expected), options);
  expect(abortBodyRows(result)).toEqual([]);
  expect(runCompiled(result)).toBe("returned");
}

/** The slot types of the locals `names` in `source` (WAT), each named with its function: `f.x`. */
export async function slotTypes(
  source: string,
  names: readonly string[],
  options: Test262CompileOptions,
): Promise<string[]> {
  const result = await compileAfterRpc(source, { ...options, emitWat: true } as Test262CompileOptions);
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
