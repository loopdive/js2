// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #2723 Slice A — registers the linear search of `regexp-linear-search-bodies.ts` in a legacy module. */
import { neutralToGc } from "../../wasm/physical/neutral-to-gc.js";
import {
  REGEXP_LINEAR_FUNCTIONS,
  buildRegExpLinearSafeBody,
  regExpLinearBodies,
  regExpLinearSignatures,
  type RegExpLinearOperands,
} from "../../runtime/wasmgc/values/regexp-linear-search-bodies.js";
import type { RegExpVmBody } from "../../runtime/wasmgc/values/regexp-vm-bodies.js";
import type { ValType } from "../../ir/types.js";
import type { CodegenContext } from "../context/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "../func-space.js";
import { addFuncType } from "../registry/types.js";

/** Registration authority injected by native-regex; this leaf never imports its caller. */
export interface RegexLinearDependencies {
  readonly ensureFrameTypes: (ctx: CodegenContext) => [number, number];
  readonly regexI32ArrayType: (ctx: CodegenContext) => number;
  readonly emitClassMatch: (ctx: CodegenContext) => number;
}

/** `__regex_linear_safe`, which `__regex_run` asks ahead of its step-cap throw. */
export function ensureRegexLinearSafe(ctx: CodegenContext, dependencies: RegexLinearDependencies): number {
  const name = REGEXP_LINEAR_FUNCTIONS.safe;
  const existing = ctx.nativeRegexHelpers.get(name);
  if (existing !== undefined) return existing;
  const funcIdx = mintDefinedFunc(ctx);
  ctx.nativeRegexHelpers.set(name, funcIdx);
  const operands = linearOperands(ctx, dependencies);
  define(ctx, funcIdx, name, signaturesOf(operands).safe, buildRegExpLinearSafeBody(operands.i32ArrayTypeIdx));
  return funcIdx;
}

/** `__regex_search_linear`, which `__regex_search` hands a budget-exhausted scan to. */
export function ensureRegexSearchLinear(ctx: CodegenContext, dependencies: RegexLinearDependencies): number {
  const existing = ctx.nativeRegexHelpers.get(REGEXP_LINEAR_FUNCTIONS.search);
  if (existing !== undefined) return existing;
  const operands = linearOperands(ctx, dependencies);
  const search = mintDefinedFunc(ctx);
  ctx.nativeRegexHelpers.set(REGEXP_LINEAR_FUNCTIONS.search, search);
  const handles = { search, assert: mintDefinedFunc(ctx), unit: mintDefinedFunc(ctx), add: mintDefinedFunc(ctx) };
  const signatures = signaturesOf(operands);
  const bodies = regExpLinearBodies(operands, handles);
  for (const name of ["assert", "unit", "add", "search"] as const)
    define(ctx, handles[name], REGEXP_LINEAR_FUNCTIONS[name], signatures[name], bodies[name]);
  return search;
}

function define(
  ctx: CodegenContext,
  funcIdx: number,
  name: string,
  { params, results }: { readonly params: ValType[]; readonly results: ValType[] },
  { locals, body }: RegExpVmBody,
): void {
  const typeIdx = addFuncType(ctx, params, results);
  pushDefinedFunc(ctx, funcIdx, { name, typeIdx, locals, body: neutralToGc(body), exported: false });
}

function signaturesOf({ i32ArrayTypeIdx, strDataTypeIdx, frameArrayTypeIdx }: RegExpLinearOperands) {
  const ref = (typeIdx: number): ValType => ({ kind: "ref", typeIdx });
  return regExpLinearSignatures({
    i32Array: ref(i32ArrayTypeIdx),
    stringData: ref(strDataTypeIdx),
    frames: ref(frameArrayTypeIdx),
  });
}

function linearOperands(ctx: CodegenContext, dependencies: RegexLinearDependencies): RegExpLinearOperands {
  const [frameTypeIdx, frameArrayTypeIdx] = dependencies.ensureFrameTypes(ctx);
  return {
    i32ArrayTypeIdx: dependencies.regexI32ArrayType(ctx),
    strDataTypeIdx: ctx.nativeStrDataTypeIdx,
    frameTypeIdx,
    frameArrayTypeIdx,
    classMatchFuncIdx: dependencies.emitClassMatch(ctx),
  };
}
