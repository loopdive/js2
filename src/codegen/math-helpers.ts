// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Emits the function bodies behind `Math.*` into a module: the Math library
 * (`src/stdlib/math/`) and `Math.random`, the one member written here because
 * it needs module state or a WASI import.
 */
import type { GlobalDef, Instr, ValType } from "../ir/types.js";
import { definedFuncAt, mintDefinedFunc, pushDefinedFunc } from "./func-space.js"; // (#1916 S3b) stable-regime minting
import { recordStdlibMathHelper } from "./compiler-support-abi.js";
import type { CodegenContext } from "./context/types.js";
import { addFuncType, getOrRegisterArrayType } from "./registry/types.js";
import { emitSelfHostedMathFunc } from "./stdlib-selfhost.js";
import {
  mathGlobalsOf,
  mathLibraryClosure,
  type MathLibraryFunction,
  type MathSourceFunction,
} from "../stdlib/math/index.js";
import { MATH_RANDOM_SEED, buildMathRandomBody } from "../wasm/physical/math-random.js";
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";
import { buildMathGlobal, type MathStorage } from "../wasm/physical/math-storage.js";

// ─── Instruction shorthand helpers ──────────────────────────────────
const f64c = (v: number): Instr => ({ op: "f64.const", value: v });
const mul: Instr = { op: "f64.mul" };
const i32const = (v: number): Instr => ({ op: "i32.const", value: v });

// ─── Type aliases ───────────────────────────────────────────────────
const f64Type: ValType = { kind: "f64" };
const f64Result: ValType[] = [f64Type];

type MathFuncDef = {
  name: string;
  params: ValType[];
  results: ValType[];
  locals: { name: string; type: ValType }[];
  body: Instr[];
};

/** Adds a module global; answers its index. */
function addGlobal(ctx: CodegenContext, global: GlobalDef): number {
  return ctx.numImportGlobals + ctx.mod.globals.push(global) - 1;
}

/** The host-free standalone Math.random body, over a state global it adds. */
function nativeStandaloneRandomBody(ctx: CodegenContext): Instr[] {
  return buildMathRandomBody(
    addGlobal(ctx, {
      name: "__math_random_state",
      type: { kind: "i64" },
      mutable: true,
      init: [{ op: "i64.const", value: MATH_RANDOM_SEED }],
    }),
  );
}

/** The storage behind the accessors among `functions`, in globals it adds. */
function addMathStorage(ctx: CodegenContext, functions: readonly MathLibraryFunction[]): MathStorage {
  const arrayType = getOrRegisterArrayType(ctx, "f64");
  const globals = mathGlobalsOf(functions).map((global) => {
    const definition = buildMathGlobal(global, arrayType);
    return [global, addGlobal(ctx, { ...definition, init: neutralToGc(definition.init) })] as const;
  });
  return { arrayType, globals: new Map(globals) };
}

/**
 * Emit pure Wasm implementations for the requested Math methods.
 * Methods are added as module functions (not imports) and registered
 * in ctx.funcMap under "Math_<method>".
 */
