// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Body of `__regex_search`, the start-position scan of the native RegExp
 * engine: it tries `__regex_run` at each position from `startIdx` and returns
 * 1 with `caps` filled on the first match. Mirrors `search` in
 * `src/codegen/regex/vm.ts`.
 */
import {
  counterLoopInstrs,
  whileLoopInstrs,
  ifEmpty,
  localGet as get,
  localSet as set,
  i32Const as n,
} from "./emit-idioms.js";
import { INSTR_WIDTH, REGEX_ANCHORED_LITERAL_ALTS_MARKER, ReOp } from "../../contracts/regexp-bytecode.js";
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { REGEXP_RUN_BUDGET_EXHAUSTED, type RegExpVmBody } from "./regexp-vm-bodies.js";
import {
  add,
  and,
  block,
  br,
  brIf,
  c,
  eq,
  eqz,
  ge,
  geU,
  get as read,
  if_,
  inc,
  loop,
  mul,
  ne,
  or,
  resolveLabels,
  set as write,
  shl,
  sub,
  type X,
} from "./regexp-pattern-compiler/dsl.js";

export interface RegExpSearchOperands {
  /** Prepared only. Keep the retiring emitter's search body unchanged. */
  filterAlternatives?: boolean;
  /** `array (mut i32)`: programs, class tables and capture slots. */
  i32ArrayTypeIdx: TypeHandle;
  /** `array (mut i16)`: the subject's code units. */
  strDataTypeIdx: TypeHandle;
  runFuncIdx: FuncHandle;
  /**
   * `__regex_search_linear`, when the target has the linear fallback: it
   * finishes a scan whose `__regex_run` attempt exhausted its step budget.
   */
  linearSearchFuncIdx: FuncHandle | undefined;
  /** Throws for a poisoned program (`nSlots == 0`); must not fall through. */
  poisonThrow: readonly NeutralInstr[];
  /**
   * The matchers of programs that are no bytecode: the indexed literal
   * alternation, which only the runtime pattern compiler produces, and (#8988) a
   * literal with a function of its own. They run ahead of every generic path and
   * own the locals that follow the scan's own (`altBodyLen` is the last).
   */
  head: { readonly locals: readonly LocalDef[]; readonly body: readonly NeutralInstr[] };
}
type Operands = Readonly<RegExpSearchOperands>;

// Local indices of `__regex_search`: its nine parameters, then its declared locals.
const PROG = 0,
  CTAB = 1,
  NSLOTS = 2,
  SDATA = 3,
  SOFF = 4,
  SLEN = 5,
  START = 6,
  STICKY = 7,
  CAPS = 8;
const I = 9; // current start position
const PC = 10; // (#3673 round 20) anchored-detection scan cursor
const LEADCH = 11; // (#3673 round 29) leading literal code unit, -1 when none
const ALT_POS = 12,
  ALT_INDEX = 13,
  ALT_MATCH = 14,
  ALT_BODY_LEN = 15;
/** First local index after the scan's own: where `head`'s locals start. */
const EXTENSION_LOCAL = ALT_BODY_LEN + 1;

