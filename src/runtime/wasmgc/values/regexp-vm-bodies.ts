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
  I32,
  block,
  brIf,
  loop,
  resolveLabels,
  sel,
  add,
  gt,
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
  anchorArm,
  anyArm,
  charArm,
  choiceUnitMatches,
  backrefArm,
  classArm,
  clearArm,
  cpClassArm,
  foldedCharArm,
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
  EXIT_PC,
  EXIT_UNIT,
  FAILED,
  FRAME,
  INB,
  OP,
  PC,
  REPEAT_COST,
  PENDING_FIRST,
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
  // The selected unit is at sp forward and sp - 1 in lookbehind.
  // An unsigned comparison also rejects -1 at the left boundary.
  const legacy = operands.deferBacktrackFrames === false;
  const position = add(get(SP), [...get(DIR), ...c(31), { op: "i32.shr_s" }]);
  const inBounds = legacy
    ? sel(I32, gt(get(DIR), c(0)), lt(get(SP), get(SLEN)), gt(get(SP), c(0)))
    : [...tee(CH, position), ...get(SLEN), { op: "i32.lt_u" as const }];
  const index = legacy
    ? add(add(get(SOFF), get(SP)), [...sub(get(DIR), c(1)), ...c(1), { op: "i32.shr_s" }])
    : add(get(SOFF), get(CH));
  const read: NeutralInstr[] = [
    ...get(SDATA),
    ...index,
    { op: "sequence.get_unsigned", type: operands.strDataTypeIdx },
  ];
  return [...set(INB, inBounds), ...set(CH, sel(I32, get(INB), read, c(-1)))];
}

type Arm = readonly [op: ReOp, code: NeutralInstr[]];

/** Each opcode advances PC, fails the attempt or returns a match. */
function dispatch(arms: Arm[], otherwise: NeutralInstr[]): NeutralInstr[] {
  return arms.reduceRight((rest, [op, code]) => if_(eq(get(OP), c(op)), code, rest), otherwise);
}

function executeStep(operands: Readonly<RegExpRunOperands>, spill: NeutralInstr[]): NeutralInstr[] {
  const match: NeutralInstr[] = [
    ...get(STACK),
    { op: "global.set", index: operands.stackPoolGlobalIdx },
    ...c(1),
    { op: "return" },
  ];
  const character: Arm = [ReOp.CHAR, charArm()];
  const folded: Arm = [ReOp.CHARI, foldedCharArm()];
  const unit: Arm[] = [
    [ReOp.ANY, anyArm()],
    [ReOp.CLASS, classArm(operands)],
  ];
  const point: Arm = [ReOp.CPCLASS, cpClassArm(operands)];
  const rest: Arm[] = [
    [ReOp.SAVE, saveArm(operands)],
    [ReOp.BOL, anchorArm(operands, false)],
    [ReOp.EOL, anchorArm(operands, true)],
    [ReOp.WBOUND, wboundArm(operands)],
    [ReOp.BACKREF, backrefArm(operands)],
    [ReOp.LOOKAROUND, lookaroundArm(operands)],
    [ReOp.PROGRESS, progressArm(operands)],
    [ReOp.CLEAR, clearArm(operands)],
  ];
  if (operands.deferBacktrackFrames === false) {
    const split: Arm = [ReOp.SPLIT, [...saveAlternative(operands, B, SP), ...set(PC, get(A))]];
    const jump: Arm = [ReOp.JMP, set(PC, get(A))];
    return dispatch([character, folded, ...unit, point, split, jump, ...rest], match);
  }
  // SAVE consumes no input. When the following CHAR fails, the saved value
  // cannot reach a successful path. Keep both steps and the budget handoff.
  const next = (word: number) => readProg(operands.i32ArrayTypeIdx, INSTR_WIDTH + word);
  const miss = andThen(
    eq(get(OP), c(ReOp.SAVE)),
    andThen(eq(next(0), c(ReOp.CHAR)), and(lt(get(STEPS), get(BUDGET)), ne(get(CH), next(1)))),
  );
  const slow = if_(
    miss,
    [...inc(STEPS), ...set(FAILED, c(1))],
    [...spill, ...dispatch([...rest, folded, point], match)],
  );
  // These frequent arms never write a capture or need the general spill check.
  return dispatch([character, ...unit], slow);
}

