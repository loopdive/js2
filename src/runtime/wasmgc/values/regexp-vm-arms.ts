// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The opcode arms of `__regex_run`, the backtracking VM of the native RegExp
 * engine, together with the frame they share: the function's local indices and
 * the operands its body is parameterised over.
 *
 * Every arm leaves one VM step applied: it advances `PC` (and `SP` for a
 * consuming op), or sets `FAILED` so the loop in `regexp-vm-bodies.ts` pops a
 * backtrack frame. The reference VM in `src/codegen/regex/vm.ts` is the
 * executable specification these arms mirror opcode for opcode.
 */
import {
  I32,
  add,
  and,
  andThen,
  c,
  call,
  eq,
  eqz,
  get,
  if_,
  inc,
  lt,
  mul,
  or,
  sel,
  set,
  shl,
  xor,
} from "./regexp-pattern-compiler/dsl.js";
import {
  BACKREF_CODE_POINTS,
  BACKREF_FOLDS,
  INSTR_WIDTH,
  LOOKAROUND_READ_ONLY,
  LOOKAROUND_STARTS,
  ReOp,
} from "../../contracts/regexp-bytecode.js";
import type { FuncHandle, GlobalHandle, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** What the body of `__regex_run` needs from the module it is emitted into. */
export interface RegExpRunOperands {
  /** The old emitter opts out to keep its instruction stream byte-identical. */
  deferBacktrackFrames?: boolean;
  /** `array (mut i32)`: programs, class tables and capture slots. */
  i32ArrayTypeIdx: TypeHandle;
  /** `array (mut i16)`: the subject's code units. */
  strDataTypeIdx: TypeHandle;
  /** `$__ReFrame` and its array, from `regexp-carrier-layouts.ts`. */
  frameTypeIdx: TypeHandle;
  frameArrayTypeIdx: TypeHandle;
  classMatchFuncIdx: FuncHandle;
  /** `__regex_run` itself: a LOOKAROUND runs its sub-program by recursion. */
  runFuncIdx: FuncHandle;
  /** Mutable nullable `$__ReFrameArr` global: the backtrack stack kept between runs. */
  stackPoolGlobalIdx: GlobalHandle;
  /** Immutable zero-length i32 array: the snapshot of a program with no slot to restore. */
  capsDummyGlobalIdx: GlobalHandle;
  /** Rewrite a dead frame in its stack slot instead of allocating one per SPLIT. */
  reuseFrames: boolean;
  /**
   * Set the non-nullable `stack` and `snap` locals once, after a value-typed `if`, instead of in each arm: the
   * physical realm module (`native-regexp-vm.ts`) needs it for the validator. The legacy module keeps the per-arm
   * sets, so its gc output stays byte-identical (CLAUDE.md, JS-environment bytes) until that change is approved.
   */
  typedLocalJoins: boolean;
  /** Defaults to true. The legacy emitter opts out to keep its instruction stream unchanged. */
  inlineLiteralAssertions?: boolean;
  /**
   * `__regex_linear_safe`, when the target has the linear fallback: a program
   * it accepts returns `REGEXP_RUN_BUDGET_EXHAUSTED` instead of throwing.
   */
  linearSafeFuncIdx: FuncHandle | undefined;
  /** Throws the step-cap RangeError; must not fall through. */
  stepCapThrow: readonly NeutralInstr[];
}
type Operands = Readonly<RegExpRunOperands>;

// Local indices of `__regex_run`: its ten parameters, then its declared locals.
// params
export const PROG = 0;
const CTAB = 1;
const NSLOTS = 2;
export const SDATA = 3;
export const SOFF = 4;
export const SLEN = 5;
export const START = 6;
const CAPS = 7;
export const ENTRYPC = 8;
export const DIR = 9;
// locals
export const PC = 10; // i32 program counter (instruction index)
export const SP = 11; // i32 string position
export const STEPS = 12; // i32 step counter
export const STACK = 13; // ref $__ReFrameArr — backtrack stack
export const TOP = 14; // i32 stack top (count of live frames)
export const CAP_USED = 15; // i32 stack capacity
export const OP = 16; // i32 current opcode
export const A = 17; // i32 operand a
export const B = 18; // i32 operand b
export const FAILED = 19; // i32 fail flag
export const CH = 20; // i32 current code unit
export const FRAME = 21; // ref null $__ReFrame — popped/pushed frame
export const SNAP = 22; // ref array<i32> — caps snapshot
export const TMPI = 23; // i32 scratch
const NEWSTACK = 24; // ref $__ReFrameArr — grown stack
const GS = 25; // i32 backref group start (#1912)
const GE = 26; // i32 backref group end (#1912)
const BLEN = 27; // i32 backref length (#1912)
const JJ = 28; // i32 backref compare cursor (#1912)
const C1 = 29; // i32 backref left-hand unit (#1912)
export const INB = 30; // i32 direction-aware in-bounds flag (#1911)
export const BUDGET = 31; // i32 length-scaled step budget (#3549)

// Only Prepared keeps the most recent alternative in registers. A negative
// PC means the stack owns every outstanding alternative (PC zero is valid).
export const PENDING_PC = 32;
export const PENDING_SP = 33;

/** The declared locals, in index order from `PC`: the same frame as the indices above. */
export function runLocals(operands: Operands): LocalDef[] {
  const { i32ArrayTypeIdx: i32Arr, frameTypeIdx: frameIdx, frameArrayTypeIdx: frameArrIdx } = operands;
  const i32ArrRef: ValType = { kind: "ref", typeIdx: i32Arr };
  const frameArrRef: ValType = { kind: "ref", typeIdx: frameArrIdx };
  return [
    { name: "pc", type: { kind: "i32" } },
    { name: "sp", type: { kind: "i32" } },
    { name: "steps", type: { kind: "i32" } },
    { name: "stack", type: frameArrRef },
    { name: "top", type: { kind: "i32" } },
    { name: "capUsed", type: { kind: "i32" } },
    { name: "op", type: { kind: "i32" } },
    { name: "a", type: { kind: "i32" } },
    { name: "b", type: { kind: "i32" } },
    { name: "failed", type: { kind: "i32" } },
    { name: "ch", type: { kind: "i32" } },
    { name: "frame", type: { kind: "ref_null", typeIdx: frameIdx } },
    { name: "snap", type: i32ArrRef },
    { name: "tmpi", type: { kind: "i32" } },
    { name: "newstack", type: frameArrRef },
    { name: "gs", type: { kind: "i32" } },
    { name: "ge", type: { kind: "i32" } },
    { name: "blen", type: { kind: "i32" } },
    { name: "jj", type: { kind: "i32" } },
    { name: "c1", type: { kind: "i32" } },
    { name: "inb", type: { kind: "i32" } },
    { name: "budget", type: { kind: "i32" } },
    ...(operands.deferBacktrackFrames === false
      ? []
      : ([
          { name: "pendingPc", type: { kind: "i32" } },
          { name: "pendingSp", type: { kind: "i32" } },
        ] satisfies LocalDef[])),
  ];
}

// A popped frame owns its array exclusively. No other live slot can see
// these writes, and restoreCaps copies only the current program's NSLOTS.
// Frames without captures hold the zero-length dummy, which never fits.
function frameStorage(operands: Operands, fresh: NeutralInstr[]): NeutralInstr[] {
  const { frameTypeIdx, i32ArrayTypeIdx, capsDummyGlobalIdx } = operands;
  const blockType = { kind: "val", type: { kind: "ref", typeIdx: i32ArrayTypeIdx } } as const;
  return [
    { op: "local.get", index: FRAME },
    { op: "object.is_null" },
    {
      op: "if",
      blockType,
      then: [{ op: "global.get", index: capsDummyGlobalIdx }],
      else: [
        { op: "local.get", index: FRAME },
        { op: "object.non_null" },
        { op: "record.get", type: frameTypeIdx, field: 2 },
        { op: "object.non_null" },
      ],
    },
    { op: "local.tee", index: SNAP },
    { op: "sequence.length" },
    { op: "local.get", index: NSLOTS },
    { op: "i32.ge_u" },
    {
      op: "if",
      blockType,
      then: [{ op: "local.get", index: SNAP }],
      else: fresh,
    },
  ];
}

const needsSnapshot = (slots: NeutralInstr[]): NeutralInstr[] => [
  ...slots,
  { op: "i32.const", value: 2 },
  { op: "i32.gt_s" },
];

// Assertions save their own private snapshot across a recursive VM entry.
function snapshotCaps(operands: Operands, storage: "frame" | "fresh", slots = get(NSLOTS)): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr, capsDummyGlobalIdx, typedLocalJoins } = operands;
  const copy: NeutralInstr[] = [
    // array.copy(dst=SNAP, dstIdx=0, src=CAPS, srcIdx=0, len=NSLOTS)
    { op: "i32.const", value: 0 },
    { op: "local.get", index: CAPS },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: NSLOTS },
    { op: "sequence.copy", to: i32Arr, from: i32Arr },
  ];
  const fresh: NeutralInstr[] = [
    // SNAP = array.new_default(NSLOTS)
    { op: "local.get", index: NSLOTS },
    { op: "sequence.new_default", type: i32Arr },
  ];
  if (!typedLocalJoins)
    return [
      ...needsSnapshot(slots),
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [...fresh, { op: "local.set", index: SNAP }, { op: "local.get", index: SNAP }, ...copy],
        else: [
          { op: "global.get", index: capsDummyGlobalIdx },
          { op: "local.set", index: SNAP },
        ],
      },
    ];
  const buffer = storage === "frame" ? frameStorage(operands, fresh) : fresh;
  return [
    ...needsSnapshot(slots),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "ref", typeIdx: i32Arr } },
      then: [...buffer, { op: "local.tee", index: SNAP }, ...copy, { op: "local.get", index: SNAP }],
      else: [{ op: "global.get", index: capsDummyGlobalIdx }],
    },
    { op: "local.set", index: SNAP },
  ];
}

