// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6677 — the bytecode EMITTER of the runtime RegExp compiler, as Wasm.
 *
 * A port of `regexp-compiler/compile.ts` `Emitter.compileNode` over the flat AST: the
 * same Thompson/backtracking lowering (SPLIT/JMP), the same PROGRESS guards
 * for nullable loops (#1959), CLEAR at iteration heads (#1960), lookaround
 * sub-programs appended after MATCH (#1911, lookbehind bodies emitted
 * REVERSED with swapped SAVE order), and inline modifier scoping. The output
 * is the exact `[op, a, b]` record stream `__regex_run` interprets, so no VM
 * change is involved. (The compile-time literal-alternation trie is a pure
 * speed optimisation and is not reproduced.)
 */
import {
  BACKREF_CODE_POINTS,
  BACKREF_FOLDS,
  LOOKAROUND_READ_ONLY,
  LOOKAROUND_INDEX_SHIFT,
  INSTR_WIDTH,
  ReOp,
  RE_FLAG_I,
  RE_FLAG_M,
  RE_FLAG_S,
} from "../../../contracts/regexp-bytecode.js";
import {
  ERR_UNSUPPORTED,
  F_CI,
  F_CTAB,
  F_CLEN,
  F_DOTALL,
  F_MULTI,
  F_NSCR,
  F_NODES,
  F_PC,
  F_PEND,
  F_PENDLEN,
  F_PROG,
  F_REV,
  F_SBASE,
  F_T0,
  F_T1,
  F_UMODE,
  F_WIDE,
  K_ALT,
  K_ANY,
  K_BACKREF,
  K_BOL,
  K_CAT,
  K_CHAR,
  K_CLASS,
  K_CPCLASS,
  K_EOL,
  K_GROUP,
  K_LOOK,
  K_MOD,
  K_OPT,
  K_PLUS,
  K_REP,
  K_STAR,
  K_WB,
  N_A,
  N_B,
  N_C,
  N_CHILD,
  N_NEXT,
  ST,
  ag,
  arrRef,
  as,
  bail,
  defineRxFn,
  nf,
  nset,
  sg,
  ss,
  type RxEnv,
} from "./env.js";
import {
  I32,
  add,
  allOf,
  and,
  anyOf,
  block,
  br,
  brIf,
  c,
  call,
  drop,
  eq,
  eqz,
  ge,
  geU,
  get,
  gt,
  if_,
  inc,
  loop,
  lt,
  mul,
  ne,
  or,
  ret,
  sel,
  set,
  shl,
  shrU,
  sub,
  whileLoop,
  xor,
  type Locals,
  type X,
} from "./dsl.js";
import { ASCII_WORDS, asciiRange } from "../regexp-class-table.js";
import { alternativeStarts } from "../regexp-alternative-starts.js";
import { isAsciiLetter } from "./core.js";

const emit = (E: RxEnv, op: number, a: X = c(0), b: X = c(0)): X => call(E.fn.emit, ST, c(op), a, b);
const emitV = (E: RxEnv, op: number, a: X = c(0), b: X = c(0)): X => drop(emit(E, op, a, b));
/** `bit` where the state's `flag` is set, else 0. */
const bitWhere = (E: RxEnv, flag: number, bit: number): X => sel(I32, sg(E, flag), c(bit), c(0));
const progOperand = (pc: X, slot: X): X => add(mul(pc, c(3)), slot);
const patchAt = (E: RxEnv, pc: X, slot: X, value: X): X => as(E, sg(E, F_PROG), progOperand(pc, slot), value);
const patch = (E: RxEnv, pc: X, slot: number, value: X): X => patchAt(E, pc, c(slot), value);
const progGet = (E: RxEnv, pc: X, slot: number): X => ag(E, sg(E, F_PROG), progOperand(pc, c(slot)));
/** Snapshot of the emitter's i/s/m/reversed state as one i32. */
const snapshot = (E: RxEnv): X =>
  or(or(sg(E, F_CI), shl(sg(E, F_DOTALL), c(1))), or(shl(sg(E, F_MULTI), c(2)), shl(sg(E, F_REV), c(3))));
const restore = (E: RxEnv, state: X): X => [
  ...ss(E, F_CI, and(state, c(1))),
  ...ss(E, F_DOTALL, and(shrU(state, c(1)), c(1))),
  ...ss(E, F_MULTI, and(shrU(state, c(2)), c(1))),
  ...ss(E, F_REV, and(shrU(state, c(3)), c(1))),
];

export function defineEmitter(E: RxEnv, prepared = false): void {
  defineEmitNode(E);
  defineLists(E);
  defineLoops(E);
  defineAnalyses(E);
  defineEmitChar(E);
  defineDrain(E, prepared);
}

function defineEmitNode(E: RxEnv): void {
  const { fn } = E;
  defineRxFn(E, "emitNode", [I32], [], (L) => {
    const N = 1;
    const K = L.add("k");
    const A = L.add("a");
    const OFF = L.add("off");
    const PC = L.add("pc");
    const SAVED = L.add("saved");
    const CHILD = nf(E, get(N), N_CHILD);
    const on = (kind: number, body: X): X => if_(eq(get(K), c(kind)), [...body, ...ret()]);
    const save = (end: X): X => [
      ...emitV(E, ReOp.SAVE, add(mul(get(A), c(2)), end)),
      ...if_(nf(E, get(N), N_B), emitV(E, ReOp.SAVE, add(mul(nf(E, get(N), N_B), c(2)), end))),
    ];
    return [
      ...set(K, nf(E, get(N), 0)),
      ...set(A, nf(E, get(N), N_A)),
      ...on(K_CHAR, call(fn.emitChar, ST, get(A))),
      ...on(K_ANY, emitV(E, ReOp.ANY, sg(E, F_DOTALL))),
      ...if_(or(eq(get(K), c(K_CLASS)), eq(get(K), c(K_CPCLASS))), [
        // The class table entry is independent of the emitter state (folding
        // happened at parse time), so cache it across re-emissions.
        ...set(OFF, CHILD),
        ...if_(lt(get(OFF), c(0)), [
          ...set(OFF, call(fn.classOffset, ST, get(A), nf(E, get(N), N_B))),
          ...nset(E, get(N), N_CHILD, get(OFF)),
        ]),
        ...drop(
          call(
            fn.emit,
            ST,
            sel(I32, eq(get(K), c(K_CLASS)), c(ReOp.CLASS), c(ReOp.CPCLASS)),
            get(OFF),
            nf(E, get(N), N_C),
          ),
        ),
        ...ret(),
      ]),
      ...on(K_BOL, emitV(E, ReOp.BOL, allOf(sg(E, F_MULTI), eqz(get(A))))),
      ...on(K_EOL, emitV(E, ReOp.EOL, allOf(sg(E, F_MULTI), eqz(get(A))))),
      ...on(K_WB, if_(lt(CHILD, c(0)), emitV(E, ReOp.WBOUND, get(A)), call(fn.emitNode, ST, CHILD))),
      // The matcher compares a backreference by ASCII letters alone.
      ...on(K_BACKREF, [
        ...if_(allOf(sg(E, F_CI), or(sg(E, F_UMODE), sg(E, F_WIDE))), bail(E, ERR_UNSUPPORTED)),
        ...emitV(
          E,
          ReOp.BACKREF,
          get(A),
          or(bitWhere(E, F_CI, BACKREF_FOLDS), bitWhere(E, F_UMODE, BACKREF_CODE_POINTS)),
        ),
      ]),
      ...on(K_LOOK, [
        ...set(PC, emit(E, ReOp.LOOKAROUND, c(0), or(get(A), shl(nf(E, get(N), N_B), c(1))))),
        // Queue [body, patchPc, state]; the body's reversed flag is its own
        // direction, never inherited.
        ...set(SAVED, sg(E, F_PENDLEN)),
        ...ss(E, F_PEND, call(fn.grow, sg(E, F_PEND), add(get(SAVED), c(3)))),
        ...as(E, sg(E, F_PEND), get(SAVED), CHILD),
        ...as(E, sg(E, F_PEND), add(get(SAVED), c(1)), get(PC)),
        ...as(E, sg(E, F_PEND), add(get(SAVED), c(2)), or(and(snapshot(E), c(7)), shl(nf(E, get(N), N_B), c(3)))),
        ...ss(E, F_PENDLEN, add(get(SAVED), c(3))),
      ]),
      ...on(K_MOD, [
        ...set(SAVED, snapshot(E)),
        ...if_(and(get(A), c(RE_FLAG_I)), ss(E, F_CI, c(1))),
        ...if_(and(nf(E, get(N), N_B), c(RE_FLAG_I)), ss(E, F_CI, c(0))),
        ...if_(and(get(A), c(RE_FLAG_S)), ss(E, F_DOTALL, c(1))),
        ...if_(and(nf(E, get(N), N_B), c(RE_FLAG_S)), ss(E, F_DOTALL, c(0))),
        ...if_(and(get(A), c(RE_FLAG_M)), ss(E, F_MULTI, c(1))),
        ...if_(and(nf(E, get(N), N_B), c(RE_FLAG_M)), ss(E, F_MULTI, c(0))),
        ...call(fn.emitNode, ST, CHILD),
        ...restore(E, get(SAVED)),
      ]),
      ...on(K_CAT, call(fn.emitList, ST, CHILD)),
      ...on(K_ALT, call(fn.emitAlt, ST, get(N))),
      ...on(K_STAR, call(fn.emitStar, ST, CHILD, get(A))),
      ...on(K_PLUS, call(fn.emitPlus, ST, CHILD, get(A))),
      ...on(K_OPT, call(fn.emitOpt, ST, CHILD, get(A), c(1), c(0))),
      ...on(K_REP, call(fn.emitRep, ST, get(N))),
      ...on(K_GROUP, [
        // Reversed (lookbehind) bodies record the END slot first so capture
        // spans stay [left, right] while matching right-to-left.
        // (#8847) A group of a repeated name writes the name's alias beside its own capture.
        ...save(sg(E, F_REV)),
        ...call(fn.emitNode, ST, CHILD),
        ...save(eqz(sg(E, F_REV))),
      ]),
    ];
  });
}

/** emitList (CAT parts, reversed in a lookbehind body) and emitAlt. */
function defineLists(E: RxEnv): void {
  const { fn } = E;
  defineRxFn(E, "emitList", [I32], [], (L) => {
    const N = L.add("n");
    return [
      ...if_(sg(E, F_REV), [
        ...if_(lt(get(1), c(0)), ret()),
        ...call(fn.emitList, ST, nf(E, get(1), N_NEXT)),
        ...call(fn.emitNode, ST, get(1)),
        ...ret(),
      ]),
      ...set(N, get(1)),
      ...whileLoop("parts", ge(get(N), c(0)), [...call(fn.emitNode, ST, get(N)), ...set(N, nf(E, get(N), N_NEXT))]),
    ];
  });

  // For options [a,b,c]: SPLIT a,(b|c) ; a ; JMP end ; SPLIT b,c ; b ; JMP end ; c ; end.
  // The JMPs to `end` are chained through their own `a` operand and patched
  // once the end is known.
  defineRxFn(E, "emitAlt", [I32], [], (L) => {
    const OPT = L.add("opt");
    const SPLIT = L.add("split");
    const JMPS = L.add("jmps");
    const NEXT = L.add("next");
    const END = L.add("end");
    return [
      ...set(JMPS, c(-1)),
      ...set(OPT, nf(E, get(1), N_CHILD)),
      ...whileLoop("opts", ge(get(OPT), c(0)), [
        ...if_(
          ge(nf(E, get(OPT), N_NEXT), c(0)),
          [
            ...set(SPLIT, emit(E, ReOp.SPLIT)),
            ...patch(E, get(SPLIT), 1, add(get(SPLIT), c(1))),
            ...call(fn.emitNode, ST, get(OPT)),
            ...set(JMPS, emit(E, ReOp.JMP, get(JMPS))),
            ...patch(E, get(SPLIT), 2, sg(E, F_PC)),
          ],
          call(fn.emitNode, ST, get(OPT)),
        ),
        ...set(OPT, nf(E, get(OPT), N_NEXT)),
      ]),
      ...set(END, sg(E, F_PC)),
      ...whileLoop("patch", ge(get(JMPS), c(0)), [
        ...set(NEXT, progGet(E, get(JMPS), 1)),
        ...patch(E, get(JMPS), 1, get(END)),
        ...set(JMPS, get(NEXT)),
      ]),
    ];
  });
}

/** emitStar / emitPlus / emitOpt / emitRep / emitClear. */
function defineLoops(E: RxEnv): void {
  const { fn } = E;
  // Greedy: SAVE? g ; L1: SPLIT body,exit ; CLEAR? ; body ; PROGRESS? g ; JMP L1 ; exit
  defineRxFn(E, "emitStar", [I32, I32], [], (L) => {
    const CHILD = 1;
    const GREEDY = 2;
    const GUARD = L.add("guard");
    const L1 = L.add("l1");
    const BODY = L.add("body");
    const EXIT = L.add("exit");
    return [
      ...set(GUARD, c(-1)),
      ...if_(call(fn.canEmpty, ST, get(CHILD)), [
        ...set(GUARD, add(sg(E, F_SBASE), sg(E, F_NSCR))),
        ...ss(E, F_NSCR, add(sg(E, F_NSCR), c(1))),
        ...emitV(E, ReOp.SAVE, get(GUARD)),
      ]),
      ...set(L1, emit(E, ReOp.SPLIT)),
      ...set(BODY, sg(E, F_PC)),
      ...call(fn.emitClear, ST, get(CHILD)),
      ...call(fn.emitNode, ST, get(CHILD)),
      ...if_(ge(get(GUARD), c(0)), emitV(E, ReOp.PROGRESS, get(GUARD))),
      ...emitV(E, ReOp.JMP, sel(I32, ge(get(GUARD), c(0)), sub(get(L1), c(1)), get(L1))),
      ...set(EXIT, sg(E, F_PC)),
      ...patch(E, get(L1), 1, sel(I32, get(GREEDY), get(BODY), get(EXIT))),
      ...patch(E, get(L1), 2, sel(I32, get(GREEDY), get(EXIT), get(BODY))),
    ];
  });

  // Non-nullable: L1: CLEAR? ; body ; SPLIT L1,exit. Nullable: one mandatory
  // (cleared) body, then a guarded star for the remaining repetitions.
  defineRxFn(E, "emitPlus", [I32, I32], [], (L) => {
    const CHILD = 1;
    const GREEDY = 2;
    const L1 = L.add("l1");
    const SPLIT = L.add("split");
    const EXIT = L.add("exit");
    return [
      ...if_(call(fn.canEmpty, ST, get(CHILD)), [
        ...call(fn.emitClear, ST, get(CHILD)),
        ...call(fn.emitNode, ST, get(CHILD)),
        ...call(fn.emitStar, ST, get(CHILD), get(GREEDY)),
        ...ret(),
      ]),
      ...set(L1, sg(E, F_PC)),
      ...call(fn.emitClear, ST, get(CHILD)),
      ...call(fn.emitNode, ST, get(CHILD)),
      ...set(SPLIT, emit(E, ReOp.SPLIT)),
      ...set(EXIT, sg(E, F_PC)),
      ...patch(E, get(SPLIT), 1, sel(I32, get(GREEDY), get(L1), get(EXIT))),
      ...patch(E, get(SPLIT), 2, sel(I32, get(GREEDY), get(EXIT), get(L1))),
    ];
  });

  // emitOpt(st, body, greedy, count, follows): `count` optional iterations, as compile.ts's `compileOptional`: each
  // SAVE? g ; SPLIT body,end ; CLEAR? ; body ; PROGRESS? g (lazy swaps the targets). The SPLITs' exits are chained
  // through their operand until the end is known.
  defineRxFn(E, "emitOpt", [I32, I32, I32, I32], [], (L) => {
    const [CHILD, GREEDY, COUNT, FOLLOWS] = [1, 2, 3, 4];
    const NULLABLE = L.add("nullable");
    const GUARD = L.add("guard");
    const SPLIT = L.add("split");
    const SPLITS = L.add("splits");
    const EXIT = L.add("exit");
    return [
      ...set(NULLABLE, call(fn.canEmpty, ST, get(CHILD))),
      ...set(SPLITS, c(-1)),
      // The operand of a SPLIT that holds its exit.
      ...set(EXIT, sel(I32, get(GREEDY), c(2), c(1))),
      // One guard for all iterations.
      ...if_(get(NULLABLE), [
        ...set(GUARD, add(sg(E, F_SBASE), sg(E, F_NSCR))),
        ...ss(E, F_NSCR, add(sg(E, F_NSCR), c(1))),
      ]),
      ...whileLoop("iterations", get(COUNT), [
        ...if_(get(NULLABLE), emitV(E, ReOp.SAVE, get(GUARD))),
        ...set(SPLIT, emit(E, ReOp.SPLIT, get(SPLITS), get(SPLITS))),
        ...patchAt(E, get(SPLIT), sub(c(3), get(EXIT)), sg(E, F_PC)),
        ...set(SPLITS, get(SPLIT)),
        ...if_(get(FOLLOWS), call(fn.emitClear, ST, get(CHILD))),
        ...call(fn.emitNode, ST, get(CHILD)),
        ...if_(get(NULLABLE), emitV(E, ReOp.PROGRESS, get(GUARD))),
        ...set(FOLLOWS, c(1)),
        ...inc(COUNT, -1),
      ]),
      ...whileLoop("patch", ge(get(SPLITS), c(0)), [
        ...set(SPLIT, ag(E, sg(E, F_PROG), progOperand(get(SPLITS), get(EXIT)))),
        ...patchAt(E, get(SPLITS), get(EXIT), sg(E, F_PC)),
        ...set(SPLITS, get(SPLIT)),
      ]),
    ];
  });

  // {min,max}: `min` mandatory copies, then a star (unbounded) or max-min
  // optional copies.
  defineRxFn(E, "emitRep", [I32], [], (L) => {
    const I = L.add("i");
    const MIN = L.add("min");
    const MAX = L.add("max");
    const CHILD = L.add("child");
    const GREEDY = L.add("greedy");
    return [
      ...set(MIN, nf(E, get(1), N_A)),
      ...set(MAX, nf(E, get(1), N_B)),
      ...set(GREEDY, nf(E, get(1), N_C)),
      ...set(CHILD, nf(E, get(1), N_CHILD)),
      // (#8847) Every iteration after the first starts with the body's captures cleared.
      ...whileLoop("mandatory", lt(get(I), get(MIN)), [
        ...if_(get(I), call(fn.emitClear, ST, get(CHILD))),
        ...call(fn.emitNode, ST, get(CHILD)),
        ...inc(I),
      ]),
      ...if_(lt(get(MAX), c(0)), [...call(fn.emitStar, ST, get(CHILD), get(GREEDY)), ...ret()]),
      ...call(fn.emitOpt, ST, get(CHILD), get(GREEDY), sub(get(MAX), get(MIN)), get(MIN)),
    ];
  });

  // emitClear(st, body): CLEAR over the body's capture-group slot span, after capVisit cleared its names' aliases.
  defineRxFn(E, "emitClear", [I32], [], () => [
    ...ss(E, F_T0, c(0x7fffffff)),
    ...ss(E, F_T1, c(-1)),
    ...call(fn.capVisit, ST, get(1)),
    ...if_(
      ge(sg(E, F_T1), sg(E, F_T0)),
      emitV(E, ReOp.CLEAR, mul(sg(E, F_T0), c(2)), add(mul(sg(E, F_T1), c(2)), c(1))),
    ),
  ]);
}

/** canEmpty (nullability, conservative) and capVisit (capture span). */
function defineAnalyses(E: RxEnv): void {
  const { fn } = E;
  defineRxFn(E, "canEmpty", [I32], [I32], (L) => {
    const K = L.add("k");
    const N = L.add("n");
    const CHILD = nf(E, get(1), N_CHILD);
    return [
      ...set(K, nf(E, get(1), 0)),
      ...if_(
        anyOf(eq(get(K), c(K_CHAR)), eq(get(K), c(K_ANY)), eq(get(K), c(K_CLASS)), eq(get(K), c(K_CPCLASS))),
        ret(c(0)),
      ),
      ...if_(eq(get(K), c(K_PLUS)), ret(call(fn.canEmpty, ST, CHILD))),
      ...if_(eq(get(K), c(K_REP)), ret(or(eqz(nf(E, get(1), N_A)), call(fn.canEmpty, ST, CHILD)))),
      ...if_(or(eq(get(K), c(K_GROUP)), eq(get(K), c(K_MOD))), ret(call(fn.canEmpty, ST, CHILD))),
      ...if_(eq(get(K), c(K_CAT)), [
        ...set(N, CHILD),
        ...whileLoop("all", ge(get(N), c(0)), [
          ...if_(eqz(call(fn.canEmpty, ST, get(N))), ret(c(0))),
          ...set(N, nf(E, get(N), N_NEXT)),
        ]),
        ...ret(c(1)),
      ]),
      ...if_(eq(get(K), c(K_ALT)), [
        ...set(N, CHILD),
        ...whileLoop("some", ge(get(N), c(0)), [
          ...if_(call(fn.canEmpty, ST, get(N)), ret(c(1))),
          ...set(N, nf(E, get(N), N_NEXT)),
        ]),
        ...ret(c(0)),
      ]),
      // BACKREF, assertions, lookarounds, STAR, OPT: nullable.
      ...c(1),
    ];
  });

  // capVisit(st, node): fold the node's capture indices into T0 (min) / T1
  // (max), and CLEAR the alias of each group that has one (#8847). What a
  // lookaround captured stays set after it, so its groups count too.
  defineRxFn(E, "capVisit", [I32], [], (L) => {
    const K = L.add("k");
    const N = L.add("n");
    const A = L.add("a");
    return [
      ...set(K, nf(E, get(1), 0)),
      ...if_(eq(get(K), c(K_GROUP)), [
        ...set(A, nf(E, get(1), N_A)),
        ...if_(lt(get(A), sg(E, F_T0)), ss(E, F_T0, get(A))),
        ...if_(gt(get(A), sg(E, F_T1)), ss(E, F_T1, get(A))),
        ...set(A, mul(nf(E, get(1), N_B), c(2))),
        ...if_(get(A), emitV(E, ReOp.CLEAR, get(A), add(get(A), c(1)))),
      ]),
      ...if_(or(eq(get(K), c(K_CAT)), eq(get(K), c(K_ALT))), [
        ...set(N, nf(E, get(1), N_CHILD)),
        ...whileLoop("list", ge(get(N), c(0)), [...call(fn.capVisit, ST, get(N)), ...set(N, nf(E, get(N), N_NEXT))]),
        ...ret(),
      ]),
      ...if_(
        anyOf(
          eq(get(K), c(K_GROUP)),
          eq(get(K), c(K_STAR)),
          eq(get(K), c(K_PLUS)),
          eq(get(K), c(K_OPT)),
          eq(get(K), c(K_MOD)),
          eq(get(K), c(K_REP)),
          eq(get(K), c(K_LOOK)),
        ),
        call(fn.capVisit, ST, nf(E, get(1), N_CHILD)),
      ),
    ];
  });
}

/** emitChar(st, cp): one literal, with the emitter's case/direction state. */
function defineEmitChar(E: RxEnv): void {
  const { fn } = E;
  defineRxFn(E, "emitChar", [I32], [], (L) => {
    const CP = 1;
    const LEAD = L.add("lead");
    const TRAIL = L.add("trail");
    return [
      ...if_(gt(get(CP), c(0xffff)), [
        ...set(LEAD, add(c(0xd800), shrU(sub(get(CP), c(0x10000)), c(10)))),
        ...set(TRAIL, add(c(0xdc00), and(sub(get(CP), c(0x10000)), c(0x3ff)))),
        ...if_(
          sg(E, F_REV),
          [...emitV(E, ReOp.CHAR, get(TRAIL)), ...emitV(E, ReOp.CHAR, get(LEAD))],
          [...emitV(E, ReOp.CHAR, get(LEAD)), ...emitV(E, ReOp.CHAR, get(TRAIL))],
        ),
        ...ret(),
      ]),
      ...if_(
        allOf(sg(E, F_CI), isAsciiLetter(get(CP))),
        emitV(E, ReOp.CHARI, or(get(CP), c(0x20))),
        emitV(E, ReOp.CHAR, get(CP)),
      ),
    ];
  });
}

// A closed body through MATCH may contain an assertion proved independently.
// Reject captures, progress slots and every unfamiliar opcode.
const readOnlyOps = [
  ReOp.CHAR,
  ReOp.CHARI,
  ReOp.ANY,
  ReOp.CLASS,
  ReOp.CPCLASS,
  ReOp.BOL,
  ReOp.EOL,
  ReOp.WBOUND,
  ReOp.LOOKAROUND,
  ReOp.SPLIT,
  ReOp.JMP,
  ReOp.MATCH,
].reduce((mask, op) => mask | (1 << op), 0);

function markReadOnly(E: RxEnv, owner: X, end: X, L: Locals): X {
  const pc = L.add("pc"),
    op = L.add("opcode"),
    mask = L.add("starts");
  const flags = progGet(E, owner, 2);
  const start = progGet(E, owner, 1);
  // All classes have been emitted. Reuse an uncommitted tail after a
  // failed proof, clearing its partial bits before the next traversal.
  const table = L.add("table", arrRef(E));
  const offset = sg(E, F_CLEN);
  const limit = add(offset, c(ASCII_WORDS));
  const begin: X = [
    ...brIf("unknown", geU(offset, c(-1 >>> LOOKAROUND_INDEX_SHIFT))),
    ...set(table, call(E.fn.grow, sg(E, F_CTAB), limit)),
    ...ss(E, F_CTAB, get(table)),
    ...get(table),
    ...offset,
    ...c(0),
    ...c(ASCII_WORDS),
    { op: "sequence.fill", type: E.arr },
    ...set(mask, shl(add(offset, c(1)), c(LOOKAROUND_INDEX_SHIFT))),
  ];
  const scan = alternativeStarts(
    E.arr,
    sg(E, F_PROG),
    sg(E, F_CTAB),
    mul(start, c(INSTR_WIDTH)),
    { cursor: pc, resume: L.add("resume"), budget: L.add("budget"), mask, ranges: op },
    { outer: L.add("outer"), begin, include: asciiRange(E, L, table, offset) },
  );
  return block("unproven", [
    ...set(pc, start),
    ...whileLoop("proof", lt(get(pc), end), [
      ...set(op, progGet(E, get(pc), 0)),
      ...brIf("unproven", or(geU(get(op), c(32)), eqz(and(c(readOnlyOps), shl(c(1), get(op)))))),
      ...if_(eq(get(op), c(ReOp.LOOKAROUND)), [
        ...brIf("unproven", eqz(and(progGet(E, get(pc), 2), c(LOOKAROUND_READ_ONLY)))),
      ]),
      ...inc(pc),
    ]),
    ...set(mask, c(0)),
    ...if_(eqz(and(flags, c(2))), scan),
    ...if_(get(mask), ss(E, F_CLEN, limit)),
    ...patch(E, owner, 2, or(or(flags, c(LOOKAROUND_READ_ONLY)), get(mask))),
  ]);
}

/** Bound a depth-first traversal of the non-consuming prefix. A bit in
 * SAVE(0).b rejects a whole group of four ASCII units. The first unproved
 * arm, nullable prefix, or excess work leaves that field zero. Only follow
 * SPLIT and trivial assertions before the first unit. The proof visits at
 * most 64 instructions in all, so failing on that unit cannot exhaust the
 * VM step budget. A path reaching SAVE or MATCH without a unit cancels it. */
function markExcludedStarts(E: RxEnv, L: Locals): X {
  const pc = L.add("prefixPc"),
    steps = L.add("prefixSteps"),
    top = L.add("prefixTop");
  const op = L.add("prefixOp"),
    a = L.add("prefixA"),
    b = L.add("prefixB"),
    mask = L.add("excluded");
  const count = L.add("ranges"),
    prev = L.add("firstGap"),
    lo = L.add("lo"),
    hi = L.add("hi");
  const stack = sg(E, F_NODES); // the parse tree is dead once all the assertions have been emitted
  const cls = (offset: number) => ag(E, sg(E, F_CTAB), add(get(a), c(offset)));
  const reject = (condition: X) => brIf("noFilter", condition);
  // A range that touches even one unit in a group admits the whole group.
  const allow = (low: X, high: X) => {
    const last = sel(I32, lt(high, c(128)), high, c(127));
    const bits = and(shl(c(-1), shrU(low, c(2))), shrU(c(-1), sub(c(31), shrU(last, c(2)))));
    return if_(and(lt(low, c(128)), ge(high, low)), set(mask, and(get(mask), xor(bits, c(-1)))));
  };
  const maxSteps = 64;
  return block("noFilter", [
    ...reject(lt([...stack, { op: "sequence.length" }], c(maxSteps))),
    // The ordinary leading-literal scan already knows an exact CHAR.
    ...reject(eq(progGet(E, c(1), 0), c(ReOp.CHAR))),
    ...set(pc, c(1)),
    ...set(mask, c(-1)),
    ...loop("prefix", [
      ...inc(steps),
      ...reject(gt(get(steps), c(maxSteps))),
      ...set(op, progGet(E, get(pc), 0)),
      ...set(a, progGet(E, get(pc), 1)),
      ...set(b, progGet(E, get(pc), 2)),
      ...if_(eq(get(op), c(ReOp.SPLIT)), [
        ...as(E, stack, get(top), get(b)),
        ...inc(top),
        ...set(pc, get(a)),
        ...br("prefix"),
      ]),
      // Only a single-unit assertion followed by MATCH is guaranteed
      // not to exhaust its own execution budget. Its result can only narrow the prefix.
      ...if_(eq(get(op), c(ReOp.LOOKAROUND)), [
        ...reject(gt(progGet(E, get(a), 0), c(ReOp.CLASS))),
        ...reject(ne(progGet(E, add(get(a), c(1)), 0), c(ReOp.MATCH))),
        ...inc(pc),
        ...br("prefix"),
      ]),
      ...if_(eq(get(op), c(ReOp.CHAR)), allow(get(a), get(a)), [
        ...reject(ne(get(op), c(ReOp.CLASS))),
        ...set(count, cls(0)),
        // classNode stores sorted, merged ranges. For a negated class,
        // admit the gaps, including the final one after the last interval.
        ...reject(gt(get(count), c(maxSteps))),
        ...set(prev, c(0)),
        ...whileLoop("ranges", get(count), [
          ...set(lo, cls(1)),
          ...set(hi, cls(2)),
          ...if_(get(b), allow(get(prev), sub(get(lo), c(1))), allow(get(lo), get(hi))),
          ...set(prev, add(get(hi), c(1))),
          ...inc(a, 2),
          ...inc(count, -1),
        ]),
        ...if_(get(b), allow(get(prev), c(127))),
      ]),
      ...reject(eqz(get(mask))),
      ...if_(get(top), [...inc(top, -1), ...set(pc, ag(E, stack, get(top))), ...br("prefix")]),
    ]),
    ...patch(E, c(0), 2, get(mask)),
  ]);
}

/** drain(st): emit queued lookaround bodies (each + MATCH), FIFO; bodies may
 *  queue further lookarounds. */
function defineDrain(E: RxEnv, prepared: boolean): void {
  const { fn } = E;
  defineRxFn(E, "drain", [], [], (L) => {
    const I = L.add("i");
    const SAVED = L.add("saved");
    const pend = (k: number): X => ag(E, sg(E, F_PEND), add(get(I), c(k)));
    // Each child was queued after its parent. In reverse order its flags are
    // final, and the next body's start is the exclusive end of this one.
    const proof = prepared
      ? [
          ...set(SAVED, sg(E, F_PC)),
          ...whileLoop("proofs", get(I), [
            ...inc(I, -3),
            ...markReadOnly(E, pend(1), get(SAVED), L),
            ...set(SAVED, progGet(E, pend(1), 1)),
          ]),
          ...markExcludedStarts(E, L),
        ]
      : [];
    return [
      ...whileLoop("queue", lt(get(I), sg(E, F_PENDLEN)), [
        ...patch(E, pend(1), 1, sg(E, F_PC)),
        ...set(SAVED, snapshot(E)),
        ...restore(E, pend(2)),
        ...call(fn.emitNode, ST, pend(0)),
        ...emitV(E, ReOp.MATCH),
        ...restore(E, get(SAVED)),
        ...inc(I, 3),
      ]),
      ...proof,
    ];
  });
}