/** Returns from the function when `prog` is the raw literal-alternation representation. */
function rawLiteralAltSearch(operands: Operands): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr, strDataTypeIdx: strDataIdx } = operands;
  return [
    // Runtime-compiled `^(?:literal|literal|...)$` with no flags. Acorn builds
    // its keyword/reserved-word predicates in this exact generic form. Compare
    // the subject directly against each literal instead of interpreting a
    // SPLIT/JMP/CHAR backtracking program for every identifier.
    { op: "local.get", index: PROG },
    { op: "sequence.length" },
    { op: "i32.const", value: 3 },
    { op: "i32.ge_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: PROG },
        { op: "i32.const", value: 0 },
        { op: "sequence.get", type: i32Arr },
        { op: "i32.const", value: REGEX_ANCHORED_LITERAL_ALTS_MARKER },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            // A non-multiline ^ can only match at index zero. Negative starts
            // are ToLength-clamped to zero by the ordinary search path.
            { op: "local.get", index: START },
            { op: "i32.const", value: 0 },
            { op: "i32.gt_s" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [{ op: "i32.const", value: 0 }, { op: "return" }],
            },
            { op: "local.get", index: PROG },
            { op: "i32.const", value: 1 },
            { op: "sequence.get", type: i32Arr },
            { op: "local.set", index: ALT_BODY_LEN },
            { op: "i32.const", value: 0 },
            { op: "local.set", index: ALT_POS },
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "i32.const", value: 0 },
                    { op: "local.set", index: ALT_INDEX },
                    { op: "i32.const", value: 1 },
                    { op: "local.set", index: ALT_MATCH },
                    {
                      op: "block",
                      blockType: { kind: "empty" },
                      body: [
                        {
                          op: "loop",
                          blockType: { kind: "empty" },
                          body: [
                            { op: "local.get", index: ALT_POS },
                            { op: "local.get", index: ALT_INDEX },
                            { op: "i32.add" },
                            { op: "local.get", index: ALT_BODY_LEN },
                            { op: "i32.ge_s" },
                            { op: "br_if", depth: 1 },
                            { op: "local.get", index: PROG },
                            { op: "i32.const", value: 3 },
                            { op: "local.get", index: ALT_POS },
                            { op: "i32.add" },
                            { op: "local.get", index: ALT_INDEX },
                            { op: "i32.add" },
                            { op: "sequence.get", type: i32Arr },
                            { op: "i32.const", value: 0x7c },
                            { op: "i32.eq" },
                            { op: "br_if", depth: 1 },
                            { op: "local.get", index: ALT_MATCH },
                            {
                              op: "if",
                              blockType: { kind: "empty" },
                              then: [
                                { op: "local.get", index: ALT_INDEX },
                                { op: "local.get", index: SLEN },
                                { op: "i32.ge_s" },
                                {
                                  op: "if",
                                  blockType: { kind: "empty" },
                                  then: [
                                    { op: "i32.const", value: 0 },
                                    { op: "local.set", index: ALT_MATCH },
                                  ],
                                  else: [
                                    { op: "local.get", index: SDATA },
                                    { op: "local.get", index: SOFF },
                                    { op: "local.get", index: ALT_INDEX },
                                    { op: "i32.add" },
                                    { op: "sequence.get_unsigned", type: strDataIdx },
                                    { op: "local.get", index: PROG },
                                    { op: "i32.const", value: 3 },
                                    { op: "local.get", index: ALT_POS },
                                    { op: "i32.add" },
                                    { op: "local.get", index: ALT_INDEX },
                                    { op: "i32.add" },
                                    { op: "sequence.get", type: i32Arr },
                                    { op: "i32.ne" },
                                    {
                                      op: "if",
                                      blockType: { kind: "empty" },
                                      then: [
                                        { op: "i32.const", value: 0 },
                                        { op: "local.set", index: ALT_MATCH },
                                      ],
                                    },
                                  ],
                                },
                              ],
                            },
                            { op: "local.get", index: ALT_INDEX },
                            { op: "i32.const", value: 1 },
                            { op: "i32.add" },
                            { op: "local.set", index: ALT_INDEX },
                            { op: "br", depth: 0 },
                          ],
                        },
                      ],
                    },
                    { op: "local.get", index: ALT_MATCH },
                    { op: "local.get", index: ALT_INDEX },
                    { op: "local.get", index: SLEN },
                    { op: "i32.eq" },
                    { op: "i32.and" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [
                        { op: "local.get", index: CAPS },
                        { op: "i32.const", value: 0 },
                        { op: "i32.const", value: 0 },
                        { op: "sequence.set", type: i32Arr },
                        { op: "local.get", index: CAPS },
                        { op: "i32.const", value: 1 },
                        { op: "local.get", index: SLEN },
                        { op: "sequence.set", type: i32Arr },
                        { op: "i32.const", value: 1 },
                        { op: "return" },
                      ],
                    },
                    { op: "local.get", index: ALT_POS },
                    { op: "local.get", index: ALT_INDEX },
                    { op: "i32.add" },
                    { op: "local.get", index: ALT_BODY_LEN },
                    { op: "i32.ge_s" },
                    { op: "br_if", depth: 1 },
                    { op: "local.get", index: ALT_POS },
                    { op: "local.get", index: ALT_INDEX },
                    { op: "i32.add" },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: ALT_POS },
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            { op: "i32.const", value: 0 },
            { op: "return" },
          ],
        },
      ],
    },
  ];
}

function programWord(type: TypeHandle, at: X, offset: number): X {
  return [get(PROG), ...(offset ? add(at, c(offset)) : at), { op: "sequence.get", type }];
}

/**
 * A bit for each possible initial unit modulo 32. Collisions cost a normal
 * attempt. Publish only after every arm needs a known unit. The indexed
 * matcher is finished and the scan has not initialized I yet.
 */