// Restore CAPS <- snapshot SNAP (copy back). No-op when nSlots <= 2
// (the snapshot was the dummy).
export function restoreCaps(operands: Operands, fromLocal: number, slots = get(NSLOTS)): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr } = operands;
  return [
    ...needsSnapshot(slots),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: CAPS },
        { op: "i32.const", value: 0 },
        { op: "local.get", index: fromLocal },
        { op: "i32.const", value: 0 },
        { op: "local.get", index: NSLOTS },
        { op: "sequence.copy", to: i32Arr, from: i32Arr },
      ],
    },
  ];
}

export function foldCh(): NeutralInstr[] {
  // stack: ch ; produce fold(ch)
  // fold = (ch>=0x41 && ch<=0x5a) ? ch+0x20 : ch
  return [
    { op: "local.set", index: TMPI },
    { op: "local.get", index: TMPI },
    { op: "i32.const", value: 0x41 },
    { op: "i32.ge_s" },
    { op: "local.get", index: TMPI },
    { op: "i32.const", value: 0x5a },
    { op: "i32.le_s" },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "local.get", index: TMPI }, { op: "i32.const", value: 0x20 }, { op: "i32.add" }],
      else: [{ op: "local.get", index: TMPI }],
    },
  ];
}

export function anyArm(): NeutralInstr[] {
  // matched = inb && (a!=0 || !isLineTerminator(ch))
  return [
    { op: "local.get", index: INB },
    // (a != 0) | (!isLineTerm(ch))
    { op: "local.get", index: A },
    { op: "i32.const", value: 0 },
    { op: "i32.ne" },
    ...isLineTerm(CH),
    { op: "i32.eqz" },
    { op: "i32.or" },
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
  ];
}

