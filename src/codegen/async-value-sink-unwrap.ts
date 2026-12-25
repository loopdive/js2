// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2865 AG0 / #6428) Native-`$Promise` unwrap at a consuming site.
 *
 * Two callers, one lowering:
 *   - {@link emitStandaloneAwaitUnwrap} — the `await` operand unwrap, moved here
 *     out of `expressions.ts` (the #3102 god-file) unchanged.
 *   - {@link emitAsyncValueSinkUnwrap} — the #6428 raw-VALUE-sink half of the
 *     same contract.
 */
import type { AsyncConsumerKind } from "./async-cps.js";
import type { Instr, ValType } from "../ir/types.js";
import { PROMISE_STATE_REJECTED, getOrRegisterPromiseType } from "./async-scheduler.js";
import { ensureExnTag } from "./registry/imports.js";
import { buildSettlementWait } from "./promise/event-loop.js";
import { allocTempLocal, releaseTempLocal } from "./context/locals.js";
import type { CodegenContext, FunctionContext } from "./context/types.js";
import type { InnerResult } from "./shared.js";
import { VOID_RESULT } from "./shared.js";

/**
 * (#2865 AG0) Emit a one-level native-`$Promise` await unwrap, host-free.
 * Consumes one externref on the stack and leaves one externref:
 *   - if it is a `$Promise` struct → mark it handled and push its `value`
 *     field (the resolved value the awaiter wants);
 *   - otherwise → push the original externref unchanged (a plain value / a
 *     non-Promise thenable is already "the value" under the standalone
 *     synchronous-settlement model).
 *
 * A runtime `ref.test (ref $Promise)` discriminates — the non-null test means a
 * null externref (or any non-`$Promise`) takes the passthrough arm. This fixes
 * the standalone identity-passthrough NaN bug (`await <fulfilled $Promise>`
 * previously returned the promise object itself, which the consumer coerced to
 * f64 → NaN). A pending promise needs true frame suspension — deferred to #2865 AG1 (PATH B). On WASI an `await`
 * instead runs the event loop until the promise has settled (#8917).
 *
 * (#6995) `throwOnRejected` makes the `await` consumer honest: a REJECTED
 * `$Promise` throws its reason through the module exception tag (the same
 * `throw $exn` a `throw` statement emits), so the enclosing `try`/`catch`
 * runs and an uncaught rejection rejects the async function's promise —
 * before it, the reason was read as if it were the fulfilled value and the
 * function fulfilled. The #6428 value sink passes `false` (unchanged).
 *
 * `src/ir/lowering/async-instructions.ts`'s `await` arm mirrors this EXACTLY — keep the two in
 * lockstep (see `ir/backend/lower-contracts.ts` L272).
 */
export function emitStandaloneAwaitUnwrap(ctx: CodegenContext, fctx: FunctionContext, throwOnRejected = false): void {
  const promiseTypeIdx = getOrRegisterPromiseType(ctx);
  const tmp = allocTempLocal(fctx, { kind: "externref" });
  // stack: externref(operand) → stash, then test the stashed copy.
  fctx.body.push({ op: "local.set", index: tmp });
  fctx.body.push({ op: "local.get", index: tmp });
  fctx.body.push({ op: "any.convert_extern" });
  fctx.body.push({ op: "ref.test", typeIdx: promiseTypeIdx });
  const asPromise: Instr[] = [
    { op: "local.get", index: tmp },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: promiseTypeIdx },
  ];
  const thenBody: Instr[] = [
    ...asPromise,
    { op: "i32.const", value: 1 },
    { op: "struct.set", typeIdx: promiseTypeIdx, fieldIdx: 4 },
    ...(throwOnRejected && ctx.wasi ? buildSettlementWait(ctx, asPromise, fctx.name === "__module_init") : []),
    ...(throwOnRejected ? rejectedAwaitThrow(asPromise, promiseTypeIdx, ensureExnTag(ctx)) : []),
    ...asPromise,
    // $Promise field 1 = `value` (externref). See getOrRegisterPromiseType.
    { op: "struct.get", typeIdx: promiseTypeIdx, fieldIdx: 1 },
  ];
  const elseBody: Instr[] = [{ op: "local.get", index: tmp }];
  fctx.body.push({
    op: "if",
    blockType: { kind: "val", type: { kind: "externref" } },
    then: thenBody,
    else: elseBody,
  });
  releaseTempLocal(fctx, tmp);
}

/**
 * (#6995) `if ($Promise.state == REJECTED) throw $exn($Promise.value)` for a
 * `$Promise` the `asPromise` sequence pushes. The IR `await` arm
 * (`src/ir/lowering/async-instructions.ts`) emits the identical sequence — keep in lockstep.
 */
function rejectedAwaitThrow(asPromise: readonly Instr[], promiseTypeIdx: number, exnTagIdx: number): Instr[] {
  return [
    ...asPromise,
    // $Promise field 0 = `state` (PENDING 0 / FULFILLED 1 / REJECTED 2).
    { op: "struct.get", typeIdx: promiseTypeIdx, fieldIdx: 0 },
    { op: "i32.const", value: PROMISE_STATE_REJECTED },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...asPromise,
        { op: "struct.get", typeIdx: promiseTypeIdx, fieldIdx: 1 },
        { op: "throw", tagIdx: exnTagIdx },
      ],
    },
  ];
}

/**
 * (#6428) Standalone/WASI value-sink half of §27.7.5.2 + §27.2.1.3.2.
 *
 * #5371 fixed the RESULT-CARRIER half: an async callee whose body can `return`
 * a thenable now hands back an **externref** (a real native `$Promise` on the
 * carrier lane) instead of a raw f64. On the host lane the call site's adopting
 * `Promise.resolve` settles with the inner value, so the answer is right. On the
 * host-free carrier lane there is no host adopt: the raw-value sink
 * (`f() as unknown as number`, #1727) coerced that `$Promise` externref straight
 * to f64 → `NaN`.
 *
 * Called from the non-`thenable` arm of the async-call consumer dispatch in
 * `expressions.ts` with the call's result still on the stack. When the consumer
 * kind is `value`, the carrier is active and the result is an externref, emit
 * the same one-level unwrap the `await` consumer already performs at its own
 * site; otherwise leave the stack untouched and hand `callResult` back. The
 * `ref.test $Promise` guard inside {@link emitStandaloneAwaitUnwrap} makes it a
 * no-op for any other externref (a `Promise<string>` callee's string passes
 * through), so no other value sink moves.
 *
 * `await` consumers are deliberately excluded — they unwrap at their own site
 * and must stay byte-identical. Off the carrier (gc/host) the gate is false, so
 * the host ABI is untouched.
 */
export function emitAsyncValueSinkUnwrap(
  ctx: CodegenContext,
  fctx: FunctionContext,
  consumerKind: AsyncConsumerKind,
  callResult: InnerResult,
): InnerResult {
  if (consumerKind !== "value") return callResult;

  if (callResult === null || callResult === VOID_RESULT) return callResult;
  if ((callResult as ValType).kind !== "externref") return callResult;
  emitStandaloneAwaitUnwrap(ctx, fctx);
  return { kind: "externref" };
}
