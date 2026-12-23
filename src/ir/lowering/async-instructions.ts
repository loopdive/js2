// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Async function bodies: `await` on a native promise, and `async.return` / `async.throw`, which settle the
 * function's own promise.
 */
import type { IrInstr } from "../nodes.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { ValType } from "../types.js";
import { type IrBodyLoweringContext, unhandledInstruction } from "./body-context.js";

/**
 * #1373b — Sentinel values for `$Promise.state`. Mirrors the constants
 * exported from `src/codegen/async-scheduler.ts`. Duplicated here as
 * locals to avoid a cross-package import from `ir/` into `codegen/`.
 */
const PROMISE_STATE_FULFILLED = 1;

const PROMISE_STATE_REJECTED = 2;

/**
 * (#6995) The honest-unwrap half of the native-carrier `await` arm — mirrors
 * `emitStandaloneAwaitUnwrap`'s `throwOnRejected` (src/codegen/async-value-sink-unwrap.ts):
 * `if ($Promise.state == REJECTED) throw $exn($Promise.value)`, so a rejection
 * reaches the enclosing `try` instead of being read as the fulfilled value.
 */
function rejectedAwaitThrow(
  scratchIdx: number,
  promiseTypeIdx: number,
  exnTag: number | undefined,
  fn: string,
): NeutralInstr[] {
  if (exnTag === undefined) throw new Error(`ir/lower: resolver cannot resolve __exn tag for await (${fn}) (#6995)`);
  const asPromise: NeutralInstr[] = [
    { op: "local.get", index: scratchIdx },
    { op: "value.to_object" },
    { op: "object.as", type: promiseTypeIdx },
  ];
  // $Promise field 0 = `state` (2 = REJECTED, settlement-bodies.ts); field 1 = `value`.
  return [
    ...asPromise,
    { op: "record.get", type: promiseTypeIdx, field: 0 },
    { op: "i32.const", value: 2 },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...asPromise, { op: "record.get", type: promiseTypeIdx, field: 1 }, { op: "throw", tagIdx: exnTag }],
    },
  ];
}

type AsyncInstr = Extract<IrInstr, { kind: "async.return" | "async.throw" | "await" }>;

