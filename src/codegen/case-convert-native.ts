// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Register the direct emitter's native Unicode case functions and their immutable tables.
// The Prepared compiler shares the body builders and owns its own physical reservations.
import type { ArrayTypeDef, ValType } from "../ir/types.js";
import type { CodegenContext } from "./context/types.js";
import { addFuncType } from "./registry/types.js";
import * as hostedCaseTables from "../shared/contracts/hosted-case-tables.js";
import * as standaloneCaseTables from "../shared/contracts/standalone-case-tables.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js"; // (#1916 S3b) stable-regime minting

import {
  buildConstI32Array,
  buildCaseSimpleDefinition,
  buildCaseRangeDefinition,
} from "../runtime/wasmgc/values/string-case-lookup.js";
import { buildStringCaseDefinition } from "../runtime/wasmgc/values/string-case-body.js";

const i32: ValType = { kind: "i32" };

/**
 * (#3900) Register a Unicode case table as an IMMUTABLE module global whose
 * init expression is the `array.new_fixed` sequence. `array.new_fixed` is a
 * constant instruction in the GC proposal, so the engine materialises the array
 * once at instantiation instead of once per `toLowerCase()`/`toUpperCase()`
 * call. Same total const bytes in the module, but they move out of the code
 * section (so function inlining can never duplicate them) and off the hot path.
 */
function caseTableGlobal(
  ctx: CodegenContext,
  cache: Map<readonly number[], number>,
  name: string,
  table: readonly number[],
  arrTypeIdx: number,
): number {
  const hit = cache.get(table);
  if (hit !== undefined) return hit;
  const globalIdx = ctx.numImportGlobals + ctx.mod.globals.length;
  ctx.mod.globals.push({
    name,
    type: { kind: "ref", typeIdx: arrTypeIdx },
    mutable: false,
    init: buildConstI32Array(table, arrTypeIdx),
  });
  cache.set(table, globalIdx);
  return globalIdx;
}

/**
 * Ensure the per-character simple-case mapper `__case_simple_{upper,lower}` and
 * the string-level `__str_toUpperCase`/`__str_toLowerCase` rewrites are emitted.
 * Idempotent. Requires an i32 array type (the same `array (mut i32)` the runtime
 * uses for vectors) — we register a dedicated immutable i32 array type for the
 * tables.
 *
 * Called from ensureNativeStringHelpers; `strTypeIdx`/`strDataTypeIdx` are the
 * NativeString struct + its i16 backing-array type indices.
 */
