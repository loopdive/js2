// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6677 — shared plumbing for the runtime (Wasm-native) RegExp compiler.
 *
 * The compiler keeps all of its working state in ONE GC struct (`$__RxState`)
 * that every helper receives as local 0. Its layout, the AST node layout and
 * the helper-function registry live here so the parser and the emitter agree
 * on them by construction.
 *
 * AST nodes are 6-slot records in one growable `i32` array:
 *   [kind, a, b, c, child, next]
 * `child` is the first operand / first list element, `next` the following
 * sibling in the parent's list (CAT parts, ALT options). Character-class
 * ranges live in a separate growable pool of `[lo, hi]` pairs.
 *
 * Nothing here reads a compile context: the module that links the compiler
 * supplies the type, tag and function indices and receives each finished
 * helper through {@link RxEnv.define}, so the legacy emitter and a Prepared
 * realm register the same functions.
 */
import type { FuncHandle, LocalDef, TypeHandle, ValType } from "../../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef } from "../../../../wasm/model/module-records.js";
import { buildConstI32Array } from "../string-case-lookup.js";
import {
  Locals,
  add,
  allOf,
  andThen,
  brk,
  c,
  eq,
  get,
  if_,
  inc,
  lt,
  mul,
  ne,
  resolveLabels,
  set,
  whileLoop,
  type X,
} from "./dsl.js";

// ---- state struct fields -------------------------------------------------
export const F_SRC = 0; // (ref $strData) pattern code units
export const F_SOFF = 1; // pattern offset into F_SRC
export const F_SLEN = 2; // pattern length
export const F_POS = 3; // parse cursor
export const F_FLAGS = 4; // RE_FLAG_* bits
export const F_UMODE = 5; // 1 under the `u` or `v` flag
export const F_ERR = 6; // bail reason (ERR_*)
export const F_NODES = 7; // (ref $i32arr) AST node records
export const F_NCOUNT = 8; // number of nodes
export const F_RP = 9; // (ref $i32arr) range pool
export const F_RLEN = 10; // used i32 slots in F_RP
export const F_NCAP = 11; // captures seen so far by the parser
export const F_TCAP = 12; // total captures (pre-scan)
export const F_NAMES = 13; // (ref $i32arr) NAME_WIDTH words of each group name, by capture index
export const F_HASNAMES = 14; // 1 when the pattern declares a named group
export const F_PROG = 15; // (ref $i32arr) bytecode
export const F_PC = 16; // emitted instruction count
export const F_CTAB = 17; // (ref $i32arr) class table
export const F_CLEN = 18; // used slots in F_CTAB
export const F_NSCR = 19; // PROGRESS scratch slots allocated
export const F_SBASE = 20; // first scratch slot (2 * nGroups)
export const F_CI = 21; // emitter: case-insensitive (modifier-scoped)
export const F_DOTALL = 22; // emitter: dotAll
export const F_MULTI = 23; // emitter: multiline
export const F_REV = 24; // emitter: reversed (lookbehind body)
export const F_PEND = 25; // (ref $i32arr) pending lookaround bodies [node, patchPc, state]
export const F_PENDLEN = 26; // used slots in F_PEND
export const F_T0 = 27; // scratch result slot
export const F_T1 = 28; // scratch result slot
export const F_PCI = 29; // parser: case-insensitive (modifier-scoped)
export const F_PDOTALL = 30; // parser: dotAll (modifier-scoped)
export const F_PROPS = 31; // 1 when the General_Category table is linked in
export const F_NPOOL = 32; // (ref $i32arr) code units of the group names
export const F_NPLEN = 33; // used slots in F_NPOOL
export const F_PAIRS = 34; // (ref $i32arr) pairs of characters that `i` makes equal, empty until a pattern needs them
export const F_WIDE = 35; // 1 when `i` applies to a character outside ASCII

const ARR_FIELDS = new Set([F_NODES, F_RP, F_NAMES, F_PROG, F_CTAB, F_PEND, F_NPOOL, F_PAIRS]);
export const STATE_FIELD_COUNT = 36;

// ---- words of a capture's row in F_NAMES (`names.ts`) -----------------------
export const NAME_START = 0; // its first code unit in F_NPOOL
export const NAME_LENGTH = 1; // 0: the capture has no name
export const NAME_TARGET = 2; // the capture the name reads: itself, a repeated name's alias, 0 in the name's later rows
export const NAME_SEPARATED = 3; // alternatives that keep it apart from the parser's position
export const NAME_PLACE = 4; // where the name stands in the finished program's name table
export const NAME_WIDTH = 5;

