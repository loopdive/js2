// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Bodies of the native RegExp engine's matcher: `__regex_class_match` and the
 * backtracking VM `__regex_run`. The start-position scan that drives the VM
 * is `regexp-search-body.ts`.
 *
 * A builder takes only what the surrounding module owns (type, function and
 * global indices) and returns the locals and instructions, so the legacy
 * emitter and a Prepared-path binding register the same function.
 */
import {
  INSTR_WIDTH,
  LOOKAROUND_READ_ONLY,
  ReOp,
  REGEX_STEP_CAP,
  REGEX_STEP_CAP_LEN_SATURATION,
  REGEX_STEP_CAP_PER_UNIT,
} from "../../contracts/regexp-bytecode.js";
import {
  inc,
  eq,
  lt,
  xor,
  and,
  andThen,
  c,
  eqz,
  ge,
  get,
  if_,
  ne,
  or,
  set,
  shrU,
  sub,
  tee,
} from "./regexp-pattern-compiler/dsl.js";
import type { LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  type RegExpRunOperands,
  advance1,
  anchorArm,
  anyArm,
  backrefArm,
  classArm,
  clearArm,
  cpClassArm,
  foldCh,
  frameField,
  lookaroundArm,
  readProg,
  progressArm,
  protectCaptures,
  restoreCaps,
  runLocals,
  saveArm,
  saveAlternative,
  wboundArm,
  // the frame locals the loop shares with the arms
  A,
  B,
  BUDGET,
  CAP_USED,
  CH,
  DIR,
  ENTRYPC,
  FAILED,
  FRAME,
  INB,
  OP,
  PC,
  PENDING_PC,
  PENDING_SP,
  PROG,
  SDATA,
  SLEN,
  SNAP,
  SOFF,
  SP,
  STACK,
  START,
  STEPS,
  TMPI,
  TOP,
} from "./regexp-vm-arms.js";

/** Shared VM signatures for physical reservations and direct registration. */
export function regExpVmSignatures<R>(refs: { readonly i32Array: R; readonly stringData: R }) {
  const { i32Array, stringData } = refs;
  const i32 = { kind: "i32" } as const;
  const program = [i32Array, i32Array, i32, stringData, i32, i32, i32]; // prog, classes, slots, data, offset, length, start
  return {
    classMatch: { params: [i32Array, i32, i32, i32], results: [i32] },
    run: { params: [...program, i32Array, i32, i32], results: [i32] }, // captures, entry PC, direction
    search: { params: [...program, i32, i32Array], results: [i32] }, // sticky, captures
  };
}

export interface RegExpVmBody {
  locals: LocalDef[];
  body: NeutralInstr[];
}

export interface RegExpClassMatchOperands {
  /** `array (mut i32)`: the class table. */
  i32ArrayTypeIdx: TypeHandle;
}

/**
 * `__regex_class_match(classTable, offset, c, negated) -> i32`.
 *
 * Binary-searches the sorted run-length range table for one class and returns
 * 1/0. Mirrors `classMatch` in vm.ts.
 */