export function classArm(operands: Operands): NeutralInstr[] {
  const { classMatchFuncIdx: classMatchIdx } = operands;
  // matched = inb && class_match(ctab, a, ch, b)
  return [
    { op: "local.get", index: INB },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "local.get", index: CTAB },
        { op: "local.get", index: A },
        { op: "local.get", index: CH },
        { op: "local.get", index: B },
        { op: "call", funcIdx: classMatchIdx },
      ],
      else: [{ op: "i32.const", value: 0 }],
    },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: advance1(),
      else: [
        { op: "i32.const", value: 1 },
        { op: "local.set", index: FAILED },
      ],
    },
  ];
}

/** Whether (an i32) the code unit in `local` is in `lo..hi`. */
const inRange = (local: number, lo: number, hi: number): NeutralInstr[] => [
  { op: "local.get", index: local },
  { op: "i32.const", value: lo },
  { op: "i32.ge_s" },
  { op: "local.get", index: local },
  { op: "i32.const", value: hi },
  { op: "i32.le_s" },
  { op: "i32.and" },
];

export function cpClassArm(operands: Operands): NeutralInstr[] {
  const { strDataTypeIdx: strDataIdx, classMatchFuncIdx: classMatchIdx } = operands;
  const combineSurrogates = (lead: number, trail: number): NeutralInstr[] => [
    { op: "local.get", index: lead },
    { op: "i32.const", value: 0xd800 },
    { op: "i32.sub" },
    { op: "i32.const", value: 10 },
    { op: "i32.shl" },
    { op: "local.get", index: trail },
    { op: "i32.const", value: 0xdc00 },
    { op: "i32.sub" },
    { op: "i32.add" },
    { op: "i32.const", value: 0x10000 },
    { op: "i32.add" },
    { op: "local.set", index: TMPI },
    { op: "i32.const", value: 2 },
    { op: "local.set", index: BLEN },
  ];
  const loadAtSpOffset = (offset: number): NeutralInstr[] => [
    { op: "local.get", index: SDATA },
    { op: "local.get", index: SOFF },
    { op: "local.get", index: SP },
    { op: "i32.add" },
    { op: "i32.const", value: Math.abs(offset) },
    { op: offset < 0 ? "i32.sub" : "i32.add" },
    { op: "sequence.get_unsigned", type: strDataIdx },
    { op: "local.set", index: C1 },
  ];

  return [
    // TMPI = current code unit/code point; BLEN = consumed UTF-16 width.
    { op: "local.get", index: CH },
    { op: "local.set", index: TMPI },
    { op: "i32.const", value: 1 },
    { op: "local.set", index: BLEN },
    // Forward combines lead+trail at [sp,sp+1]; reverse lookbehind combines
    // lead+trail ending at sp from [sp-2,sp-1]. Lone surrogates stay width 1.
    { op: "local.get", index: DIR },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...inRange(CH, 0xd800, 0xdbff),
        { op: "local.get", index: SP },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.get", index: SLEN },
        { op: "i32.lt_s" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...loadAtSpOffset(1),
            ...inRange(C1, 0xdc00, 0xdfff),
            { op: "if", blockType: { kind: "empty" }, then: combineSurrogates(CH, C1) },
          ],
        },
        // A forward entry at the trail half of an existing pair is not a
        // standalone code-point boundary.
        ...inRange(CH, 0xdc00, 0xdfff),
        { op: "local.get", index: SP },
        { op: "i32.const", value: 0 },
        { op: "i32.gt_s" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...loadAtSpOffset(-1),
            ...inRange(C1, 0xd800, 0xdbff),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "i32.const", value: 0 },
                { op: "local.set", index: INB },
              ],
            },
          ],
        },
      ],
      else: [
        ...inRange(CH, 0xdc00, 0xdfff),
        { op: "local.get", index: SP },
        { op: "i32.const", value: 1 },
        { op: "i32.gt_s" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...loadAtSpOffset(-2),
            ...inRange(C1, 0xd800, 0xdbff),
            { op: "if", blockType: { kind: "empty" }, then: combineSurrogates(C1, CH) },
          ],
        },
        // A reverse entry at the lead half of an existing pair is likewise
        // not a standalone code-point boundary.
        ...inRange(CH, 0xd800, 0xdbff),
        { op: "local.get", index: SP },
        { op: "local.get", index: SLEN },
        { op: "i32.lt_s" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...loadAtSpOffset(0),
            ...inRange(C1, 0xdc00, 0xdfff),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "i32.const", value: 0 },
                { op: "local.set", index: INB },
              ],
            },
          ],
        },
      ],
    },
    // matched = inb && class_match(ctab, a, codePoint, b)
    { op: "local.get", index: INB },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "local.get", index: CTAB },
        { op: "local.get", index: A },
        { op: "local.get", index: TMPI },
        { op: "local.get", index: B },
        { op: "call", funcIdx: classMatchIdx },
      ],
      else: [{ op: "i32.const", value: 0 }],
    },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: SP },
        { op: "local.get", index: DIR },
        { op: "local.get", index: BLEN },
        { op: "i32.mul" },
        { op: "i32.add" },
        { op: "local.set", index: SP },
        { op: "local.get", index: PC },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: PC },
      ],
      else: [
        { op: "i32.const", value: 1 },
        { op: "local.set", index: FAILED },
      ],
    },
  ];
}

