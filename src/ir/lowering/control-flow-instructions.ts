// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Structured control flow: `if` as a value, `if.stmt`, `switch`, and the `while.loop` / `for.loop` pair. Each
 * pushes its frame on `ctx.ctrlStack` around its nested buffers so `br.label` can derive branch depths.
 */
import { i32SwitchTables, type SwitchTable } from "../core/switch-table.js";
import { type IrInstr, type IrValueId, asVal } from "../nodes.js";
import type { BlockType } from "../types.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import type { IrBodyLoweringContext } from "./body-context.js";
import { bufferHasBrLabel } from "../core/labels.js";
import { lowerIrTypeToValType } from "./value-types.js";

/**
 * An arm in its own sink, which every backend's `emitIf` takes, with `value` on the stack at its end. It is one structured
 * Wasm frame, so a `br.label` inside counts a plain frame.
 */
function emitArm<S>(buffer: readonly IrInstr[], value: IrValueId | null, ctx: IrBodyLoweringContext<S>): S {
  const body: S = ctx.emitter.newSink();
  ctx.ctrlStack.push({ kind: "plain" });
  ctx.emitBufferAsStatements(buffer, body);
  if (value !== null) ctx.emitValue(value, body);
  ctx.ctrlStack.pop();
  return body;
}

/**
 * An `if` with a rare arm ends a block of its own, where the backend finds the condition and the arms together
 * (`wasm/physical/rare-arms.ts`).
 */
function emitBranch<S>(
  instr: Extract<IrInstr, { kind: "if" | "if.stmt" }>,
  blockType: BlockType,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  const { emitter, emitValue, ctrlStack } = ctx;
  const [thenValue, elseValue] = instr.kind === "if" ? [instr.thenValue, instr.elseValue] : [null, null];
  const emitInto = (sink: S): void => {
    emitValue(instr.cond, sink);
    const then = emitArm(instr.then, thenValue, ctx);
    emitter.emitIf(blockType, then, emitArm(instr.else, elseValue, ctx), sink, instr.rare);
  };
  if (!instr.rare) {
    emitInto(out);
    return;
  }
  const body: S = emitter.newSink();
  ctrlStack.push({ kind: "plain" });
  emitInto(body);
  ctrlStack.pop();
  emitter.emitBlock(blockType, body, out);
}

/** (#1392) An `if` whose arms each leave the result on the stack. The caller binds it. */
export function emitIfInstr<S>(instr: Extract<IrInstr, { kind: "if" }>, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver } = ctx;
  if (instr.resultType === null) {
    throw new Error(`ir/lower: IrInstrIf without resultType (${func.name})`);
  }
  emitBranch(instr, { kind: "val", type: lowerIrTypeToValType(instr.resultType, resolver, func.name) }, ctx, out);
}

/** (#2952) An `if` without a result. An empty else arm encodes as a bare `if ... end`. */
export function emitIfStatementInstr<S>(
  instr: Extract<IrInstr, { kind: "if.stmt" }>,
  ctx: IrBodyLoweringContext<S>,
  out: S,
): void {
  emitBranch(instr, { kind: "empty" }, ctx, out);
}

/** Leaves to the clause of the i32 in local `index`. Without one, the `last` table leaves for good and others go on. */
function askTable(index: number, { min, clauses }: SwitchTable, noMatch: number, last: boolean): LoweredInstr[] {
  const key: LoweredInstr = { op: "local.get", index };
  if (clauses.length === 1) {
    const test: LoweredInstr[] = [key, { op: "i32.const", value: min }, { op: "i32.eq" }];
    test.push({ op: "br_if", depth: clauses[0]! });
    return last ? [...test, { op: "br", depth: noMatch }] : test;
  }
  const offset: LoweredInstr[] = min === 0 ? [key] : [key, { op: "i32.const", value: min }, { op: "i32.sub" }];
  // A table that is not the last one stands in a block of its own, whose end is the way to the next table.
  const outside = last ? 0 : 1;
  const targets = clauses.map((clause) => outside + (clause ?? noMatch));
  const jump: LoweredInstr[] = [...offset, { op: "br_table", targets, defaultDepth: last ? noMatch : 0 }];
  return last ? jump : [{ op: "block", blockType: { kind: "empty" }, body: jump }];
}

// #2952 slice 4 — switch over literal tests: the block-per-case
// ladder documented on IrInstrSwitch (nodes.ts). Dispatch is an
// eq-chain (or tables for an i32 disc); bodies are laid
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
  const disc = slotWasmIdx(instr.discSlot);
  const tables = discK === "i32" ? i32SwitchTables(instr.tests) : [];
  for (const [i, table] of tables.entries())
    dispatch.push(...askTable(disc, table, noMatchDepth, i === tables.length - 1));
  if (discK === "f64")
    for (const [k, test] of instr.tests.entries()) {
      if (test === null) continue; // default: no comparison
      dispatch.push({ op: "local.get", index: disc }, { op: "f64.const", value: test }, { op: "f64.eq" });
      emitter.emitBrIf(k, dispatch as unknown as S);
    }
  if (tables.length === 0) emitter.emitBr(noMatchDepth, dispatch as unknown as S);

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