export function buildRegExpClassMatchBody(operands: Readonly<RegExpClassMatchOperands>): RegExpVmBody {
  const { i32ArrayTypeIdx: i32Arr } = operands;
  // params: table(0), offset(1), c(2), negated(3)
  // locals: mid(4), loIndex(5), hiIndex(6), inside(7), lo(8), hi(9)
  const TABLE = 0,
    OFFSET = 1,
    C = 2,
    NEG = 3;
  const MID = 4,
    LO_INDEX = 5,
    HI_INDEX = 6,
    INSIDE = 7,
    LO = 8,
    HI = 9;
  const body: NeutralInstr[] = [
    // loIndex = 0; hiIndex = table[offset] - 1; inside = 0
    { op: "i32.const", value: 0 },
    { op: "local.set", index: LO_INDEX },
    { op: "local.get", index: TABLE },
    { op: "local.get", index: OFFSET },
    { op: "sequence.get", type: i32Arr },
    { op: "i32.const", value: 1 },
    { op: "i32.sub" },
    { op: "local.set", index: HI_INDEX },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: INSIDE },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // if loIndex > hiIndex: break
            { op: "local.get", index: LO_INDEX },
            { op: "local.get", index: HI_INDEX },
            { op: "i32.gt_s" },
            { op: "br_if", depth: 1 },
            // mid = loIndex + ((hiIndex - loIndex) >> 1)
            { op: "local.get", index: LO_INDEX },
            { op: "local.get", index: HI_INDEX },
            { op: "local.get", index: LO_INDEX },
            { op: "i32.sub" },
            { op: "i32.const", value: 1 },
            { op: "i32.shr_u" },
            { op: "i32.add" },
            { op: "local.set", index: MID },
            // lo/hi = table[offset + 1 + 2*mid + {0,1}]
            { op: "local.get", index: TABLE },
            { op: "local.get", index: OFFSET },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.get", index: MID },
            { op: "i32.const", value: 2 },
            { op: "i32.mul" },
            { op: "i32.add" },
            { op: "sequence.get", type: i32Arr },
            { op: "local.set", index: LO },
            { op: "local.get", index: TABLE },
            { op: "local.get", index: OFFSET },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.get", index: MID },
            { op: "i32.const", value: 2 },
            { op: "i32.mul" },
            { op: "i32.add" },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "sequence.get", type: i32Arr },
            { op: "local.set", index: HI },
            // c < lo => hiIndex = mid - 1
            { op: "local.get", index: C },
            { op: "local.get", index: LO },
            { op: "i32.lt_s" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: MID },
                { op: "i32.const", value: 1 },
                { op: "i32.sub" },
                { op: "local.set", index: HI_INDEX },
              ],
              else: [
                // c > hi => loIndex = mid + 1; otherwise found.
                { op: "local.get", index: C },
                { op: "local.get", index: HI },
                { op: "i32.gt_s" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    { op: "local.get", index: MID },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: LO_INDEX },
                  ],
                  else: [
                    { op: "i32.const", value: 1 },
                    { op: "local.set", index: INSIDE },
                    { op: "br", depth: 3 },
                  ],
                },
              ],
            },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // result = negated ? !inside : inside
    { op: "local.get", index: NEG },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "local.get", index: INSIDE }, { op: "i32.eqz" }],
      else: [{ op: "local.get", index: INSIDE }],
    },
  ];
  return {
    locals: [
      { name: "mid", type: { kind: "i32" } },
      { name: "loIndex", type: { kind: "i32" } },
      { name: "hiIndex", type: { kind: "i32" } },
      { name: "inside", type: { kind: "i32" } },
      { name: "lo", type: { kind: "i32" } },
      { name: "hi", type: { kind: "i32" } },
    ],
    body,
  };
}

/** Initial backtrack-stack capacity (frames). Grows on demand. */
const INITIAL_STACK_CAP = 64;

/** `__regex_run`'s result when a linear-safe program exhausted its step budget. */
export const REGEXP_RUN_BUDGET_EXHAUSTED = -1;

/**
 * STACK = the pooled backtrack stack, or a fresh one of INITIAL_STACK_CAP frames; CAP_USED = its length. See
 * `typedLocalJoins` for why the legacy module keeps the per-arm form.
 */