// Recognize CHAR and SAVE CHAR. Only a failed test can skip the save.
// The caller passes the cost of the other steps in its cycle.
function literalExit(operands: Readonly<RegExpRunOperands>, base: number, done: string): NeutralInstr[] {
  const at = (offset: number) => readProg(operands.i32ArrayTypeIdx, offset, EXIT_PC);
  const literal = (saves: 0 | 1) => [
    ...brIf(done, ne(at(saves * INSTR_WIDTH), c(ReOp.CHAR))),
    ...set(REPEAT_COST, c(base + saves + 1)),
    ...set(EXIT_UNIT, at(saves * INSTR_WIDTH + 1)),
  ];
  return if_(eq(at(0), c(ReOp.SAVE)), literal(1), literal(0));
}

// A lazy repetition of alternatives can return to this choice through
// JMP -> SPLIT exit, here. A literal miss rules out the exit before any
// observable effect. A single preceding SAVE is restored on that miss.
// Keep every right-hand alternative, even when it overlaps the unit.
function repeatCost(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  const at = (offset: number) => readProg(operands.i32ArrayTypeIdx, offset, EXIT_PC);
  const after = (offset: number) => readProg(operands.i32ArrayTypeIdx, INSTR_WIDTH + offset, A);
  return block("cost", [
    ...set(REPEAT_COST, c(2)),
    ...brIf("cost", eq(add(get(A), c(1)), get(PC))),
    ...set(REPEAT_COST, c(0)),
    ...brIf("cost", ne(after(0), c(ReOp.JMP))),
    ...if_(eq(tee(EXIT_PC, after(1)), get(PC)), set(REPEAT_COST, c(3))),
    ...brIf("cost", get(REPEAT_COST)),
    ...brIf("cost", ne(at(0), c(ReOp.SPLIT))),
    ...brIf("cost", ne(at(2), get(PC))),
    ...set(EXIT_PC, at(1)),
    // Jump, lazy split, original split, preferred unit, plus the failed exit.
    ...literalExit(operands, 4, "cost"),
  ]);
}

// A branch does not consume input. Only read the subject when the
// preferred path starts with an instruction we can execute here.
function branchStep(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  if (operands.deferBacktrackFrames === false) return [];
  const jump = () => set(PC, get(A));
  const next = readProg(operands.i32ArrayTypeIdx, 0, A);
  // Opcodes 0 through CLASS consume exactly one unit on success. Leave
  // the last available step to SPLIT itself and let the loop handle exhaustion.
  const fuse = andThen(lt(get(STEPS), get(BUDGET)), lt(tee(OP, next), c(ReOp.CLASS + 1)));
  // The preferred path can repeat directly (x+), through a jump (x*)
  // or through a failed lazy exit. Charge the unit alone on entry,
  // then the whole cycle. All three paths advance by DIR.
  const scan = resolveLabels([
    ...set(REPEAT_COST, c(1)),
    ...set(EXIT_UNIT, c(-2)), // neither a UTF-16 unit nor the boundary sentinel
    ...block(
      "done",
      loop("units", [
        ...currentUnit(operands),
        // A possible exit must run normally, including any capture save.
        // PC still names the jump, with no part of this cycle charged.
        ...brIf("done", eq(get(CH), get(EXIT_UNIT))),
        ...set(STEPS, add(get(STEPS), get(REPEAT_COST))),
        ...if_(
          choiceUnitMatches(operands),
          [
            ...if_(eq(get(REPEAT_COST), c(1)), [...repeatCost(operands), ...set(PC, add(get(A), c(1)))]),
            ...set(SP, add(get(SP), get(DIR))),
            ...brIf("units", and(ne(get(REPEAT_COST), c(0)), ge(get(BUDGET), add(get(STEPS), get(REPEAT_COST))))),
          ],
          [...set(PC, get(B)), ...set(FAILED, eq(get(SP), get(TMPI)))],
        ),
      ]),
    ),
  ]);
  // A miss goes straight to B. Remember only the successful units,
  // newest first. An unfused split keeps just the original position.
  // If a full cycle would cross the budget, PC already points at the
  // next instruction, so ordinary dispatch charges the remaining steps.
  const remember = [
    ...spillChoice(operands),
    ...set(PENDING_PC, get(B)),
    ...set(PENDING_FIRST, get(TMPI)),
    ...set(PENDING_SP, sel(I32, eq(get(SP), get(TMPI)), get(SP), sub(get(SP), get(DIR)))),
  ];
  return [
    ...if_(eq(get(OP), c(ReOp.JMP)), [...jump(), { op: "br", depth: 1 }]),
    ...if_(eq(get(OP), c(ReOp.SPLIT)), [
      ...set(TMPI, get(SP)),
      ...if_(fuse, scan, jump()),
      ...if_(eqz(get(FAILED)), remember),
      { op: "br", depth: 1 },
    ]),
  ];
}

