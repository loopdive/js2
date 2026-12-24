// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `for...of` over a vec (counted loop), over an iterator object, and over a native string.
 */
import type { IrInstr } from "../nodes.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import { type IrBodyLoweringContext, requirePreparedProvider } from "./body-context.js";
import { bufferHasBrLabel } from "./buffer-walks.js";

export function emitForOfVecInstr<S>(
  instr: Extract<IrInstr, { kind: "forof.vec" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const {
    func,
    emitter,
    emitValue,
    typeOf,
    resolveVecType,
    slotWasmIdx,
    requireInstrSink,
    emitBufferAsStatements,
    ctrlStack,
  } = ctx;

  // The forof.vec instr is statement-level (result: null); `emitBlockBody`
  // emits a void-producing instr as a unit, so the whole loop is emitted here.
  const vec = resolveVecType(typeOf(instr.vec));
  if (!vec) throw new Error(`ir/lower: resolver cannot lower vec for forof.vec (${func.name})`);

  // #1584 (a0-tail): this arm structurally embeds an `Instr[]` loop body
  // into a raw WasmGC `{op:"block",body:[{op:"loop"...}]}` — WasmGC-only
  // until the control-flow family (§2a a3) migrates. Assert S = Instr[].
  const wasmOut = requireInstrSink(out);

  // Push the vec ref.
  emitValue(instr.vec, out);
  // Save to vec slot.
  wasmOut.push({ op: "local.set", index: slotWasmIdx(instr.vecSlot) });

  // length = vec.length
  wasmOut.push({ op: "local.get", index: slotWasmIdx(instr.vecSlot) });
  emitter.emitVecLen(vec, out);
  wasmOut.push({ op: "local.set", index: slotWasmIdx(instr.lengthSlot) });

  // data = vec.data
  wasmOut.push({ op: "local.get", index: slotWasmIdx(instr.vecSlot) });
  emitter.emitVecDataPtr(vec, out);
  wasmOut.push({ op: "local.set", index: slotWasmIdx(instr.dataSlot) });

  // counter = 0
  wasmOut.push({ op: "i32.const", value: 0 });
  wasmOut.push({
    op: "local.set",
    index: slotWasmIdx(instr.counterSlot),
  });

  // #2952 slice 2 — frames: outer block = break target; loop frame is
  // plain (the counter-advance runs AFTER the body, so a continue
  // targets a dedicated body-wrapping block that falls into it —
  // emitted only when the body contains a continue for this loop).
  const label = instr.loopLabel;
  const needsContinueBlock = label !== undefined && bufferHasBrLabel(instr.body, label, "continue");
  ctrlStack.push(label !== undefined ? { kind: "break", label } : { kind: "plain" });
  ctrlStack.push({ kind: "plain" });

  // Build loop body Wasm ops by recursively emitting body instrs.
  const loopBody: LoweredInstr[] = [];
  // if (counter >= length) br 1 (exit)
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.counterSlot),
  });
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.lengthSlot),
  });
  loopBody.push({ op: "i32.ge_s" });
  // #1584 (a3): control-flow ops route through the trait.
  emitter.emitBrIf(1, loopBody as unknown as S);

  // element = data[counter]
  loopBody.push({ op: "local.get", index: slotWasmIdx(instr.dataSlot) });
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.counterSlot),
  });
  // `loopBody` is an Instr[] sub-buffer; the arm has asserted S = Instr[]
  // (via requireInstrSink) so the cast to S is sound (#1584 §2a).
  emitter.emitElemGet(vec, loopBody as unknown as S, true); // The counter is below the length read with `data`.
  loopBody.push({
    op: "local.set",
    index: slotWasmIdx(instr.elementSlot),
  });

  // Body instrs (continue block falls through to the counter advance).
  if (needsContinueBlock) {
    const bodyOps: LoweredInstr[] = [];
    ctrlStack.push({ kind: "continue", label: label! });
    emitBufferAsStatements(instr.body, bodyOps as unknown as S);
    ctrlStack.pop();
    emitter.emitBlock({ kind: "empty" }, bodyOps as unknown as S, loopBody as unknown as S);
  } else {
    emitBufferAsStatements(instr.body, loopBody as unknown as S);
  }

  // counter = counter + 1
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.counterSlot),
  });
  loopBody.push({ op: "i32.const", value: 1 });
  loopBody.push({ op: "i32.add" });
  loopBody.push({
    op: "local.set",
    index: slotWasmIdx(instr.counterSlot),
  });

  // br 0 (continue)
  emitter.emitBr(0, loopBody as unknown as S);
  ctrlStack.pop(); // loop frame
  ctrlStack.pop(); // break frame

  // Wrap in block { loop { ... } } via the trait (#1584 a3).
  const loopWrap: LoweredInstr[] = [];
  emitter.emitLoop({ kind: "empty" }, loopBody as unknown as S, loopWrap as unknown as S);
  emitter.emitBlock({ kind: "empty" }, loopWrap as unknown as S, wasmOut as unknown as S);
}