function stackCheckout(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  const { frameArrayTypeIdx: frameArrIdx, stackPoolGlobalIdx } = operands;
  const pooled: NeutralInstr[] = [{ op: "global.get", index: stackPoolGlobalIdx }, { op: "object.non_null" }];
  const release: NeutralInstr[] = [
    { op: "object.null", type: frameArrIdx },
    { op: "global.set", index: stackPoolGlobalIdx },
  ];
  const fresh: NeutralInstr[] = [
    { op: "i32.const", value: INITIAL_STACK_CAP },
    { op: "sequence.new_default", type: frameArrIdx },
  ];
  const isEmpty: NeutralInstr[] = [{ op: "global.get", index: stackPoolGlobalIdx }, { op: "object.is_null" }];
  if (!operands.typedLocalJoins)
    return [
      ...isEmpty,
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          ...fresh,
          { op: "local.set", index: STACK },
          { op: "i32.const", value: INITIAL_STACK_CAP },
          { op: "local.set", index: CAP_USED },
        ],
        else: [
          ...pooled,
          { op: "local.set", index: STACK },
          { op: "local.get", index: STACK },
          { op: "sequence.length" },
          { op: "local.set", index: CAP_USED },
          ...release,
        ],
      },
    ];
  return [
    ...isEmpty,
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "ref", typeIdx: frameArrIdx } },
      then: fresh,
      else: [...pooled, ...release],
    },
    { op: "local.tee", index: STACK },
    { op: "sequence.length" },
    { op: "local.set", index: CAP_USED },
  ];
}

function currentUnit(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  const { strDataTypeIdx: strDataIdx } = operands;
  return [
    // Direction-aware bounds + unit read (#1911):
    // inb = dir>0 ? sp<slen : sp>0
    { op: "local.get", index: DIR },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "local.get", index: SP }, { op: "local.get", index: SLEN }, { op: "i32.lt_s" }],
      else: [{ op: "local.get", index: SP }, { op: "i32.const", value: 0 }, { op: "i32.gt_s" }],
    },
    { op: "local.set", index: INB },
    // ch = inb ? strData[soff + sp + (dir>0 ? 0 : -1)] : -1
    // The offset term is (dir-1)>>1: +1 → 0, -1 → -1.
    { op: "local.get", index: INB },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "local.get", index: SDATA },
        { op: "local.get", index: SOFF },
        { op: "local.get", index: SP },
        { op: "i32.add" },
        { op: "local.get", index: DIR },
        { op: "i32.const", value: 1 },
        { op: "i32.sub" },
        { op: "i32.const", value: 1 },
        { op: "i32.shr_s" },
        { op: "i32.add" },
        { op: "sequence.get_unsigned", type: strDataIdx },
      ],
      else: [{ op: "i32.const", value: -1 }],
    },
    { op: "local.set", index: CH },
  ];
}

// SAVE consumes no input. When the following CHAR fails, the saved value
// cannot reach a successful path. Keep the two step charges, including
// the normal budget handoff when only one step remains.
function executeStep(operands: Readonly<RegExpRunOperands>, spill: NeutralInstr[]): NeutralInstr[] {
  const ordinary = [...spill, ...dispatch(operands)];
  if (operands.deferBacktrackFrames === false) return ordinary;
  const next = (word: number) => readProg(operands.i32ArrayTypeIdx, INSTR_WIDTH + word);
  const miss = andThen(
    eq(get(OP), c(ReOp.SAVE)),
    andThen(eq(next(0), c(ReOp.CHAR)), and(lt(get(STEPS), get(BUDGET)), ne(get(CH), next(1)))),
  );
  return if_(miss, [...inc(STEPS), ...set(FAILED, c(1))], ordinary);
}

/** Each opcode advances PC, fails the attempt or returns a match. */
function dispatch(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  return [
    // if op == CHAR
    { op: "local.get", index: OP },
    { op: "i32.const", value: ReOp.CHAR },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // matched = inb && ch==a
        { op: "local.get", index: INB },
        { op: "local.get", index: CH },
        { op: "local.get", index: A },
        { op: "i32.eq" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: advance1(),
          else: [
            { op: "i32.const", value: 1 },
            { op: "local.set", index: FAILED },
          ],
        },
      ],
      else: [
        // if op == CHARI
        { op: "local.get", index: OP },
        { op: "i32.const", value: ReOp.CHARI },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            // fold ch (A-Z -> a-z) then compare to a
            { op: "local.get", index: INB },
            { op: "local.get", index: CH },
            ...foldCh(),
            { op: "local.get", index: A },
            { op: "i32.eq" },
            { op: "i32.and" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: advance1(),
              else: [
                { op: "i32.const", value: 1 },
                { op: "local.set", index: FAILED },
              ],
            },
          ],
          else: dispatchTail(operands),
        },
      ],
    },
  ];
}