const pendingChoice = () => ge(get(PENDING_PC), c(0));

function spillChoice(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  return if_(pendingChoice(), saveAlternative(operands, PENDING_PC, PENDING_SP));
}

const SPILL_OPS = (1 << ReOp.SAVE) | (1 << ReOp.CLEAR) | (1 << ReOp.LOOKAROUND);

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

// All positions in a saved range consumed a unit. While restoring that
// range, advance past proven misses without redispatching the same exit.
// Let the ordinary VM try the last position and handle partial budgets.
function skipLiteralMisses(operands: Readonly<RegExpRunOperands>): NeutralInstr[] {
  return resolveLabels(
    block("resume", [
      ...brIf("resume", eq(get(SP), get(PENDING_FIRST))),
      ...set(EXIT_PC, get(PC)),
      ...literalExit(operands, 0, "resume"),
      ...loop("retry", [
        ...currentUnit(operands),
        ...brIf("resume", eq(get(CH), get(EXIT_UNIT))),
        ...brIf("resume", gt(add(get(STEPS), get(REPEAT_COST)), get(BUDGET))),
        ...set(STEPS, add(get(STEPS), get(REPEAT_COST))),
        ...set(SP, sub(get(SP), get(DIR))),
        ...brIf("retry", ne(get(SP), get(PENDING_FIRST))),
      ]),
    ]),
  );
}

/** The newest run shares live captures until it spills. After a pop,
 * restore them once and keep any remaining positions in locals again. */
function backtracking(operands: Readonly<RegExpRunOperands>) {
  const pop = popFrame(operands);
  if (operands.deferBacktrackFrames === false) return { init: [], spill: [], resume: pop };
  const clear = () => set(PENDING_PC, c(-1));
  // Only the newest choice needs a copy. Until it is popped, older
  // choices either own a snapshot or share the values it will restore.
  const candidate = and(c(1), shrU(c(SPILL_OPS), get(OP)));
  const changesState = or(ne(get(OP), c(ReOp.LOOKAROUND)), eqz(and(get(B), c(LOOKAROUND_READ_ONLY))));
  return {
    init: clear(),
    spill: if_(andThen(candidate, changesState), [...spillChoice(operands), ...clear(), ...protectCaptures(operands)]),
    resume: [
      ...if_(
        pendingChoice(),
        [...set(PC, get(PENDING_PC)), ...set(SP, get(PENDING_SP))],
        [...pop, ...set(PENDING_FIRST, frameField(operands.frameTypeIdx, 3))],
      ),
      ...skipLiteralMisses(operands),
      ...if_(eq(get(SP), get(PENDING_FIRST)), clear(), [
        ...set(PENDING_PC, get(PC)),
        ...set(PENDING_SP, sub(get(SP), get(DIR))),
      ]),
    ],
  };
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
        ...branchStep(operands),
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