export function emitForOfIterInstr<S>(
  instr: Extract<IrInstr, { kind: "forof.iter" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const { resolver, emitter, emitValue, slotWasmIdx, requireInstrSink, emitBufferAsStatements, ctrlStack } = ctx;

  // Mirror of forof.vec but using the iterator protocol. The lowerer
  // emits the `block { loop { ... } }` Wasm pattern documented on
  // `IrInstrForOfIter` in `nodes.ts`.
  const iteratorIdx = resolver.resolveFunc(irRuntimeFuncRef("__iterator"));
  const iteratorNextIdx = resolver.resolveFunc(irRuntimeFuncRef("__iterator_next"));
  const iteratorReturnIdx = resolver.resolveFunc(irRuntimeFuncRef("__iterator_return"));

  // #1584 (a0-tail): out-of-subset (embeds an Instr[] loop body). S = Instr[].
  const wasmOut = requireInstrSink(out);

  // iter = __iterator(iterable)
  emitValue(instr.iterable, out);
  wasmOut.push({ op: "call", funcIdx: iteratorIdx });
  wasmOut.push({ op: "local.set", index: slotWasmIdx(instr.iterSlot) });

  // #2952 slice 2 — frames: outer block = break target (a break lands
  // just past the block, i.e. AT the __iterator_return close call
  // below — spec-correct IteratorClose on abrupt exit, §14.7.5); the
  // loop frame is the continue target (br-to-loop re-runs
  // __iterator_next — the advance happens at the loop top, so no
  // body-wrapping block is needed).
  const label = instr.loopLabel;
  // (slice 3) The break frame carries the iter slot so a br.label
  // CROSSING this loop (labeled break/continue of an outer loop)
  // closes the iterator on its way out.
  const iterCloseSlot = slotWasmIdx(instr.iterSlot);
  ctrlStack.push(label !== undefined ? { kind: "break", label, iterCloseSlot } : { kind: "plain", iterCloseSlot });
  ctrlStack.push(label !== undefined ? { kind: "continue", label } : { kind: "plain" });

  // Build loop body Wasm ops.
  const loopBody: LoweredInstr[] = [];
  // __iterator_next(iter) → (i32 done, externref value) [multi-value]
  // (#1620 v2). Results push left-to-right ⇒ value (externref) is on top,
  // done (i32) below. Pop value into the element slot first, then done is
  // on top for the br_if exit test — no $IteratorResult struct round-trip.
  loopBody.push({ op: "local.get", index: slotWasmIdx(instr.iterSlot) });
  loopBody.push({ op: "call", funcIdx: iteratorNextIdx });
  loopBody.push({
    op: "local.set",
    index: slotWasmIdx(instr.elementSlot),
  }); // externref value (top)
  // if (done) br 1 (exit) — done (i32) is now on top of the stack
  // #1584 (a3): control-flow ops route through the trait.
  emitter.emitBrIf(1, loopBody as unknown as S);

  // Body instrs (same materialisation pattern as forof.vec).
  emitBufferAsStatements(instr.body, loopBody as unknown as S);

  // br 0 (continue)
  emitter.emitBr(0, loopBody as unknown as S);
  ctrlStack.pop(); // loop frame
  ctrlStack.pop(); // break frame

  // block { loop { ... } } via the trait (#1584 a3).
  const loopWrap: LoweredInstr[] = [];
  emitter.emitLoop({ kind: "empty" }, loopBody as unknown as S, loopWrap as unknown as S);
  emitter.emitBlock({ kind: "empty" }, loopWrap as unknown as S, wasmOut as unknown as S);

  // Loop-exit close: iter.return(iter). Runs on normal exit
  // (done=true) AND on `break` (#2952 slice 2 — the break br targets
  // the wrapping block, landing exactly here — IteratorClose §14.7.5).
  wasmOut.push({ op: "local.get", index: slotWasmIdx(instr.iterSlot) });
  wasmOut.push({ op: "call", funcIdx: iteratorReturnIdx });
}

// Slice 6 part 4 (#1183) — string for-of (native-strings mode).
// Counter loop with `__str_charAt(str, i)`. The from-ast layer
// ensures this case only runs in native-strings mode (host-strings
// mode falls through to forof.iter).
export function emitForOfStringInstr<S>(
  instr: Extract<IrInstr, { kind: "forof.string" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const {
    func,
    resolver,
    emitter,
    emitValue,
    typeOf,
    slotWasmIdx,
    requireInstrSink,
    emitBufferAsStatements,
    ctrlStack,
  } = ctx;

  // (#1470) __str_charAt_cp — the code-POINT charAt. §22.1.5.1 String
  // iteration yields code points: a well-formed surrogate pair is ONE
  // 2-code-unit element. The cursor advances by the element's `len`
  // (1, or 2 for a pair) below instead of a fixed +1.
  // (#3526 F2-S1) Fail closed rather than re-deciding the symbol here.
  // `attachIrStringSupport` attaches this provider UNCONDITIONALLY for
  // every `forof.string` (`string-support.ts` — the kind is in the
  // provider-attaching branch and `irStringCallableProviderRef` never
  // returns `undefined` for it), and `prepareStrings` runs that pass over
  // every healthy owner. The linear adapter cannot reach this case at all:
  // `forof.string` is absent from its instruction allowlist
  // (`backend/legality.ts`), so it demotes at the lowering boundary. The
  // retired `?? irIntrinsicFuncRef(...)` fallback was therefore dead, and
  // a missing attachment must demote ONE owner, not silently mint a body.
  const charAtIdx = resolver.resolveFunc(requirePreparedProvider(instr.provider, "forof.string", func.name));
  // The AnyString struct's `len` field is at index 0 (matches
  // `nativeStringType` in src/codegen/native-strings.ts).
  // We recover the typeIdx from the SSA value's IrType — must be
  // string-typed (resolveString() produces (ref $AnyString) in
  // native mode). The lowerer reads the resultType off the
  // defining instr or param.
  const strIrT = typeOf(instr.str);
  if (strIrT.kind !== "string") {
    throw new Error(`ir/lower: forof.string str must be IrType.string, got ${strIrT.kind} (${func.name})`);
  }
  const strRef = resolver.resolveString?.();
  if (!strRef || strRef.kind !== "ref") {
    throw new Error(`ir/lower: forof.string requires native-strings (resolveString()=ref) (${func.name})`);
  }
  const anyStrTypeIdx = (strRef as { typeIdx: number }).typeIdx;

  // #1584 (a0-tail): out-of-subset (embeds an Instr[] loop body). S = Instr[].
  const wasmOut = requireInstrSink(out);

  // #2952 slice 2 — frames: outer block = break target; loop frame is
  // plain (the code-point cursor advance runs AFTER the body, so a
  // continue targets a dedicated body-wrapping block — emitted only
  // when the body contains a continue for this loop).
  const label = instr.loopLabel;
  const needsContinueBlock = label !== undefined && bufferHasBrLabel(instr.body, label, "continue");
  ctrlStack.push(label !== undefined ? { kind: "break", label } : { kind: "plain" });
  ctrlStack.push({ kind: "plain" });

  // <emit str>; local.set <strSlot>
  emitValue(instr.str, out);
  wasmOut.push({ op: "local.set", index: slotWasmIdx(instr.strSlot) });

  // length = str.len  (struct field 0)
  wasmOut.push({ op: "local.get", index: slotWasmIdx(instr.strSlot) });
  wasmOut.push({ op: "record.get", type: anyStrTypeIdx, field: 0 });
  wasmOut.push({ op: "local.set", index: slotWasmIdx(instr.lengthSlot) });

  // counter = 0
  wasmOut.push({ op: "i32.const", value: 0 });
  wasmOut.push({
    op: "local.set",
    index: slotWasmIdx(instr.counterSlot),
  });

  // Build loop body Wasm ops.
  const loopBody: LoweredInstr[] = [];
  // if (counter >= length) br 1 (exit)
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.counterSlot),
  });
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.lengthSlot),
  });
  loopBody.push({ op: "i32.ge_s" });
  // #1584 (a3): control-flow ops route through the trait.
  emitter.emitBrIf(1, loopBody as unknown as S);

  // element = __str_charAt_cp(str, counter)
  loopBody.push({ op: "local.get", index: slotWasmIdx(instr.strSlot) });
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.counterSlot),
  });
  loopBody.push({ op: "call", funcIdx: charAtIdx });
  loopBody.push({
    op: "local.set",
    index: slotWasmIdx(instr.elementSlot),
  });

  // Body instrs (same materialisation pattern as forof.vec/forof.iter;
  // continue block falls through to the cursor advance below).
  if (needsContinueBlock) {
    const bodyOps: LoweredInstr[] = [];
    ctrlStack.push({ kind: "continue", label: label! });
    emitBufferAsStatements(instr.body, bodyOps as unknown as S);
    ctrlStack.pop();
    emitter.emitBlock({ kind: "empty" }, bodyOps as unknown as S, loopBody as unknown as S);
  } else {
    emitBufferAsStatements(instr.body, loopBody as unknown as S);
  }

  // counter = counter + element.len — the element is the whole code
  // point (1 code unit, or 2 for a surrogate pair), and it is never
  // empty inside the bounds-checked loop, so this always advances.
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.counterSlot),
  });
  loopBody.push({
    op: "local.get",
    index: slotWasmIdx(instr.elementSlot),
  });
  loopBody.push({ op: "record.get", type: anyStrTypeIdx, field: 0 });
  loopBody.push({ op: "i32.add" });
  loopBody.push({
    op: "local.set",
    index: slotWasmIdx(instr.counterSlot),
  });

  // br 0 (continue)
  emitter.emitBr(0, loopBody as unknown as S);
  ctrlStack.pop(); // loop frame
  ctrlStack.pop(); // break frame

  // block { loop { ... } } via the trait (#1584 a3).
  const loopWrap: LoweredInstr[] = [];
  emitter.emitLoop({ kind: "empty" }, loopBody as unknown as S, loopWrap as unknown as S);
  emitter.emitBlock({ kind: "empty" }, loopWrap as unknown as S, wasmOut as unknown as S);
}