export function emitInlineMathFunctions(ctx: CodegenContext, needed: Set<string>): void {
  const addedFuncs = new Map<string, number>();

  function addMathFunc(def: MathFuncDef): number {
    const typeIdx = addFuncType(ctx, def.params, def.results, def.name + "_type");
    const funcIdx = mintDefinedFunc(ctx);
    pushDefinedFunc(ctx, funcIdx, {
      name: def.name,
      typeIdx,
      locals: def.locals,
      body: def.body,
      exported: false,
    });
    ctx.funcMap.set(def.name, funcIdx);
    addedFuncs.set(def.name, funcIdx);
    return funcIdx;
  }

  // ─── Math.random ──────────────────────────────────────────────────
  // #1322: WASI/standalone path. Uses `wasi_snapshot_preview1.random_get`
  // (registered as an import in declarations.ts:collectMathImports finalize)
  // to fill 8 bytes of linear memory, reads them as i64, masks to 53 bits,
  // and multiplies by 2^-53 to produce a float in [0, 1).
  //
  // The scratch buffer lives at memory offset 64 — well inside the
  // 1024-byte reserved area registerWasiImports sets aside via the
  // bump pointer (which initialises to 1024). offsets 0..15 are used by
  // __wasi_write_string for iovec/nwritten; we pick 64 to stay clear of
  // any future stdout/stderr work.
  if (needed.has("random")) {
    const randomGetIdx = ctx.funcMap.get("random_get");
    if (randomGetIdx === undefined) {
      // A pure standalone module has no entropy provider. Use the native,
      // implementation-defined PRNG; WASI continues through random_get below.
      addMathFunc({
        name: "Math_random",
        params: [],
        results: f64Result,
        locals: [],
        body: nativeStandaloneRandomBody(ctx),
      });
    } else {
      // The IR doesn't include `i64.load`, so we read 8 bytes as TWO `i32.load`s
      // (low half at offset 0, high half at offset 4), zero-extend each to i64,
      // and combine as `(hi << 32) | lo`. Then shift right 11 to keep the upper
      // 53 significant bits and multiply by 2^-53 → uniform float in [0, 1).
      addMathFunc({
        name: "Math_random",
        params: [],
        results: f64Result,
        locals: [],
        body: [
          // random_get(ptr=64, len=8) — fills memory[64..72] with entropy
          i32const(64),
          i32const(8),
          { op: "call", funcIdx: randomGetIdx },
          { op: "drop" }, // ignore errno (best-effort)
          // Low 32 bits: i64.extend_i32_u(i32.load offset=0 align=2)
          i32const(64),
          { op: "i32.load", offset: 0, align: 2 },
          { op: "i64.extend_i32_u" },
          // High 32 bits: i64.extend_i32_u(i32.load offset=4) << 32
          i32const(64),
          { op: "i32.load", offset: 4, align: 2 },
          { op: "i64.extend_i32_u" },
          { op: "i64.const", value: 32n },
          { op: "i64.shl" },
          // OR low + high
          { op: "i64.or" },
          // Shift right 11 → keep upper 53 bits in unsigned i64
          { op: "i64.const", value: 11n },
          { op: "i64.shr_u" },
          // Convert to f64 and multiply by 2^-53. After `shr_u 11` the value
          // fits in 53 unsigned bits (max ~9e15), so `convert_i64_s` (which the
          // backend supports — `convert_i64_u` is not in the IR union) gives
          // an identical result.
          { op: "f64.convert_i64_s" },
          f64c(1 / 9007199254740992), // 2^-53
          mul,
        ],
      });
    }
  }

  const functions = mathLibraryClosure(needed);
  // The accessors of one global are callees of one function, so a module emits all of them together or has them all.
  let storage: MathStorage | undefined;
  const missing = functions.filter((fn) => !ctx.funcMap.has(fn.name));
  const bodyOf = (fn: Exclude<MathLibraryFunction, MathSourceFunction>) => {
    if ("build" in fn) return fn.build();
    const { locals, body } = fn.buildOver((storage ??= addMathStorage(ctx, missing)));
    return { locals, body: neutralToGc(body) };
  };
  for (const fn of functions) {
    const funcIdx =
      "source" in fn
        ? emitSelfHostedMathFunc(ctx, fn)
        : (ctx.funcMap.get(fn.name) ??
          addMathFunc({
            name: fn.name,
            params: Array.from({ length: fn.arity }, () => f64Type),
            results: f64Result,
            ...bodyOf(fn),
          }));
    addedFuncs.set(fn.name, funcIdx);
  }

  // (#3520 C35) Record the whole emitted family for Program ABI ownership.
  // Most of these are already owned by an `intrinsic-provider` row, because the
  // IR asked for the intrinsic by name. The ones that are NOT are the helpers
  // pulled in as CALLEES of a requested intrinsic — `__math_rem_pio2` behind
  // `Math.sin`, `Math_atan` behind `Math.atan2` — and those were the last two
  // Math functions still landing on the positional fallback. Recording the
  // whole family and letting the planner skip anything already owned keeps that
  // distinction out of this emitter.
  for (const [name, funcIdx] of addedFuncs) {
    const func = definedFuncAt(ctx, funcIdx);
    if (func) recordStdlibMathHelper(ctx, name, func);
  }
}