export function emitAsyncInstr<S>(instr: AsyncInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const {
    func,
    resolver,
    emitter,
    emitValue,
    requireInstrSink,
    ensureAwaitScratchPromise,
    ensureRejectedScratchPromise,
  } = ctx;
  switch (instr.kind) {
    // (#1373b Phase C) Async / await IR node lowering.
    //
    // C-1 model: the IR claims only the SYNC-PASS-THROUGH async
    // population (the ONE engine — the #2906 $AsyncFrame machine —
    // declines them; see `asyncEngineClaims` in select.ts). `await`
    // lowers per lane below. `async.return` / `async.throw` are NOT
    // emitted by from-ast in C-1 (returns stay plain `return` — the raw-T
    // #1796 contract); their settled-`$Promise` mint arms are retained
    // for C-3, where the IR lowers engine-activated functions onto the
    // frame machine and returns settle the frame's result promise. See
    // plan/issues/1373b-ir-async-cps-lowering.md (Implementation Plan).
    case "async.return": {
      const promiseTypeIdx = resolver.resolvePromiseType?.();
      if (promiseTypeIdx === undefined) {
        throw new Error(
          "ir/lower: async.return requires resolver.resolvePromiseType (#1373b Slice 1) — not wired for this backend",
        );
      }
      // Stack effect: → externref ($Promise wrapped in extern)
      emitter.pushRaw(out, {
        op: "i32.const",
        value: PROMISE_STATE_FULFILLED,
      });
      emitValue(instr.value, out);
      emitter.emitNull({ kind: "val", val: { kind: "externref" } }, out);
      emitter.emitPromiseNew(promiseTypeIdx, out);
      emitter.emitToExternref(out);
      return;
    }
    case "async.throw": {
      const promiseTypeIdx = resolver.resolvePromiseType?.();
      if (promiseTypeIdx === undefined) {
        throw new Error(
          "ir/lower: async.throw requires resolver.resolvePromiseType (#1373b Slice 1) — not wired for this backend",
        );
      }
      // Stack effect: → externref ($Promise wrapped in extern, REJECTED state)
      emitter.pushRaw(out, {
        op: "i32.const",
        value: PROMISE_STATE_REJECTED,
      });
      emitValue(instr.reason, out);
      emitter.emitNull({ kind: "val", val: { kind: "externref" } }, out);
      emitter.emitPromiseNew(promiseTypeIdx, out);
      emitter.emitToExternref(out);
      const dispatch = resolver.resolvePromiseRejectionDispatcher?.();
      if (dispatch !== undefined) {
        const buildPromiseRejectionEvent = resolver.buildPromiseRejectionEvent;
        if (!buildPromiseRejectionEvent) {
          throw new Error("ir/lower: rejection dispatcher requires resolver.buildPromiseRejectionEvent");
        }
        const rejectedScratchPromiseIdx = ensureRejectedScratchPromise();
        const promise = (): NeutralInstr[] => [
          { op: "local.get", index: rejectedScratchPromiseIdx },
          { op: "value.to_object" },
          { op: "object.as", type: promiseTypeIdx },
        ];
        emitter.emitLocalSet(rejectedScratchPromiseIdx, out);
        for (const instruction of buildPromiseRejectionEvent(dispatch, 0, promise(), [
          ...promise(),
          { op: "record.get", type: promiseTypeIdx, field: 1 },
        ]))
          // pushraw-ok(#4376): native WasmGC rejection-event resolver fragment; async.throw is rejected by other backends.
          emitter.pushRaw(out, instruction);
        emitter.emitLocalGet(rejectedScratchPromiseIdx, out);
      }
      return;
    }
    case "await": {
      // (#1373b C-1) Sync-pass-through await, per lane:
      //
      //   - JS-host (no native carrier): IDENTITY — under the legacy
      //     synchronous async model the operand already IS the value (the
      //     #1796 call-site consumption contract owns Promise wrapping),
      //     and host promises are opaque host objects the wasm side cannot
      //     inspect. Mirrors the legacy AwaitExpression passthrough in
      //     expressions.ts.
      //
      //   - Native-`$Promise` carrier (wasi): one-level GUARDED unwrap —
      //     mirrors `emitStandaloneAwaitUnwrap` (expressions.ts) EXACTLY;
      //     keep the two in lockstep. `ref.test $Promise` discriminates: a
      //     non-`$Promise` externref (plain value / null / non-native
      //     thenable) passes through unchanged; a REJECTED `$Promise`
      //     throws its reason (#6995); any other yields its `value` field
      //     (pending → null — the AG0 synchronous-settlement model). Genuine suspension is the ONE
      //     engine's job; engine-activated fns are never IR-claimed
      //     (`asyncEngineClaims` gate in select.ts), so this arm only ever
      //     sees the sync-model population.
      if (resolver.nativePromiseCarrierActive?.() !== true) {
        emitValue(instr.operand, out);
        return;
      }
      const promiseTypeIdx = resolver.resolvePromiseType?.();
      if (promiseTypeIdx === undefined) {
        throw new Error(
          "ir/lower: await on the native-Promise carrier lane requires resolver.resolvePromiseType (#1373b C-1)",
        );
      }
      // #1584 (a0-tail): out-of-subset — raw WasmGC ref.test/if sequence.
      const wasmOut = requireInstrSink(out);
      emitValue(instr.operand, out);
      const awaitScratchPromiseIdx = ensureAwaitScratchPromise();
      wasmOut.push({ op: "local.set", index: awaitScratchPromiseIdx });
      wasmOut.push({ op: "local.get", index: awaitScratchPromiseIdx });
      wasmOut.push({ op: "value.to_object" });
      wasmOut.push({ op: "object.is", type: promiseTypeIdx });
      const dispatch = resolver.resolvePromiseRejectionDispatcher?.();
      const buildPromiseReactionHandled = resolver.buildPromiseReactionHandled;
      if (dispatch !== undefined && !buildPromiseReactionHandled) {
        throw new Error("ir/lower: rejection dispatcher requires resolver.buildPromiseReactionHandled");
      }
      const handled: NeutralInstr[] =
        dispatch !== undefined
          ? buildPromiseReactionHandled!(dispatch, promiseTypeIdx, awaitScratchPromiseIdx, "extern")
          : [
              { op: "local.get", index: awaitScratchPromiseIdx },
              { op: "value.to_object" },
              { op: "object.as", type: promiseTypeIdx },
              { op: "i32.const", value: 1 },
              { op: "record.set", type: promiseTypeIdx, field: 4 },
            ];
      wasmOut.push({
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } as ValType },
        then: [
          ...handled,
          ...rejectedAwaitThrow(awaitScratchPromiseIdx, promiseTypeIdx, resolver.ensureExnTag?.(), func.name),
          { op: "local.get", index: awaitScratchPromiseIdx },
          { op: "value.to_object" },
          { op: "object.as", type: promiseTypeIdx },
          // $Promise field 1 = `value` (externref). See getOrRegisterPromiseType.
          { op: "record.get", type: promiseTypeIdx, field: 1 },
        ],
        else: [{ op: "local.get", index: awaitScratchPromiseIdx }],
      });
      return;
    }
    default:
      unhandledInstruction(instr, "emitAsyncInstr");
  }
}