function alternativeStarts(type: TypeHandle): X {
  const cursor = I,
    resume = ALT_POS,
    budget = ALT_INDEX,
    mask = ALT_MATCH,
    ranges = ALT_BODY_LEN;
  const word = (offset: number, at = read(cursor)) => programWord(type, at, offset);
  const target = (offset: number) => mul(word(offset), c(INSTR_WIDTH));
  const check = (at: X, last = INSTR_WIDTH - 1) =>
    brIf("unknown", geU(add(at, c(last)), [get(PROG), { op: "sequence.length" }]));
  const checkTable = (index: X) => brIf("unknown", geU(index, [get(CTAB), { op: "sequence.length" }]));
  const is = (op: ReOp) => eq(word(0), c(op));
  const include = (unit: X) => write(mask, or(read(mask), shl(c(1), unit)));
  // A positive class of singletons contributes one bit per member. Use
  // the same work budget for instructions and table entries.
  const table = (index: X): X => [get(CTAB), ...index, { op: "sequence.get", type }];
  const high = add(word(1), mul(read(ranges), c(2)));
  const low = sub(high, c(1));
  const takeClass = [
    ...brIf("unknown", ne(word(0), c(ReOp.CLASS))),
    ...brIf("unknown", word(2)),
    ...checkTable(word(1)),
    ...write(ranges, table(word(1))),
    ...brIf("unknown", geU(read(ranges), read(budget))),
    ...checkTable(high),
    ...write(budget, sub(read(budget), read(ranges))),
    ...if_(
      read(ranges),
      loop("range", [
        ...brIf("unknown", ne(table(low), table(high))),
        ...include(table(low)),
        ...inc(ranges, -1),
        ...brIf("range", read(ranges)),
      ]),
    ),
  ];
  // A lookaround can itself exhaust the execution budget. Only step over
  // a one-unit assertion with no captures or alternatives.
  const assertion = [
    ...check(target(1), 2 * INSTR_WIDTH - 1),
    ...brIf("unknown", ne(word(0, target(1)), c(ReOp.CHAR))),
    ...brIf("unknown", ne(word(INSTR_WIDTH, target(1)), c(ReOp.MATCH))),
  ];
  // Follow the right spine of SPLITs. One saved right target suffices
  // because a nested choice on the left cancels the entire filter.
  return resolveLabels(
    block("finished", [
      ...block("unknown", [
        ...brIf("unknown", read(STICKY)),
        ...brIf("unknown", ne(word(0, read(PC)), c(ReOp.SPLIT))),
        ...write(cursor, read(PC)),
        ...write(resume, c(-1)),
        ...write(budget, c(16)),
        ...write(mask, c(0)),
        ...loop("arm", [
          ...brIf("unknown", eqz(read(budget))),
          ...inc(budget, -1),
          ...check(read(cursor)),
          ...if_(is(ReOp.SPLIT), [
            ...brIf("unknown", ne(read(resume), c(-1))),
            ...write(resume, target(2)),
            ...write(cursor, target(1)),
            ...br("arm"),
          ]),
          ...if_(or(is(ReOp.SAVE), is(ReOp.LOOKAROUND)), [
            ...if_(is(ReOp.LOOKAROUND), assertion),
            ...inc(cursor, INSTR_WIDTH),
            ...br("arm"),
          ]),
          ...if_(is(ReOp.CHAR), include(word(1)), takeClass),
          ...if_(eq(read(resume), c(-1)), br("finished")),
          ...write(cursor, read(resume)),
          ...write(resume, c(-1)),
          ...br("arm"),
        ]),
      ]),
      ...write(mask, c(0)),
    ]),
  );
}

/** Stop before reading the end. The VM still decides whether an empty tail matches. */
function skipUntil(type: TypeHandle, enabled: X, accepts: (unit: X) => X): X {
  const unit: X = [get(SDATA), get(SOFF), get(I), { op: "i32.add" }, { op: "sequence.get_unsigned", type }];
  return resolveLabels(
    if_(
      enabled,
      block(
        "try",
        loop("skip", [
          ...brIf("try", ge(read(I), read(SLEN))),
          ...brIf("try", accepts(unit)),
          ...inc(I),
          ...br("skip"),
        ]),
      ),
    ),
  );
}