export function advance1(): NeutralInstr[] {
  // sp += dir (#1911 — backwards in lookbehind sub-programs); pc++
  return [
    { op: "local.get", index: SP },
    { op: "local.get", index: DIR },
    { op: "i32.add" },
    { op: "local.set", index: SP },
    { op: "local.get", index: PC },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: PC },
  ];
}

function isLineTerm(local: number): NeutralInstr[] {
  // ch==0x0a | ch==0x0d | ch==0x2028 | ch==0x2029
  return [
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x0a },
    { op: "i32.eq" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x0d },
    { op: "i32.eq" },
    { op: "i32.or" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x2028 },
    { op: "i32.eq" },
    { op: "i32.or" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x2029 },
    { op: "i32.eq" },
    { op: "i32.or" },
  ];
}

/** Materialise an alternative before its register pair or its captures are overwritten. */
export function saveAlternative(operands: Operands, target: number, position: number): NeutralInstr[] {
  return [...growStackIfFull(operands), ...pushFrame(operands, target, position)];
}

export function saveArm(operands: Operands): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr } = operands;
  // caps[a] = sp; pc++
  return [
    { op: "local.get", index: CAPS },
    { op: "local.get", index: A },
    { op: "local.get", index: SP },
    { op: "sequence.set", type: i32Arr },
    { op: "local.get", index: PC },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: PC },
  ];
}

export function progressArm(operands: Operands): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr } = operands;
  // Empty-iteration guard (§22.2.2.3.1, #1959): if sp == caps[a] (the loop
  // entry recorded by a preceding SAVE), the body matched empty — fail the
  // iteration so backtracking takes the quantifier's exit arm. Otherwise
  // pc++. Mirrors the PROGRESS case in regex/vm.ts.
  return [
    { op: "local.get", index: SP },
    { op: "local.get", index: CAPS },
    { op: "local.get", index: A },
    { op: "sequence.get", type: i32Arr },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "i32.const", value: 1 },
        { op: "local.set", index: FAILED },
      ],
      else: [
        { op: "local.get", index: PC },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: PC },
      ],
    },
  ];
}