// ---- AST node kinds (mirror regexp-compiler/parse.ts ReNode) ---------------
export const K_CHAR = 0; // a = code point
export const K_ANY = 1; // non-u `.`
export const K_CLASS = 2; // a = pool start, b = pair count, c = negated, child = cached ctab offset
export const K_CPCLASS = 3; // same layout; code-point class (u mode)
export const K_BOL = 4; // a = the start of the whole input, also under the m flag
export const K_EOL = 5; // a = the end of the whole input, also under the m flag
export const K_WB = 6; // a = negated, child = the assertion under u and i (else -1)
export const K_BACKREF = 7; // a = group index
export const K_LOOK = 8; // child = body, a = negated, b = behind
export const K_MOD = 9; // child = body, a = add flags, b = remove flags
export const K_CAT = 11; // child = first part
export const K_ALT = 12; // child = first option
export const K_STAR = 13; // child, a = greedy
export const K_PLUS = 14; // child, a = greedy
export const K_OPT = 15; // child, a = greedy
export const K_REP = 16; // child, a = min, b = max (-1 unbounded), c = greedy
export const K_GROUP = 17; // child, a = capture index, b = the alias of its repeated name (0: none)

export const NODE_W = 6;
export const N_KIND = 0;
export const N_A = 1;
export const N_B = 2;
export const N_C = 3;
export const N_CHILD = 4;
export const N_NEXT = 5;

// ---- bail reasons ---------------------------------------------------------
/** Valid-or-unknown pattern outside the runtime grammar → poisoned value. */
export const ERR_UNSUPPORTED = 1;
/** Definitely invalid pattern → SyntaxError. */
export const ERR_SYNTAX = 2;

/** (#9409) The most instructions of a program, 48 MB: nested repetitions multiply. */
export const MAX_PROGRAM_LENGTH = 1 << 22;

/**
 * Every helper function, in the order the linking module reserves their
 * indices: the order is part of the emitted module, so it does not change.
 */
export const RX_FN_NAMES = [
  "grow",
  "node",
  "emit",
  "range",
  "peek",
  "peekAt",
  "scanGroups",
  "parseName",
  "nameIndex",
  "parseAlt",
  "parseTerm",
  "parseAtom",
  "parseGroup",
  "parseEscape",
  "escapeUnit",
  "legacyOctal",
  "hex",
  "readCp",
  "braceQuant",
  "parseClass",
  "classAtom",
  "foldRange",
  "shorthand",
  "property",
  "propMask",
  "gcRanges",
  "gcSpans",
  "sortMerge",
  "complementFrom",
  "classNode",
  "literal",
  "emitNode",
  "emitList",
  "emitAlt",
  "emitStar",
  "emitOpt",
  "emitPlus",
  "emitRep",
  "emitChar",
  "emitClear",
  "canEmpty",
  "capVisit",
  "classOffset",
  "drain",
  "groupAlias",
  "namedCapture",
  "isIdentifier",
  "foldedBoundary",
  "finalTerminator",
  "classSet",
  "setOperand",
  "intersectFrom",
  "imagesOf",
  "caseImages",
] as const;

export type RxFnName = (typeof RX_FN_NAMES)[number];