export function emitNativeCaseConversion(
  ctx: CodegenContext,
  strTypeIdx: number,
  strDataTypeIdx: number,
  anyStrTypeIdx: number,
): void {
  if (ctx.funcMap.has("__str_toUpperCase_uni")) return;

  const tables = ctx.targetProfile.environment === "javascript" ? hostedCaseTables : standaloneCaseTables;

  const strRef: ValType = { kind: "ref", typeIdx: anyStrTypeIdx };
  // Immutable i32 array type for the case tables. Reuse if already registered.
  let i32ArrTypeIdx = ctx.caseTableArrTypeIdx;
  if (i32ArrTypeIdx === undefined) {
    i32ArrTypeIdx = ctx.mod.types.length;
    ctx.mod.types.push({
      kind: "array",
      name: "CaseTableI32",
      element: { kind: "i32" },
      mutable: false,
    } as ArrayTypeDef);
    ctx.caseTableArrTypeIdx = i32ArrTypeIdx;
  }
  const i32ArrRef: ValType = { kind: "ref", typeIdx: i32ArrTypeIdx };
  // (#3900) One immutable global per distinct Unicode table, created on demand.
  const tableGlobals = new Map<readonly number[], number>();

  // ── __case_simple(ch: i32, runs: ref $i32arr) -> i32 ──────────────────────
  // Binary-search the [start,count,stride,delta] runs (sorted by start) for the
  // run whose span contains `ch`; return ch+delta, else ch unchanged.
  //   lo=0, hi=runs.len/4
  //   while lo<hi: mid=(lo+hi)/2; start=runs[mid*4]
  //     if ch<start: hi=mid
  //     elif ch>=start: (candidate) check membership at the largest start<=ch
  // We binary-search for the greatest run start <= ch, then verify membership:
  //   off = ch-start; within = off>=0 && (stride==1 ? off<count
  //                                                  : (off%2==0 && off/2<count))
  const makeSimple = (name: string): void => {
    const typeIdx = addFuncType(ctx, [i32, i32ArrRef], [i32]);
    const funcIdx = mintDefinedFunc(ctx); // (#1916 S3b) stable-regime handle
    ctx.funcMap.set(name, funcIdx);
    pushDefinedFunc(ctx, funcIdx, {
      name,
      typeIdx,
      ...buildCaseSimpleDefinition(i32ArrTypeIdx),
      exported: false,
    });
  };
  makeSimple("__case_simple_upper");
  makeSimple("__case_simple_lower");

  // ── __case_in_ranges(ch: i32, ranges: ref $i32arr) -> i32 ────────────────
  // Binary-search sorted inclusive [start,end] tuples. The full-code-point
  // `Cased` and `Case_Ignorable` tables use this predicate for Final_Sigma.
  {
    const name = "__case_in_ranges";
    const typeIdx = addFuncType(ctx, [i32, i32ArrRef], [i32]);
    const funcIdx = mintDefinedFunc(ctx);
    ctx.funcMap.set(name, funcIdx);
    pushDefinedFunc(ctx, funcIdx, {
      name,
      typeIdx,
      ...buildCaseRangeDefinition(i32ArrTypeIdx),
      exported: false,
    });
  }

  // ── __str_toUpperCase_uni / _lower_uni(s) -> ref $NativeString ────────────
  // Two-pass full case conversion. Builds the runs + special tables into locals
  // once, then: pass 1 computes output length (special entry → its outLen, else
  // 1); allocate; pass 2 fills, expanding special entries.
  const makeStr = (
    name: string,
    simpleName: string,
    runsTable: readonly number[],
    specialTable: readonly number[],
  ): void => {
    const typeIdx = addFuncType(ctx, [strRef], [strRef]);
    const funcIdx = mintDefinedFunc(ctx); // (#1916 S3b) stable-regime handle
    ctx.funcMap.set(name, funcIdx);
    // (#40) Re-point the PUBLIC helper name (used by string-ops.ts toUpperCase/
    // toLowerCase routing) at this Unicode implementation, replacing the
    // ASCII-only block emitted earlier in ensureNativeStringHelpers. The old
    // block becomes dead code (unreferenced; wasm-opt drops it).
    const publicName = name === "__str_toUpperCase_uni" ? "__str_toUpperCase" : "__str_toLowerCase";
    ctx.nativeStrHelpers.set(publicName, funcIdx);
    const simpleIdx = ctx.funcMap.get(simpleName)!;
    const inRangesIdx = ctx.funcMap.get("__case_in_ranges")!;
    const finalSigma = name === "__str_toLowerCase_uni";
    // (#3900) Unicode tables as module globals, materialised once per module.
    const tag = finalSigma ? "lower" : "upper";
    const runsGlobal = caseTableGlobal(ctx, tableGlobals, `__case_${tag}_runs`, runsTable, i32ArrTypeIdx);
    const specGlobal = caseTableGlobal(ctx, tableGlobals, `__case_${tag}_special`, specialTable, i32ArrTypeIdx);
    // (#5152) Supplementary-plane simple case mappings. The scan below walks
    // UTF-16 code UNITS, so a surrogate pair never matched the BMP runs and
    // astral letters (Deseret, Adlam, Warang Citi, …) passed through unmapped.
    const astralGlobal = caseTableGlobal(
      ctx,
      tableGlobals,
      `__case_${tag}_astral`,
      finalSigma ? tables.ASTRAL_LOWER_CASE_RUNS : tables.ASTRAL_UPPER_CASE_RUNS,
      i32ArrTypeIdx,
    );
    const sigma = finalSigma
      ? {
          inRangesIdx,
          casedGlobal: caseTableGlobal(ctx, tableGlobals, "__case_cased", tables.CASED_RANGES, i32ArrTypeIdx),
          ignorableGlobal: caseTableGlobal(
            ctx,
            tableGlobals,
            "__case_ignorable",
            tables.CASE_IGNORABLE_RANGES,
            i32ArrTypeIdx,
          ),
        }
      : undefined;
    const definition = buildStringCaseDefinition({
      strTypeIdx,
      strDataTypeIdx,
      i32ArrTypeIdx,
      simpleIdx,
      sigma,
      runsGlobal,
      specGlobal,
      astralGlobal,
      flattenIdx: ctx.nativeStrHelpers.get("__str_flatten"),
    });
    pushDefinedFunc(ctx, funcIdx, { name, typeIdx, ...definition, exported: false });
  };

  makeStr("__str_toUpperCase_uni", "__case_simple_upper", tables.UPPER_CASE_RUNS, tables.UPPER_CASE_SPECIAL);
  makeStr("__str_toLowerCase_uni", "__case_simple_lower", tables.LOWER_CASE_RUNS, tables.LOWER_CASE_SPECIAL);

  // (#40 / #2191) Re-point the PUBLIC `__str_toUpperCase` / `__str_toLowerCase`
  // helper names directly at the Unicode `_uni` funcIdx in BOTH resolution maps
  // (`nativeStrHelpers` AND `funcMap`) so EVERY caller — direct-codegen string
  // ops, the IR string-method path, `charCodeAt`, `===`, etc. — dispatches to
  // the Unicode body. The old ASCII body becomes unreferenced dead code
  // (wasm-opt drops it).
  //
  // Why NOT the previous in-place body copy: it located the ascii fn via
  // `ctx.mod.functions[asciiIdx - ctx.numImportFuncs]`, where `asciiIdx` was
  // captured in `nativeStrHelpers` BEFORE this point. If ANY late import was
  // added between the ascii registration (native-strings.ts) and this re-point,
  // `ctx.numImportFuncs` grew, so `asciiIdx - numImportFuncs` indexed the WRONG
  // function — it patched some other fn and left the real ascii
  // `__str_toUpperCase` un-patched. That produced the #2191 intransitivity:
  // `"à".toUpperCase()` via the `===` call site resolved to the un-patched ascii
  // body (à = 0xE0 left unchanged, ∉ [a-z]) while `charCodeAt` resolved to the
  // Unicode body (à→À, 0xC0) — two different functions for the "same" call, so
  // `"à".toUpperCase() === "À"` was false while `.charCodeAt(0)` was 0xC0.
  // Re-pointing the NAME (not patching a body by a shift-sensitive index) is
  // immune to the funcIdx shift and routes ALL resolvers identically.
  for (const [publicName, uniName] of [
    ["__str_toUpperCase", "__str_toUpperCase_uni"],
    ["__str_toLowerCase", "__str_toLowerCase_uni"],
  ] as const) {
    const uniIdx = ctx.funcMap.get(uniName);
    if (uniIdx === undefined) continue;
    ctx.nativeStrHelpers.set(publicName, uniIdx);
    ctx.funcMap.set(publicName, uniIdx);
  }
}