export function clearArm(operands: Operands): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr } = operands;
  // Reset capture slots a..b (inclusive) to -1 (§22.2.2.3.1, #1960). TMPI is
  // the loop cursor (general i32 scratch — does not overlap backref state).
  // Mirrors the CLEAR case in regex/vm.ts; backtrack restore is handled by
  // the enclosing SPLIT's caps snapshot.
  return [
    { op: "local.get", index: A },
    { op: "local.set", index: TMPI },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // if (TMPI > B) break
            { op: "local.get", index: TMPI },
            { op: "local.get", index: B },
            { op: "i32.gt_s" },
            { op: "br_if", depth: 1 },
            // caps[TMPI] = -1
            { op: "local.get", index: CAPS },
            { op: "local.get", index: TMPI },
            { op: "i32.const", value: -1 },
            { op: "sequence.set", type: i32Arr },
            // TMPI++
            { op: "local.get", index: TMPI },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: TMPI },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // pc++
    { op: "local.get", index: PC },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: PC },
  ];
}

export function anchorArm(operands: Operands, eol: boolean): NeutralInstr[] {
  // Non-multiline: BOL matches sp==0, EOL matches sp==slen.
  // Multiline (operand a != 0): BOL also matches right after a line
  // terminator (the unit at sp-1 is a LT), EOL also matches right before a
  // line terminator (the unit at sp is a LT). The neighbour read is guarded
  // by an in-bounds check so it can never trap. `\r\n` is two terminators, so
  // an anchor between them still matches. Mirrors anchorArm in regex/vm.ts.
  //
  // matched = baseEq || (a != 0 && multilineEq)
  return [
    // baseEq: sp == (eol ? slen : 0)
    { op: "local.get", index: SP },
    eol ? { op: "local.get", index: SLEN } : { op: "i32.const", value: 0 },
    { op: "i32.eq" },
    // | (a != 0 && multilineEq)
    { op: "local.get", index: A },
    { op: "i32.const", value: 0 },
    { op: "i32.ne" },
    ...multilineAnchorMatch(operands, eol),
    { op: "i32.and" },
    { op: "i32.or" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: PC },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: PC },
      ],
      else: [
        { op: "i32.const", value: 1 },
        { op: "local.set", index: FAILED },
      ],
    },
  ];
}

/**
 * Push the unit next to sp on one side, or -1 past that end of the input: the unit at sp (`after`) or at sp-1. An
 * assertion reads its neighbours by side, not by the run's direction: CH is the unit a consuming op reads, which
 * in a lookbehind (dir -1) is the one before sp.
 */
function neighbourUnit(operands: Operands, after: boolean): NeutralInstr[] {
  const { strDataTypeIdx: strDataIdx } = operands;
  return [
    { op: "local.get", index: SP },
    after ? { op: "local.get", index: SLEN } : { op: "i32.const", value: 0 },
    after ? { op: "i32.lt_s" } : { op: "i32.gt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "local.get", index: SDATA },
        { op: "local.get", index: SOFF },
        { op: "local.get", index: SP },
        { op: "i32.add" },
        ...((after ? [] : [{ op: "i32.const", value: 1 }, { op: "i32.sub" }]) satisfies NeutralInstr[]),
        { op: "sequence.get_unsigned", type: strDataIdx },
      ],
      else: [{ op: "i32.const", value: -1 }],
    },
  ];
}

/** Push i32 1/0: is the line-boundary neighbour (the unit at sp for EOL, at sp-1 for BOL) a line terminator? */
function multilineAnchorMatch(operands: Operands, eol: boolean): NeutralInstr[] {
  return [...neighbourUnit(operands, eol), { op: "local.set", index: CH }, ...isLineTerm(CH)];
}

/** Push i32 1/0: is the unit in `local` a word char (`[0-9A-Za-z_]`,
 *  §22.2.2.6 IsWordChar)? An out-of-bounds sentinel (-1) is non-word. */
function isWordInstrs(local: number): NeutralInstr[] {
  return [
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x30 },
    { op: "i32.ge_s" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x39 },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x41 },
    { op: "i32.ge_s" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x5a },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "i32.or" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x61 },
    { op: "i32.ge_s" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x7a },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "i32.or" },
    { op: "local.get", index: local },
    { op: "i32.const", value: 0x5f },
    { op: "i32.eq" },
    { op: "i32.or" },
  ];
}

/** WBOUND (#1912): operand a = negated (`\B`). Mirrors `assertionHolds` in regex/match-units.ts:
 *  matched = (isWord(unit before sp) != isWord(unit at sp)) ^ negated, in either direction (#8345). */
export function wboundArm(operands: Operands): NeutralInstr[] {
  return [
    ...neighbourUnit(operands, false),
    { op: "local.set", index: TMPI },
    ...neighbourUnit(operands, true),
    { op: "local.set", index: CH },
    ...isWordInstrs(TMPI),
    ...isWordInstrs(CH),
    { op: "i32.ne" },
    { op: "local.get", index: A },
    { op: "i32.const", value: 0 },
    { op: "i32.ne" },
    { op: "i32.xor" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: PC },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: PC },
      ],
      else: [
        { op: "i32.const", value: 1 },
        { op: "local.set", index: FAILED },
      ],
    },
  ];
}