function splitArm(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  const save =
    operands.deferBacktrackFrames === false
      ? saveAlternative(operands, B, SP)
      : [...set(PENDING_PC, get(B)), ...set(PENDING_SP, get(SP))];
  return [...save, ...set(PC, get(A))];
}

// A new choice replaces the pending target. SAVE, CLEAR and recursive
// assertions can change captures. No other instruction overwrites either.
const SPILL_OPS = (1 << ReOp.SPLIT) | (1 << ReOp.SAVE) | (1 << ReOp.CLEAR) | (1 << ReOp.LOOKAROUND);

function popFrame(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  const { frameTypeIdx: type, frameArrayTypeIdx, stackPoolGlobalIdx } = operands;
  const snap = set(SNAP, frameField(type, 2));
  const restore =
    operands.deferBacktrackFrames === false
      ? [...snap, ...restoreCaps(operands)]
      : if_(lt(get(PC), c(0)), [...set(PC, xor(get(PC), c(-1))), ...snap, ...restoreCaps(operands, "saved")]);
  return [
    ...if_(
      [...get(TOP), { op: "i32.eqz" }],
      [...get(STACK), { op: "global.set", index: stackPoolGlobalIdx }, ...c(0), { op: "return" }],
    ),
    ...set(TMPI, tee(TOP, sub(get(TOP), c(1)))),
    ...set(FRAME, get(STACK), get(TMPI), [{ op: "sequence.get", type: frameArrayTypeIdx }, { op: "object.non_null" }]),
    ...set(PC, frameField(type, 0)),
    ...set(SP, frameField(type, 1)),
    ...restore,
  ];
}

/** The pending pair is always newer than every entry on the stack. Its
 * captures are live and need no restoration until the pair spills. */
function backtracking(operands: Readonly<RegExpRunOperands>) {
  const pop = popFrame(operands);
  if (operands.deferBacktrackFrames === false) return { init: [], spill: [], resume: pop };
  const pending = () => ge(get(PENDING_PC), c(0));
  const clear = () => set(PENDING_PC, c(-1));
  // Only the newest choice needs a copy. Until it is popped, older
  // choices either own a snapshot or share the values it will restore.
  const candidate = and(c(1), shrU(c(SPILL_OPS), get(OP)));
  const changesState = or(ne(get(OP), c(ReOp.LOOKAROUND)), eqz(and(get(B), c(LOOKAROUND_READ_ONLY))));
  return {
    init: clear(),
    spill: if_(andThen(candidate, changesState), [
      ...if_(pending(), [...saveAlternative(operands, PENDING_PC, PENDING_SP), ...clear()]),
      ...if_(ne(get(OP), c(ReOp.SPLIT)), protectCaptures(operands)),
    ]),
    resume: if_(pending(), [...set(PC, get(PENDING_PC)), ...set(SP, get(PENDING_SP)), ...clear()], pop),
  };
}