/** A helper's symbol and signature, known before its body is built. */
export interface RxFnSignature {
  readonly name: string;
  readonly params: ValType[];
  readonly results: ValType[];
}
/** A helper's built body. */
export interface RxFnBody {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

export interface RxEnv {
  /** `$__RxState` struct type. */
  readonly st: TypeHandle;
  /** Growable `i32` array type (shared with the VM's program arrays). */
  readonly arr: TypeHandle;
  /** Native string code-unit array type. */
  readonly sdata: TypeHandle;
  readonly tag: number;
  readonly fn: Record<RxFnName, FuncHandle>;
  /**
   * The General_Category span table (`start << 5 | category`, sorted), or
   * `null` when the module does not link it and `\p{…}` refuses.
   */
  readonly propertySpans: readonly number[] | null;
  /** The global with the other properties the module links, and its type (`named-properties.ts`). Without it they refuse. */
  readonly namedProperties?: { readonly type: TypeHandle; readonly global: number };
  /**
   * Registers helper `fn` at `this.fn[fn]`: its signature now, its body when `body` is called, which reads `fn` and
   * `tag` then. A linker that reserves from signatures builds each body once its handles exist.
   */
  readonly define: (fn: RxFnName, signature: RxFnSignature, body: () => RxFnBody) => void;
}

const stRef = (E: RxEnv): ValType => ({ kind: "ref", typeIdx: E.st });
export const arrRef = (E: RxEnv): ValType => ({ kind: "ref", typeIdx: E.arr });

export const RX_STATE_STRUCT_NAME = "__RxState";

/** The `$__RxState` struct: every field mutable, refs per {@link ARR_FIELDS}. */
export function buildRxStateType(i32ArrayTypeIdx: TypeHandle, stringDataTypeIdx: TypeHandle): StructTypeDef {
  return {
    kind: "struct",
    name: RX_STATE_STRUCT_NAME,
    fields: Array.from({ length: STATE_FIELD_COUNT }, (_, i) => ({
      name: `f${i}`,
      type: (i === F_SRC
        ? { kind: "ref", typeIdx: stringDataTypeIdx }
        : ARR_FIELDS.has(i)
          ? { kind: "ref", typeIdx: i32ArrayTypeIdx }
          : { kind: "i32" }) as ValType,
      mutable: true,
    })),
  };
}

/**
 * Define helper `name`: params are `[state, ...extra]`, the body is built
 * against a {@link Locals} allocator and label-resolved here.
 */
export function defineRxFn(
  E: RxEnv,
  name: RxFnName,
  extraParams: ValType[],
  results: ValType[],
  build: (L: Locals) => X,
  withoutState = false,
): void {
  const params = withoutState ? extraParams : [stRef(E), ...extraParams];
  E.define(name, { name: `__rx_${name}`, params, results }, () => {
    const L = new Locals(params.length);
    const built = build(L);
    // Helper bodies rely on zero-initialised i32 locals (counters, flags, the
    // quantifier kind). Make that explicit: the IR inliner (ir-inline.ts)
    // relocates a callee's locals into its caller WITHOUT re-zeroing them, so an
    // inlined copy inside a caller's loop would otherwise see the previous
    // iteration's values.
    const zeroInit: X = L.defs.flatMap((def, i) =>
      def.type.kind === "i32" ? [...c(0), { op: "local.set", index: params.length + i } as NeutralInstr] : [],
    );
    return { locals: L.defs, body: resolveLabels([...zeroInit, ...built]) };
  });
}

// ---- accessors -----------------------------------------------------------
/** Read a state field (state is local 0). */
export const sg = (E: RxEnv, field: number): X => [
  { op: "local.get", index: 0 },
  { op: "record.get", type: E.st, field: field },
];
/** Write a state field. */
export const ss = (E: RxEnv, field: number, value: X): X => [
  { op: "local.get", index: 0 },
  ...value,
  { op: "record.set", type: E.st, field: field },
];
export const ag = (E: RxEnv, array: X, index: X): X => [...array, ...index, { op: "sequence.get", type: E.arr }];
export const as = (E: RxEnv, array: X, index: X, value: X): X => [
  ...array,
  ...index,
  ...value,
  { op: "sequence.set", type: E.arr },
];
/** Pattern code unit at absolute index `index`. */
export const src = (E: RxEnv, index: X): X => [
  ...sg(E, F_SRC),
  ...add(sg(E, F_SOFF), index),
  { op: "sequence.get_unsigned", type: E.sdata },
];
/** A new array of `values`. */
export const fixedArray = (E: RxEnv, values: readonly number[]): X => buildConstI32Array(values, E.arr);
/** Whether the `length` pattern units at `at` spell `word`; `checked` reads none of them where the length differs. */
export const spells = (E: RxEnv, at: X, length: X, word: string, checked: boolean): X => {
  const sameLength = eq(length, c(word.length));
  const chars = Array.from(word, (w, k) => eq(src(E, add(at, c(k))), c(w.charCodeAt(0))));
  return checked ? andThen(sameLength, allOf(...chars)) : allOf(sameLength, ...chars);
};
/** Count in local `count` how many of the `length` pattern units at `start` equal those of `array` from `at` on. */
export const countSameUnits = (E: RxEnv, array: X, at: X, start: X, length: X, count: number): X => [
  ...set(count, c(0)),
  ...whileLoop("chars", lt(get(count), length), [
    ...if_(ne(ag(E, array, add(at, get(count))), src(E, add(start, get(count)))), brk("chars")),
    ...inc(count),
  ]),
];
/** Node field read. */
export const nf = (E: RxEnv, node: X, field: number): X => ag(E, sg(E, F_NODES), add(mul(node, c(NODE_W)), c(field)));
/** Node field write. */
export const nset = (E: RxEnv, node: X, field: number, value: X): X =>
  as(E, sg(E, F_NODES), add(mul(node, c(NODE_W)), c(field)), value);
/** Record the bail reason and unwind to the driver's catch. */
export const bail = (E: RxEnv, reason: number): X => [
  ...ss(E, F_ERR, c(reason)),
  { op: "value.null" },
  { op: "throw", tagIdx: E.tag },
];
/** `state` local for passing along. */
export const ST: X = get(0);
/** Advance the parse cursor by `n`. */
export const advance = (E: RxEnv, n = 1): X => ss(E, F_POS, add(sg(E, F_POS), c(n)));

export type { NeutralInstr };