/** Conditionally ASCII-fold the i32 on the stack when bit 0 of the operand in
 *  local B (ci) is set. `foldCh` re-stages through TMPI, so staging here first is
 *  safe. Used by the BACKREF compare loop. */
function foldChIf(): NeutralInstr[] {
  return [
    { op: "local.set", index: TMPI },
    ...backrefBit(BACKREF_FOLDS),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "local.get", index: TMPI }, ...foldCh()],
      else: [{ op: "local.get", index: TMPI }],
    },
  ];
}

/** The bit `bit` of a BACKREF's operand b, zero or not. */
const backrefBit = (bit: number): NeutralInstr[] => [
  { op: "local.get", index: B },
  { op: "i32.const", value: bit },
  { op: "i32.and" },
];

/**
 * (#9676) FAILED where a BACKREF of `u` mode, its `blen` units matched at `sp`, ends between the halves of a surrogate
 * pair: the matcher compares code points (§22.2.2.9), and half of one equals none. Of no units it stays where it is.
 */
function splitPairFails({ strDataTypeIdx }: Operands): NeutralInstr[] {
  const unitAtEnd = (before: 0 | 1): NeutralInstr[] => [
    { op: "local.get", index: SDATA },
    { op: "local.get", index: SOFF },
    { op: "local.get", index: JJ },
    { op: "i32.add" },
    { op: "i32.const", value: before },
    { op: "i32.sub" },
    { op: "sequence.get_unsigned", type: strDataTypeIdx },
    { op: "local.set", index: C1 },
  ];
  return [
    { op: "local.get", index: SP },
    { op: "local.get", index: BLEN },
    { op: "local.get", index: DIR },
    { op: "i32.mul" },
    { op: "i32.add" },
    { op: "local.set", index: JJ },
    ...backrefBit(BACKREF_CODE_POINTS),
    { op: "i32.const", value: 0 },
    { op: "i32.ne" },
    { op: "local.get", index: BLEN },
    { op: "i32.const", value: 0 },
    { op: "i32.ne" },
    { op: "i32.and" },
    { op: "local.get", index: JJ },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "i32.and" },
    { op: "local.get", index: JJ },
    { op: "local.get", index: SLEN },
    { op: "i32.lt_s" },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...unitAtEnd(0),
        ...inRange(C1, 0xdc00, 0xdfff),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...unitAtEnd(1),
            ...inRange(C1, 0xd800, 0xdbff),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "i32.const", value: 1 },
                { op: "local.set", index: FAILED },
              ],
            },
          ],
        },
      ],
    },
  ];
}

/** BACKREF (#1912): operand a = group index, b = its two bits. Mirrors
 *  the BACKREF arm in regex/vm.ts: an unset group matches empty (§22.2.2.9
 *  step 3); otherwise the captured span is compared unit-by-unit at sp.
 *  FAILED doubles as the mismatch flag for the compare loop. */