/** The rest of the chain after CHAR/CHARI, split out so that arm stays readable. */
function dispatchTail(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  const { stackPoolGlobalIdx } = operands;
  return [
    // ANY: a = dotAll flag
    { op: "local.get", index: OP },
    { op: "i32.const", value: ReOp.ANY },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: anyArm(),
      else: [
        { op: "local.get", index: OP },
        { op: "i32.const", value: ReOp.CLASS },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: classArm(operands),
          else: [
            { op: "local.get", index: OP },
            { op: "i32.const", value: ReOp.CPCLASS },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: cpClassArm(operands),
              else: [
                { op: "local.get", index: OP },
                { op: "i32.const", value: ReOp.SPLIT },
                { op: "i32.eq" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: splitArm(operands),
                  else: [
                    { op: "local.get", index: OP },
                    { op: "i32.const", value: ReOp.JMP },
                    { op: "i32.eq" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [
                        { op: "local.get", index: A },
                        { op: "local.set", index: PC },
                      ],
                      else: [
                        { op: "local.get", index: OP },
                        { op: "i32.const", value: ReOp.SAVE },
                        { op: "i32.eq" },
                        {
                          op: "if",
                          blockType: { kind: "empty" },
                          then: saveArm(operands),
                          else: [
                            { op: "local.get", index: OP },
                            { op: "i32.const", value: ReOp.BOL },
                            { op: "i32.eq" },
                            {
                              op: "if",
                              blockType: { kind: "empty" },
                              then: anchorArm(operands, /*eol*/ false),
                              else: [
                                { op: "local.get", index: OP },
                                { op: "i32.const", value: ReOp.EOL },
                                { op: "i32.eq" },
                                {
                                  op: "if",
                                  blockType: { kind: "empty" },
                                  then: anchorArm(operands, /*eol*/ true),
                                  else: [
                                    { op: "local.get", index: OP },
                                    { op: "i32.const", value: ReOp.WBOUND },
                                    { op: "i32.eq" },
                                    {
                                      op: "if",
                                      blockType: { kind: "empty" },
                                      then: wboundArm(operands),
                                      else: [
                                        { op: "local.get", index: OP },
                                        { op: "i32.const", value: ReOp.BACKREF },
                                        { op: "i32.eq" },
                                        {
                                          op: "if",
                                          blockType: { kind: "empty" },
                                          then: backrefArm(operands),
                                          else: [
                                            { op: "local.get", index: OP },
                                            { op: "i32.const", value: ReOp.LOOKAROUND },
                                            { op: "i32.eq" },
                                            {
                                              op: "if",
                                              blockType: { kind: "empty" },
                                              then: lookaroundArm(operands),
                                              else: [
                                                { op: "local.get", index: OP },
                                                { op: "i32.const", value: ReOp.PROGRESS },
                                                { op: "i32.eq" },
                                                {
                                                  op: "if",
                                                  blockType: { kind: "empty" },
                                                  then: progressArm(operands),
                                                  else: [
                                                    { op: "local.get", index: OP },
                                                    { op: "i32.const", value: ReOp.CLEAR },
                                                    { op: "i32.eq" },
                                                    {
                                                      op: "if",
                                                      blockType: { kind: "empty" },
                                                      then: clearArm(operands),
                                                      // op == MATCH (the only remaining op): return 1
                                                      else: [
                                                        { op: "local.get", index: STACK },
                                                        { op: "global.set", index: stackPoolGlobalIdx }, // (#3673 r22) pool check-in
                                                        { op: "i32.const", value: 1 },
                                                        { op: "return" },
                                                      ],
                                                    },
                                                  ],
                                                },
                                              ],
                                            },
                                          ],
                                        },
                                      ],
                                    },
                                  ],
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];
}

/**
 * Ahead of the step-cap throw: a linear-safe program checks its backtrack stack
 * back into the pool (as the VM's other exits do) and returns
 * {@link REGEXP_RUN_BUDGET_EXHAUSTED}, which hands the search to the linear
 * PikeVM. Only a top-level run can get here: a linear-safe program has no
 * LOOKAROUND, so it never recurses.
 */
function linearHandoff(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  const { linearSafeFuncIdx, stackPoolGlobalIdx } = operands;
  if (linearSafeFuncIdx === undefined) return [];
  return [
    { op: "local.get", index: PROG },
    { op: "call", funcIdx: linearSafeFuncIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: STACK },
        { op: "global.set", index: stackPoolGlobalIdx },
        { op: "i32.const", value: REGEXP_RUN_BUDGET_EXHAUSTED },
        { op: "return" },
      ],
    },
  ];
}

/**
 * `__regex_run(prog, classTable, nSlots, strData, strOff, strLen, startIdx,
 * caps, entryPc, dir) -> i32`: one anchored attempt at `startIdx`.
 *
 * `caps` is caller-allocated, length `nSlots`, pre-filled with -1. On a match
 * (1 returned) the slots hold `[g0s,g0e,g1s,g1e,…]`; -1 = unset.
 *
 * #1911: `entryPc` selects the (sub-)program, `dir` the scan direction (+1
 * forward, -1 for lookbehind sub-programs — consuming ops read the unit at
 * sp-1 and decrement). LOOKAROUND recursively calls this function on its
 * sub-program at the current position; the recursion is what makes
 * lookarounds atomic (no backtrack entries leak into the outer attempt).
 */
export function buildRegExpRunBody(operands: Readonly<RegExpRunOperands>): RegExpVmBody {
  const { i32ArrayTypeIdx: i32Arr, stepCapThrow } = operands;
  const alternatives = backtracking(operands);
  const body: NeutralInstr[] = [
    // pc = entryPc (#1911 — 0 for the main program); sp = start; steps = 0
    { op: "local.get", index: ENTRYPC },
    { op: "local.set", index: PC },
    { op: "local.get", index: START },
    { op: "local.set", index: SP },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: STEPS },
    // (#3549) budget = CAP + PER_UNIT * min(slen, SATURATION) — length-scaled
    // so legitimate LINEAR matches over long subjects (measured ~5 steps/unit
    // for `^\p{L}+$`(u); the property-escapes complement subjects are ~1.1M
    // units) fit, while runaway backtracking (Ω(n²)/Ω(2ⁿ)) still exceeds it.
    // Mirrors regexStepBudget in regex/vm.ts — keep the two in lockstep.
    { op: "local.get", index: SLEN },
    { op: "i32.const", value: REGEX_STEP_CAP_LEN_SATURATION },
    { op: "local.get", index: SLEN },
    { op: "i32.const", value: REGEX_STEP_CAP_LEN_SATURATION },
    { op: "i32.lt_s" },
    { op: "select" },
    { op: "i32.const", value: REGEX_STEP_CAP_PER_UNIT },
    { op: "i32.mul" },
    { op: "i32.const", value: REGEX_STEP_CAP },
    { op: "i32.add" },
    { op: "local.set", index: BUDGET },
    ...stackCheckout(operands),
    ...alternatives.init,
    { op: "i32.const", value: 0 },
    { op: "local.set", index: TOP },
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [
        // steps++; if steps > budget throw RangeError (#2091 — was a silent
        // `return 0`, indistinguishable from a genuine no-match; #3549 — the
        // flat cap became the length-scaled BUDGET local computed at entry).
        { op: "local.get", index: STEPS },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.tee", index: STEPS },
        { op: "local.get", index: BUDGET },
        { op: "i32.gt_s" },
        { op: "if", blockType: { kind: "empty" }, then: [...linearHandoff(operands), ...stepCapThrow] },
        // failed = 0
        { op: "i32.const", value: 0 },
        { op: "local.set", index: FAILED },
        // op = prog[pc*3]; a = prog[pc*3+1]; b = prog[pc*3+2]
        ...readProg(i32Arr, 0),
        { op: "local.set", index: OP },
        ...readProg(i32Arr, 1),
        { op: "local.set", index: A },
        ...readProg(i32Arr, 2),
        { op: "local.set", index: B },
        // dispatch (sets PC/SP/CAPS/FAILED or returns 1 on MATCH)
        ...currentUnit(operands),
        ...executeStep(operands, alternatives.spill),
        ...if_(get(FAILED), alternatives.resume),
        // continue loop
        { op: "br", depth: 0 },
      ],
    },
    // unreachable fallthrough — VM always returns inside the loop. Emit 0.
    { op: "i32.const", value: 0 },
  ];
  return { locals: runLocals(operands), body };
}
