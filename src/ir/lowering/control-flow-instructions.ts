// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Structured control flow: `if` as a value, `if.stmt`, `switch`, and the `while.loop` / `for.loop` pair. Each
 * pushes its frame on `ctx.ctrlStack` around its nested buffers so `br.label` can derive branch depths.
 */
import { denseI32SwitchRange } from "../core/switch-table.js";
import { type IrInstr, type IrValueId, asVal } from "../nodes.js";
import type { BlockType } from "../types.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import type { IrBodyLoweringContext } from "./body-context.js";
import { bufferHasBrLabel } from "./buffer-walks.js";
import { lowerIrTypeToValType } from "./value-types.js";

export function emitIfInstr<S>(instr: Extract<IrInstr, { kind: "if" }>, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue, emitBufferAsStatements, ctrlStack } = ctx;

  // (#1392) Value-producing short-circuiting if/else. Lowers to:
  //   <cond>
  //   if (result T)
  //     <then arm instrs (SSA materialisation rules)>
  //     <emit thenValue tree-style — leaves value on stack>
  //   else
  //     <else arm instrs>
  //     <emit elseValue tree-style>
  //   end
  // Each arm's last stack-top becomes the if-block's result; the
  // outer SSA `result` is bound by the caller's `local.set`
  // (handled by `emitBlockBody` since this instr has a result).
  if (instr.resultType === null) {
    throw new Error(`ir/lower: IrInstrIf without resultType (${func.name})`);
  }
  const armResultType = lowerIrTypeToValType(instr.resultType, resolver, func.name);
  const blockType: BlockType = { kind: "val", type: armResultType };

  // #1584 (a0-tail): the value-producing `if` IS in the bytecode subset
  // (`emitter.emitIf` realizes it on every backend). So each arm is built
  // into its OWN sink via `emitter.newSink()` (type S) and handed to
  // `emitIf`.

  // 1. Emit cond.
  emitValue(instr.cond, out);

  // 2. THEN arm. (#2952 slice 2 — each arm is one structured Wasm
  // frame; push a plain CtrlFrame so any br.label nested in the arm
  // derives the correct depth. Byte-inert for arms without one.)
  const thenBody: S = emitter.newSink();
  ctrlStack.push({ kind: "plain" });
  emitBufferAsStatements(instr.then, thenBody);
  emitValue(instr.thenValue, thenBody);
  ctrlStack.pop();

  // 3. ELSE arm.
  const elseBody: S = emitter.newSink();
  ctrlStack.push({ kind: "plain" });
  emitBufferAsStatements(instr.else, elseBody);
  emitValue(instr.elseValue, elseBody);
  ctrlStack.pop();

  // 4. Wrap in `if (result T) ... else ... end`.
  emitter.emitIf(blockType, thenBody, elseBody, out);
}