/**
 * A leading CHAR can skip mismatching units in a non-sticky scan. A non-multiline BOL
 * admits only position zero. After any initial SAVEs, also recognize ^a|^b|^c (#9728):
 * follow the right side of each SPLIT only if its left starts with that assertion.
 * A CHAR reached on the right is never a filter for the whole expression.
 */
function detectLeadingOp({ i32ArrayTypeIdx: type, filterAlternatives }: Operands): NeutralInstr[] {
  // PC and I are word offsets. Branch targets are instruction indices. I is free
  // until scanPositions initializes it. Only inspect complete bytecode triples.
  const word = (at: number, offset = 0) => programWord(type, read(at), offset);
  const outside = (at: number): NeutralInstr[] => [
    get(at),
    n(2),
    { op: "i32.add" },
    get(PROG),
    { op: "sequence.length" },
    { op: "i32.ge_u" },
  ];
  const anchored = (at: number): NeutralInstr[] => [
    ...word(at),
    n(ReOp.BOL),
    { op: "i32.eq" },
    ...word(at, 1),
    { op: "i32.eqz" },
    { op: "i32.and" },
  ];
  const stop = (): PlainInstr => ({ op: "br_if", depth: 1 });
  return [
    ...(filterAlternatives ? write(ALT_MATCH, c(0)) : []),
    n(-1),
    set(LEADCH),
    n(0),
    set(PC),
    ...whileLoopInstrs<NeutralInstr>([
      ...outside(PC),
      stop(),
      ...word(PC),
      n(ReOp.SAVE),
      { op: "i32.ne" },
      stop(),
      get(PC),
      n(INSTR_WIDTH),
      { op: "i32.add" },
      set(PC),
    ]),
    ...outside(PC),
    { op: "i32.eqz" },
    ifEmpty<NeutralInstr>([
      ...word(PC),
      n(ReOp.CHAR),
      { op: "i32.eq" },
      ifEmpty<NeutralInstr>([...word(PC, 1), set(LEADCH)]),
      ...(filterAlternatives ? alternativeStarts(type) : []),
      // Limit speculative work for long alternations that might match immediately.
      // The literal-alternation matcher has already finished using ALT_INDEX.
      n(0),
      set(ALT_INDEX),
      ...counterLoopInstrs<NeutralInstr>({
        i: ALT_INDEX,
        bound: [n(16)],
        body: [
          ...anchored(PC),
          ifEmpty<NeutralInstr>([n(1), set(STICKY), { op: "br", depth: 2 }]),
          ...word(PC),
          n(ReOp.SPLIT),
          { op: "i32.ne" },
          stop(),
          ...word(PC, 1),
          n(INSTR_WIDTH),
          { op: "i32.mul" },
          set(I),
          ...outside(I),
          stop(),
          ...anchored(I),
          { op: "i32.eqz" },
          stop(),
          ...word(PC, 2),
          n(INSTR_WIDTH),
          { op: "i32.mul" },
          set(PC),
          ...outside(PC),
          stop(),
        ],
      }),
    ]),
  ];
}

/**
 * Spliced right after the `__regex_run` call, whose result is on the stack:
 * on {@link REGEXP_RUN_BUDGET_EXHAUSTED} return the linear search's answer for
 * the rest of the scan (start = the failed attempt's position); otherwise leave
 * the result for the match test.
 */
function linearFallback(operands: Operands, runResult: number): NeutralInstr[] {
  const { linearSearchFuncIdx } = operands;
  if (linearSearchFuncIdx === undefined) return [];
  return [
    { op: "local.tee", index: runResult },
    { op: "local.get", index: runResult },
    { op: "i32.const", value: REGEXP_RUN_BUDGET_EXHAUSTED },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...[PROG, CTAB, NSLOTS, SDATA, SOFF, SLEN, I, STICKY, CAPS].map(
          (index): PlainInstr => ({ op: "local.get", index }),
        ),
        { op: "call", funcIdx: linearSearchFuncIdx },
        { op: "return" },
      ],
    },
    { op: "local.get", index: runResult },
  ];
}