export function backrefArm(operands: Operands): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr, strDataTypeIdx: strDataIdx } = operands;
  return [
    // gs = caps[2a]; ge = caps[2a+1]
    { op: "local.get", index: CAPS },
    { op: "local.get", index: A },
    { op: "i32.const", value: 2 },
    { op: "i32.mul" },
    { op: "sequence.get", type: i32Arr },
    { op: "local.set", index: GS },
    { op: "local.get", index: CAPS },
    { op: "local.get", index: A },
    { op: "i32.const", value: 2 },
    { op: "i32.mul" },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "sequence.get", type: i32Arr },
    { op: "local.set", index: GE },
    // unset group (either slot -1) matches empty: pc++
    { op: "local.get", index: GS },
    { op: "i32.const", value: 0 },
    { op: "i32.lt_s" },
    { op: "local.get", index: GE },
    { op: "i32.const", value: 0 },
    { op: "i32.lt_s" },
    { op: "i32.or" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: PC },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: PC },
      ],
      else: [
        // blen = ge - gs
        { op: "local.get", index: GE },
        { op: "local.get", index: GS },
        { op: "i32.sub" },
        { op: "local.set", index: BLEN },
        // out of room? dir>0: sp+blen > slen ; dir<0: sp-blen < 0 (#1911)
        { op: "local.get", index: DIR },
        { op: "i32.const", value: 0 },
        { op: "i32.gt_s" },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [
            { op: "local.get", index: SP },
            { op: "local.get", index: BLEN },
            { op: "i32.add" },
            { op: "local.get", index: SLEN },
            { op: "i32.gt_s" },
          ],
          else: [
            { op: "local.get", index: SP },
            { op: "local.get", index: BLEN },
            { op: "i32.sub" },
            { op: "i32.const", value: 0 },
            { op: "i32.lt_s" },
          ],
        },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            { op: "i32.const", value: 1 },
            { op: "local.set", index: FAILED },
          ],
          else: [
            // j = 0; unit-by-unit compare
            { op: "i32.const", value: 0 },
            { op: "local.set", index: JJ },
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    // if j >= blen: break (all units matched)
                    { op: "local.get", index: JJ },
                    { op: "local.get", index: BLEN },
                    { op: "i32.ge_s" },
                    { op: "br_if", depth: 1 },
                    // c1 = fold?(data[soff+gs+j])
                    { op: "local.get", index: SDATA },
                    { op: "local.get", index: SOFF },
                    { op: "local.get", index: GS },
                    { op: "i32.add" },
                    { op: "local.get", index: JJ },
                    { op: "i32.add" },
                    { op: "sequence.get_unsigned", type: strDataIdx },
                    ...foldChIf(),
                    { op: "local.set", index: C1 },
                    // c2 = fold?(data[soff+base+j]); mismatch → FAILED=1, break.
                    // base = sp + ((dir-1)>>1)*blen — sp forward, sp-blen
                    // backwards (#1911): the captured span is matched against
                    // the units ENDING at sp, compared left-to-right.
                    { op: "local.get", index: SDATA },
                    { op: "local.get", index: SOFF },
                    { op: "local.get", index: SP },
                    { op: "i32.add" },
                    { op: "local.get", index: DIR },
                    { op: "i32.const", value: 1 },
                    { op: "i32.sub" },
                    { op: "i32.const", value: 1 },
                    { op: "i32.shr_s" },
                    { op: "local.get", index: BLEN },
                    { op: "i32.mul" },
                    { op: "i32.add" },
                    { op: "local.get", index: JJ },
                    { op: "i32.add" },
                    { op: "sequence.get_unsigned", type: strDataIdx },
                    ...foldChIf(),
                    { op: "local.get", index: C1 },
                    { op: "i32.ne" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [
                        { op: "i32.const", value: 1 },
                        { op: "local.set", index: FAILED },
                        { op: "br", depth: 2 },
                      ],
                    },
                    // j++
                    { op: "local.get", index: JJ },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: JJ },
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            ...splitPairFails(operands),
            // matched: sp += dir*blen; pc++
            { op: "local.get", index: FAILED },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: SP },
                { op: "local.get", index: BLEN },
                { op: "local.get", index: DIR },
                { op: "i32.mul" },
                { op: "i32.add" },
                { op: "local.set", index: SP },
                { op: "local.get", index: PC },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: PC },
              ],
            },
          ],
        },
      ],
    },
  ];
}

/** Read a program word relative to a VM instruction index. */
export function readProg(type: TypeHandle, offset: number, pc = PC): NeutralInstr[] {
  const base = mul(get(pc), c(INSTR_WIDTH));
  return [...get(PROG), ...(offset ? add(base, c(offset)) : base), { op: "sequence.get", type }];
}

/** The assertion chooses its own direction, independent of its parent. */
const lookBehind = (): NeutralInstr[] => and(get(B), c(2));
const negatedAssertion = (): NeutralInstr[] => and(get(B), c(1));

/** A private stack makes the assertion atomic. Only positive success keeps sub-captures. */
function recursiveLookaround(operands: Operands): NeutralInstr[] {
  // Passing zero slots suppresses snapshots inside the assertion too. The VM keeps its own
  // stack and budget and reads the original subject at the original position.
  const readOnly = and(get(B), c(LOOKAROUND_READ_ONLY));
  const slots = operands.inlineLiteralAssertions === false ? get(NSLOTS) : sel(I32, readOnly, c(0), get(NSLOTS));
  const args = [get(PROG), get(CTAB), slots, ...[SDATA, SOFF, SLEN, SP, CAPS, A].map(get)];
  const direction = sel(I32, lookBehind(), c(-1), c(1));
  return [
    ...snapshotCaps(operands, "fresh", slots),
    ...set(TMPI, call(operands.runFuncIdx, ...args, direction)),
    ...if_(
      xor(get(TMPI), negatedAssertion()),
      [...if_(negatedAssertion(), restoreCaps(operands, SNAP, slots)), ...inc(PC)],
      [...restoreCaps(operands, SNAP, slots), ...set(FAILED, c(1))],
    ),
  ];
}

/** An exact CHAR miss decides even a long assertion before any capture can
 * change. A hit decides it only before MATCH. Otherwise recurse from the
 * original position with the full step budget. */
