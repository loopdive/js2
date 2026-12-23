// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Tail-call optimization for IR-lowered function bodies.
 *
 * The legacy AST return path applies tail-call conversion in
 * `maybeEmitTailCall` (`src/codegen/statements/control-flow.ts`): a `return
 * f(...)` whose trailing instruction is a `call` / `call_ref` is rewritten to
 * `return_call` / `return_call_ref`, replacing the caller frame so deep
 * self/mutual recursion does not grow the Wasm stack (#602).
 *
 * The IR lowering (`src/ir/lower.ts`) emits a `return` terminator as
 * `<operands…>; return` and never performs this conversion — so any function the
 * IR claims (notably top-level recursive functions) lost the optimization, and
 * deep recursion overflowed the stack again (a regression vs. the legacy path,
 * where the same function NESTED inside another stays on the legacy path and
 * keeps the tail call).
 *
 * This pass restores parity by post-processing the assembled IR body. It runs in
 * the integration layer (`src/legacy/ir-bridge/integration.ts`) where the full module type
 * information is available, so it can apply the SAME guards as the legacy path:
 *
 *   - callee param count must equal the caller's param count (return_call needs
 *     exactly the callee's params on the stack — #822);
 *   - callee result type must match the caller's return type (#839);
 *   - never inside a `try` that has a catch/catch-all handler — return_call
 *     replaces the caller frame, so a throw from the callee would unwind past
 *     the enclosing catch and escape (#1972). We do NOT descend into `try`
 *     bodies/handlers at all (conservative: a tail call inside a finally-only
 *     try is also left alone, matching the legacy `tryCatchDepth` guard which is
 *     set for any try frame on the return path).
 *
 * A `call` / `call_ref` qualifies only when it is the instruction IMMEDIATELY
 * preceding a `return` (the value flows straight into the return), at any tail
 * position — top-level body or inside `if` / `block` / `loop` arms (a `return`
 * there is still a tail of the function).
 */
import type { CodegenContext } from "./context/types.js";
import type { Instr, ValType } from "../ir/types.js";
import { replaceTailCalls } from "../wasm/model/tail-calls.js";
import { definedFuncAt, isImportFuncIdx } from "./func-space.js"; // (#1916 S2) positional-read chokepoint

/** Caller signature derived from its own funcType. */
interface CallerSig {
  paramCount: number;
  returnType: ValType | null;
}

function funcTypeOf(ctx: CodegenContext, typeIdx: number): { params: ValType[]; results: ValType[] } | null {
  const t = ctx.mod.types[typeIdx];
  if (!t || t.kind !== "func") return null;
  return { params: t.params, results: t.results };
}

/** The funcType index for a callee function index (import or defined). */
function calleeTypeIdx(ctx: CodegenContext, calleeIdx: number): number | undefined {
  if (isImportFuncIdx(ctx, calleeIdx)) {
    // NOTE (pre-existing, preserved for byte-identity — #1916 S3 review): this
    // indexes the FULL imports array by func-space index, which only lines up
    // while func imports precede non-func imports; a mismatch degrades to
    // undefined via the kind guard.
    const imp = ctx.mod.imports[calleeIdx];
    return imp?.desc.kind === "func" ? imp.desc.typeIdx : undefined;
  }
  return definedFuncAt(ctx, calleeIdx)?.typeIdx;
}

/** Mirror of the legacy return-type compatibility check (control-flow.ts). */
function resultsMatchCaller(ctx: CodegenContext, calleeResults: ValType[], caller: CallerSig): boolean {
  if (caller.returnType === null) return calleeResults.length === 0;
  if (calleeResults.length !== 1) return false;
  const calleeRet = calleeResults[0]!;
  const callerRet = caller.returnType;
  // Wasmtime 47 can corrupt a WasmGC value returned through an externref
  // `return_call`. Preserve an ordinary call + return for host-free targets
  // that execute in Wasmtime, without disabling JS-host proper tail calls.
  // Keep this guard in sync with both legacy checks in control-flow.ts.
  if (calleeRet.kind === "externref" || callerRet.kind === "externref") return false;
  if (calleeRet.kind === callerRet.kind) return true;
  // ref/ref_null are compatible for return purposes.
  if (
    (calleeRet.kind === "ref" || calleeRet.kind === "ref_null") &&
    (callerRet.kind === "ref" || callerRet.kind === "ref_null")
  ) {
    return true;
  }
  return false;
}

function callIsTailEligible(ctx: CodegenContext, instr: Instr, caller: CallerSig): boolean {
  if (instr.op === "call") {
    const tIdx = calleeTypeIdx(ctx, instr.funcIdx);
    if (tIdx === undefined) return false;
    const ft = funcTypeOf(ctx, tIdx);
    if (!ft) return false;
    if (ft.params.length !== caller.paramCount) return false;
    return resultsMatchCaller(ctx, ft.results, caller);
  }
  if (instr.op === "call_ref") {
    if (instr.typeIdx === undefined) return false;
    const ft = funcTypeOf(ctx, instr.typeIdx);
    if (!ft) return false;
    if (ft.params.length !== caller.paramCount) return false;
    return resultsMatchCaller(ctx, ft.results, caller);
  }
  return false;
}

/**
 * Apply tail-call optimization to an IR-lowered function body.
 * `funcTypeIdx` is the lowered function's own type index. Returns the rewritten
 * body.
 */
export function applyIrTailCalls(ctx: CodegenContext, body: Instr[], funcTypeIdx: number): Instr[] {
  const ft = funcTypeOf(ctx, funcTypeIdx);
  if (!ft) return body;
  const caller: CallerSig = {
    paramCount: ft.params.length,
    returnType: ft.results.length > 0 ? ft.results[0]! : null,
  };
  return replaceTailCalls(body, false, {
    leaves: () => true,
    replace: (call) => {
      if (!callIsTailEligible(ctx, call, caller)) return undefined;
      return call.op === "call"
        ? { op: "return_call", funcIdx: call.funcIdx }
        : { op: "return_call_ref", typeIdx: call.typeIdx };
    },
  });
}