/** One `__regex_run` attempt per start position, returning 1 on the first match. */
function scanPositions(operands: Operands, runResult: number): NeutralInstr[] {
  const { i32ArrayTypeIdx: i32Arr, strDataTypeIdx: strDataIdx, runFuncIdx: runIdx } = operands;
  return [
    // i = max(0, start)
    // `select` returns its 1st operand when the condition is non-zero, so to
    // compute `start < 0 ? 0 : start` the operands must be (0, start, start<0):
    // [val_if_true=0, val_if_false=start, cond=(start<0)]. (The earlier order
    // [start, 0, start<0] yielded the inverse — `start<0 ? start : 0` — which
    // returned 0 for every non-negative start, so any `__regex_search` with a
    // positive `startIdx` rescanned from 0 and global replace/match looped
    // forever re-matching the first hit. #1539 Phase 2c.)
    { op: "i32.const", value: 0 },
    { op: "local.get", index: START },
    { op: "local.get", index: START },
    { op: "i32.const", value: 0 },
    { op: "i32.lt_s" },
    { op: "select" }, // start < 0 ? 0 : start
    { op: "local.set", index: I },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // if i > slen: break (no match)
            { op: "local.get", index: I },
            { op: "local.get", index: SLEN },
            { op: "i32.gt_s" },
            { op: "br_if", depth: 1 },
            // Sticky searches must try the requested position, even on a mismatch.
            ...skipUntil(strDataIdx, and(eqz(read(STICKY)), ge(read(LEADCH), c(0))), (unit) => eq(unit, read(LEADCH))),
            ...(operands.filterAlternatives
              ? skipUntil(strDataIdx, read(ALT_MATCH), (unit) => and(read(ALT_MATCH), shl(c(1), unit)))
              : []),
            // re-init caps to -1
            { op: "local.get", index: CAPS },
            { op: "i32.const", value: 0 },
            { op: "i32.const", value: -1 },
            { op: "local.get", index: NSLOTS },
            { op: "sequence.fill", type: i32Arr },
            // if __regex_run(... entryPc=0, dir=+1) at i: return 1
            { op: "local.get", index: PROG },
            { op: "local.get", index: CTAB },
            { op: "local.get", index: NSLOTS },
            { op: "local.get", index: SDATA },
            { op: "local.get", index: SOFF },
            { op: "local.get", index: SLEN },
            { op: "local.get", index: I },
            { op: "local.get", index: CAPS },
            { op: "i32.const", value: 0 },
            { op: "i32.const", value: 1 },
            { op: "call", funcIdx: runIdx },
            ...linearFallback(operands, runResult),
            { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 1 }, { op: "return" }] },
            // if sticky: break (only the start position is tried)
            { op: "local.get", index: STICKY },
            { op: "br_if", depth: 1 },
            // i++
            { op: "local.get", index: I },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: I },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

/**
 * `__regex_search(prog, classTable, nSlots, strData, strOff, strLen, startIdx,
 * sticky, caps) -> i32`.
 *
 * Returns 1 with `caps` filled on the first match at or after `startIdx`, 0
 * otherwise. When `sticky` is non-zero (the `y` flag) only `startIdx` is
 * tried. `caps` is re-initialised to -1 before each attempt.
 */
export function buildRegExpSearchBody(operands: Readonly<RegExpSearchOperands>): RegExpVmBody {
  const { poisonThrow, head, linearSearchFuncIdx } = operands;
  const runResult = EXTENSION_LOCAL + head.locals.length;
  const fallbackLocals: LocalDef[] =
    linearSearchFuncIdx === undefined ? [] : [{ name: "runResult", type: { kind: "i32" } }];
  return {
    locals: [
      { name: "i", type: { kind: "i32" } },
      { name: "pc", type: { kind: "i32" } }, // (#3673 round 20)
      { name: "leadch", type: { kind: "i32" } }, // (#3673 round 29)
      { name: "altPos", type: { kind: "i32" } },
      { name: "altIndex", type: { kind: "i32" } },
      { name: "altMatch", type: { kind: "i32" } },
      { name: "altBodyLen", type: { kind: "i32" } },
      ...head.locals,
      ...fallbackLocals,
    ],
    body: [
      // (#4439) POISON GUARD — must precede every read of `prog` / `caps`.
      // `nSlots == 0` is unrepresentable for a compiled program (group 0 alone
      // makes it ≥ 2), so it means `__regex_compile_dynamic_simple` deferred an
      // out-of-subset pattern to here. Throw the catchable TypeError now, before
      // the VM can index a zero-length program or capture array — that OOB trap
      // is uncatchable and is exactly what the deferral must not resurrect.
      { op: "local.get", index: NSLOTS },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: [...poisonThrow] },
      ...head.body,
      ...rawLiteralAltSearch(operands),
      ...detectLeadingOp(operands),
      ...scanPositions(operands, runResult),
      { op: "i32.const", value: 0 },
    ],
  };
}