export function lookaroundArm(operands: Operands): NeutralInstr[] {
  const fallback = recursiveLookaround(operands);
  if (operands.inlineLiteralAssertions === false) return fallback;
  const word = (offset: number) => readProg(operands.i32ArrayTypeIdx, offset, A);
  // A CHAR operand is a UTF-16 code unit, never neighbourUnit's -1 sentinel.
  const unit = sel(I32, lookBehind(), neighbourUnit(operands, false), neighbourUnit(operands, true));
  const decided = andThen(eq(word(0), c(ReOp.CHAR)), [
    ...set(TMPI, eq(unit, word(1))),
    ...or(eqz(get(TMPI)), eq(word(INSTR_WIDTH), c(ReOp.MATCH))),
  ]);
  // A mask miss decides only a forward assertion strictly inside the subject.
  // At the end an anchor could match. Colliding bits always take the full path.
  const mask = and(get(B), c(LOOKAROUND_STARTS));
  const possible = or(get(B), c(~LOOKAROUND_STARTS));
  const bit = shl(c(1), neighbourUnit(operands, true));
  const miss = and(lt(get(SP), get(SLEN)), eqz(and(possible, bit)));
  // A nonempty mask proves the first opcode is SPLIT, so the CHAR test cannot apply.
  const known = sel(I32, mask, [...set(TMPI, c(0)), ...miss], decided);
  return if_(known, if_(xor(get(TMPI), negatedAssertion()), inc(PC), set(FAILED, c(1))), fallback);
}

// Grow STACK if TOP == CAP_USED: double capacity, array.copy old -> new.
function growStackIfFull(operands: Operands): NeutralInstr[] {
  const { frameArrayTypeIdx: frameArrIdx } = operands;
  return [
    { op: "local.get", index: TOP },
    { op: "local.get", index: CAP_USED },
    { op: "i32.ge_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // newCap = CAP_USED * 2
        { op: "local.get", index: CAP_USED },
        { op: "i32.const", value: 2 },
        { op: "i32.mul" },
        { op: "local.set", index: CAP_USED },
        // NEWSTACK = array.new_default(newCap)
        { op: "local.get", index: CAP_USED },
        { op: "sequence.new_default", type: frameArrIdx },
        { op: "local.set", index: NEWSTACK },
        // copy old (TOP frames) into new
        { op: "local.get", index: NEWSTACK },
        { op: "i32.const", value: 0 },
        { op: "local.get", index: STACK },
        { op: "i32.const", value: 0 },
        { op: "local.get", index: TOP },
        { op: "sequence.copy", to: frameArrIdx, from: frameArrIdx },
        { op: "local.get", index: NEWSTACK },
        { op: "local.set", index: STACK },
      ],
    },
  ];
}

/**
 * Store `{pc: target, sp: position, caps: snap}` at `stack[top]` and bump
 * `top`. On a delayed push, B and SP may already belong to a later step.
 *
 * With frame reuse on, a slot that already holds a frame from an earlier push
 * — of this run OR, thanks to the #3673 round 22 stack pool, of a previous one
 * — is written in place instead of being replaced. A frame at or above `top` is
 * dead by definition (it was popped, and the pop copies all three fields into
 * locals before anything can push again), and a frame is only ever stored back
 * at the index it was read from, so no two stack slots can alias. `array.copy`
 * on growth preserves index identity; the freshly grown tail is null and falls
 * to the allocating arm.
 */
function pushFrame(operands: Operands, target: number, position: number): NeutralInstr[] {
  const { frameTypeIdx: frameIdx, frameArrayTypeIdx: frameArrIdx, reuseFrames } = operands;
  const allocate: NeutralInstr[] = [
    { op: "local.get", index: target },
    { op: "local.get", index: position },
    { op: "local.get", index: SNAP },
    { op: "record.new", type: frameIdx },
    { op: "local.set", index: FRAME },
    { op: "local.get", index: STACK },
    { op: "local.get", index: TOP },
    { op: "local.get", index: FRAME },
    { op: "sequence.set", type: frameArrIdx },
  ];
  const bump: NeutralInstr[] = [
    { op: "local.get", index: TOP },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: TOP },
  ];
  if (!reuseFrames) return [...snapshotCaps(operands, "fresh"), ...allocate, ...bump];
  const slot: NeutralInstr[] = [
    { op: "local.get", index: STACK },
    { op: "local.get", index: TOP },
    { op: "sequence.get", type: frameArrIdx },
  ];
  // Keep the legacy module's ordering. Prepared reads the inactive slot
  // before the copy so the same lookup serves the buffer and the frame.
  const snapshot: NeutralInstr[] = operands.typedLocalJoins
    ? [
        ...slot,
        { op: "local.set", index: FRAME },
        ...snapshotCaps(operands, "frame"),
        { op: "local.get", index: FRAME },
      ]
    : [...snapshotCaps(operands, "fresh"), ...slot, { op: "local.tee", index: FRAME }];
  return [
    ...snapshot,
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: allocate,
      else: [
        // Already in the slot at this index — rewrite the three fields.
        { op: "local.get", index: FRAME },
        { op: "object.non_null" },
        { op: "local.get", index: target },
        { op: "record.set", type: frameIdx, field: 0 },
        { op: "local.get", index: FRAME },
        { op: "object.non_null" },
        { op: "local.get", index: position },
        { op: "record.set", type: frameIdx, field: 1 },
        { op: "local.get", index: FRAME },
        { op: "object.non_null" },
        { op: "local.get", index: SNAP },
        { op: "record.set", type: frameIdx, field: 2 },
      ],
    },
    ...bump,
  ];
}