// #2952 slice 2 — statement-level if (void arms, else may be empty).
// Each arm is one structured Wasm frame → one plain CtrlFrame so a
// br.label inside an arm counts it toward its depth.
export function emitIfStatementInstr<S>(
  instr: Extract<IrInstr, { kind: "if.stmt" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const { emitter, emitValue, emitBufferAsStatements, ctrlStack } = ctx;

  emitValue(instr.cond, out);
  const thenBody: S = emitter.newSink();
  ctrlStack.push({ kind: "plain" });
  emitBufferAsStatements(instr.then, thenBody);
  ctrlStack.pop();
  const elseBody: S = emitter.newSink();
  if (instr.else.length > 0) {
    ctrlStack.push({ kind: "plain" });
    emitBufferAsStatements(instr.else, elseBody);
    ctrlStack.pop();
  }
  // Empty-else encodes as a bare `if ... end` (binary.ts omits the
  // else opcode for an empty arm under an empty blocktype).
  emitter.emitIf({ kind: "empty" }, thenBody, elseBody, out);
}

// #2952 slice 4 — switch over literal tests: the block-per-case
// ladder documented on IrInstrSwitch (nodes.ts). Dispatch is an
// eq-chain (or br_table for a dense-int i32 disc); bodies are laid
// out in source order so fallthrough is the natural block exit.
export function emitSwitchInstr<S>(
  instr: Extract<IrInstr, { kind: "switch" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const { func, emitter, emitValue, typeOf, slotWasmIdx, requireInstrSink, emitBufferAsStatements, ctrlStack } = ctx;

  // #1584 (a0-tail): out-of-subset — the dispatch chain embeds raw
  // i32/f64 consts + br_table, so S = Instr[] (same idiom as the
  // forof.* arms; the bytecode backend rejects `switch` in legality).
  requireInstrSink(out);
  const n = instr.bodies.length;
  // Evaluate the discriminant exactly once into its slot (§14.12.9).
  emitValue(instr.disc, out);
  emitter.emitLocalSet(slotWasmIdx(instr.discSlot), out);
  if (n === 0) return; // `switch (x) {}` — disc side effects only

  const discT = typeOf(instr.disc);
  const discK = asVal(discT)?.kind;
  if (discK !== "i32" && discK !== "f64") {
    throw new Error(`ir/lower: switch disc must be i32/f64, got ${discT.kind} (${func.name})`);
  }
  const defaultIdx = instr.tests.findIndex((t) => t === null);
  // From inside the dispatch (innermost) block: br k lands at the
  // start of bodies[k]; br n exits the switch entirely.
  const noMatchDepth = defaultIdx >= 0 ? defaultIdx : n;

  const dispatch: LoweredInstr[] = [];
  // br_table fast path: i32 disc, every test an int32, dense span.
  const range = discK === "i32" ? denseI32SwitchRange(instr.tests) : null;
  if (range) {
    const { min, span } = range;
    const targets: number[] = new Array(span).fill(noMatchDepth);
    for (let k = 0; k < instr.tests.length; k++) {
      const t = instr.tests[k];
      if (t === null) continue;
      // First matching clause wins on duplicate tests (source order).
      if (targets[t - min] === noMatchDepth) targets[t - min] = k;
    }
    dispatch.push({ op: "local.get", index: slotWasmIdx(instr.discSlot) });
    if (min !== 0) {
      dispatch.push({ op: "i32.const", value: min });
      dispatch.push({ op: "i32.sub" });
    }
    dispatch.push({ op: "br_table", targets, defaultDepth: noMatchDepth });
  } else {
    for (let k = 0; k < instr.tests.length; k++) {
      const t = instr.tests[k]!;
      if (t === null) continue; // default: no comparison
      if (discK === "i32" && !Number.isInteger(t)) continue; // can never match an i32 disc
      dispatch.push({ op: "local.get", index: slotWasmIdx(instr.discSlot) });
      if (discK === "i32") {
        dispatch.push({ op: "i32.const", value: t });
        dispatch.push({ op: "i32.eq" });
      } else {
        dispatch.push({ op: "f64.const", value: t });
        dispatch.push({ op: "f64.eq" });
      }
      emitter.emitBrIf(k, dispatch as unknown as S);
    }
    emitter.emitBr(noMatchDepth, dispatch as unknown as S);
  }

  // Wrap the ladder inside-out; body k sits after block bk's end.
  // ctrl frames while emitting body k: the exit break-frame plus one
  // plain per still-open case block (b(k+1)..b(n-1)) — popped one per
  // step so depths derived by resolveBrLabel stay exact.
  ctrlStack.push({ kind: "break", label: instr.breakLabel });
  for (let i = 0; i < n - 1; i++) ctrlStack.push({ kind: "plain" });
  let cur: LoweredInstr[] = dispatch;
  for (let k = 0; k < n; k++) {
    const wrapped: LoweredInstr[] = [];
    emitter.emitBlock({ kind: "empty" }, cur as unknown as S, wrapped as unknown as S);
    emitBufferAsStatements(instr.bodies[k]!, wrapped as unknown as S);
    if (k < n - 1) ctrlStack.pop(); // close b(k+1)'s plain frame
    cur = wrapped;
  }
  ctrlStack.pop(); // break frame
  emitter.emitBlock({ kind: "empty" }, cur as unknown as S, out);
}

// Slice 12 (#1280) — generic structured loops. Both kinds emit
//   block { loop { <cond>; <push condValue>; i32.eqz; br_if 1;
//                  <body>; <update?>; br 0 } }
// The body / cond / update buffers each follow the same
// SSA-materialisation rules as `forof.vec.body` (cross-block
// values get pre-materialised; void / intra-block-only values
// are emitted in place).
export function emitLoopInstr<S>(
  instr: Extract<IrInstr, { kind: "while.loop" | "for.loop" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const { emitter, emitValue, emitBufferAsStatements, storeValues, ctrlStack } = ctx;
  const params = (instr.params ?? []).map((param) => param.result!);
  /** All values are on the stack before the first parameter changes, so one may be the old value of another one. */
  const enterPass = (values: readonly IrValueId[] | undefined, sink: S): void => {
    for (const value of values ?? []) emitValue(value, sink);
    storeValues(params, sink);
  };
  enterPass(instr.inits, out);

  // #3297: generic structured-control-flow path. Nested buffers stay in
  // the backend's own sink type; no raw Instr[] or Wasm-only eqz push is
  // required for scalar loops.
  const loopBody: S = emitter.newSink();

  // #2952 slice 1 — `do { body } while (cond)` is a post-test loop:
  // the body runs BEFORE the first cond check (runs at least once). It
  // reuses the `while.loop` kind with `postCond: true`; only the
  // emission order flips (body → cond-check), so the wrapping
  // `block { loop { ... br 0 } }` and the `br_if 1` exit are identical.
  const postTest = instr.kind === "while.loop" && instr.postCond === true;

  // #2952 slice 2 — CtrlFrames for the two frames this arm opens
  // (outer `block` = break target; inner `loop`). For a pre-test
  // `while`, br-to-loop re-evaluates the cond, so the loop frame IS
  // the continue target. For post-test (do-while) and `for`, a
  // continue must fall into the cond / update code that runs AFTER
  // the body, so the body is wrapped in a dedicated `block` (the
  // continue target) — emitted only when the body actually contains
  // a continue for this loop, keeping continue-free loops
  // byte-identical to the slice-1 emission. (#9053) The parameters of a loop
  // get their next values there as well.
  const label = instr.loopLabel;
  const preTestWhile = instr.kind === "while.loop" && !postTest && params.length === 0;
  const needsContinueBlock = label !== undefined && !preTestWhile && bufferHasBrLabel(instr.body, label, "continue");
  ctrlStack.push(label !== undefined ? { kind: "break", label } : { kind: "plain" });
  ctrlStack.push(preTestWhile && label !== undefined ? { kind: "continue", label } : { kind: "plain" });
  const emitLoopBodyStatements = (): void => {
    if (needsContinueBlock) {
      const bodyOps: S = emitter.newSink();
      ctrlStack.push({ kind: "continue", label: label! });
      emitBufferAsStatements(instr.body, bodyOps);
      ctrlStack.pop();
      emitter.emitBlock({ kind: "empty" }, bodyOps, loopBody);
    } else {
      emitBufferAsStatements(instr.body, loopBody);
    }
  };

  if (postTest) {
    // Post-test: body first, then evaluate cond and exit if falsy.
    // 1. Body instructions (continue falls through to the cond).
    emitLoopBodyStatements();
    // 2. Cond instructions (re-evaluated each iteration, after body).
    emitBufferAsStatements(instr.cond, loopBody);
    // 3. Push the cond value, invert (i32.eqz), then br_if 1 to exit.
    emitValue(instr.condValue, loopBody);
    emitter.emitUnary("i32.eqz", loopBody);
    emitter.emitBrIf(1, loopBody);
  } else {
    // Pre-test (`while` / `for`): cond first, exit before running body.
    // 1. Cond instructions (re-evaluated each iteration).
    emitBufferAsStatements(instr.cond, loopBody);

    // 2. Push the cond value, invert (i32.eqz), then br_if 1 to exit.
    //    #1584 (a3): the control-flow ops route through the trait.
    emitValue(instr.condValue, loopBody);
    emitter.emitUnary("i32.eqz", loopBody);
    emitter.emitBrIf(1, loopBody);

    // 3. Body instructions (for `for`, continue falls to the update).
    emitLoopBodyStatements();

    // 4. Update instructions (for-loop only — empty array for while).
    if (instr.kind === "for.loop") {
      emitBufferAsStatements(instr.update, loopBody);
    }
  }

  // 5. Continue back to the loop header with the next values of the parameters.
  enterPass(instr.nexts, loopBody);
  emitter.emitBr(0, loopBody);
  ctrlStack.pop(); // loop frame
  ctrlStack.pop(); // break frame

  // 6. Wrap in `block { loop { ... } }` via the trait (#1584 a3).
  const loopWrap: S = emitter.newSink();
  emitter.emitLoop({ kind: "empty" }, loopBody, loopWrap);
  emitter.emitBlock({ kind: "empty" }, loopWrap, out);
}
