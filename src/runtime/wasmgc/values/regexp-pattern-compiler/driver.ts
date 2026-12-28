// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6677 — body of `__regex_compile_dynamic_full(pattern, flagBits) -> (ref null
 * $NativeRegExp)`, the entry of the run-time RegExp pattern compiler: it builds
 * the `$__RxState`, runs the parser and emitter helpers under one catch, and
 * wraps the bytecode in an ordinary `$NativeRegExp`.
 *
 * Outcomes: a runnable regexp; `throwSyntax` for a definitely invalid pattern;
 * `null` for a pattern outside what the run-time compiler models (every
 * `ERR_UNSUPPORTED` bail), which the caller turns into its own refusal.
 */
import {
  ReOp,
  RE_FLAG_D,
  RE_FLAG_I,
  RE_FLAG_M,
  RE_FLAG_S,
  RE_FLAG_U,
  RE_FLAG_V,
} from "../../../contracts/regexp-bytecode.js";
import { finishRegExpMatcher, RE_FIELD_FLAGS, REGEXP_ORIGINAL_SOURCE_FIELD } from "../regexp-carrier-layouts.js";
import type { FuncHandle, GlobalHandle, TypeHandle, ValType } from "../../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../../wasm/model/neutral-instructions.js";
import type { RegExpVmBody } from "../regexp-vm-bodies.js";
import { CLASS_BUCKETS } from "../regexp-class-table.js";
import { indexPlainWordAlternatives } from "./indexed-alternatives.js";
import { defineCaseImages } from "./case-images.js";
import { defineCoreHelpers } from "./core.js";
import { defineEmitter } from "./emit.js";
import { defineParser } from "./parse.js";
import { defineUnicodeProperties } from "./unicode.js";
import {
  Locals,
  inc,
  whileLoop,
  le,
  add,
  and,
  block,
  br,
  c,
  call,
  drop,
  eq,
  eqz,
  get,
  if_,
  lt,
  mul,
  ne,
  resolveLabels,
  ret,
  set,
  type X,
} from "./dsl.js";
import {
  ERR_SYNTAX,
  F_CI,
  F_CLEN,
  F_CTAB,
  F_DOTALL,
  F_ERR,
  F_FLAGS,
  F_MULTI,
  F_NAMES,
  F_HASNAMES,
  F_TCAP,
  ag,
  as,
  F_NCAP,
  F_NODES,
  F_NSCR,
  F_PC,
  F_PCI,
  F_PDOTALL,
  F_PEND,
  F_POS,
  F_PROG,
  F_PROPS,
  F_RP,
  F_RLEN,
  F_SBASE,
  F_SLEN,
  F_SOFF,
  F_SRC,
  F_UMODE,
  STATE_FIELD_COUNT,
  F_NPOOL,
  F_PAIRS,
  NAME_LENGTH,
  NAME_PLACE,
  NAME_START,
  NAME_TARGET,
  NAME_WIDTH,
  type RxEnv,
  type RxFnName,
} from "./env.js";

export interface RegExpPatternCompilerDriverOperands {
  /** Flat native string struct `{ len, off, data }`, the result of `flattenFuncIdx`. */
  flatStringTypeIdx: TypeHandle;
  /** Most recent successful compilation, initially null in each program. */
  lastMatcher: GlobalHandle;
  indexedWordAlternatives?: boolean;
  /** `$NativeRegExp` carrier struct. */
  regexpTypeIdx: TypeHandle;
  /** Flattens the pattern string (param 0) into `flatStringTypeIdx`. */
  flattenFuncIdx: FuncHandle;
  /** Constructs and throws `SyntaxError("Invalid regular expression")`. */
  throwSyntax: NeutralInstr[];
  /** Escape the public source before publishing the matcher, leaving it on the stack. */
  afterCreate: NeutralInstr[];
}

/** Hand every helper the driver calls to `E.define`, in the order both linking modules register them. */
export function defineRegExpPatternCompilerHelpers(E: RxEnv, prepared = false): void {
  defineCoreHelpers(E);
  defineParser(E);
  defineUnicodeProperties(E, prepared);
  defineEmitter(E, prepared);
  defineCaseImages(E);
}

const THROWN: ValType = { kind: "externref" };

function reuseMatcher(operands: RegExpPatternCompilerDriverOperands, pattern: X, bits: X): X {
  // Only the private matcher is shared. Each construction still validates its flags and
  // allocates a fresh wrapper with its own lastIndex. compile() replaces the wrapper's slot.
  const last = (): X => [{ op: "global.get", index: operands.lastMatcher }];
  const saved = (field: number): X => [...last(), { op: "record.get", type: operands.regexpTypeIdx, field }];
  return [
    ...if_(eqz([...last(), { op: "object.is_null" }]), [
      ...if_(
        and(
          [...saved(REGEXP_ORIGINAL_SOURCE_FIELD), ...pattern, { op: "object.same" }],
          eq(saved(RE_FIELD_FLAGS), bits),
        ),
        ret(last()),
      ),
    ]),
  ];
}

export function buildRegExpPatternCompilerDriverBody(
  E: RxEnv,
  operands: Readonly<RegExpPatternCompilerDriverOperands>,
): RegExpVmBody {
  const PATTERN = 0;
  const FBITS = 1;
  const L = new Locals(2);
  const FLAT = L.add("flat", { kind: "ref", typeIdx: operands.flatStringTypeIdx });
  const STATE = L.add("state", { kind: "ref", typeIdx: E.st });
  const ROOT = L.add("root");
  const PROG = L.add("prog", { kind: "ref", typeIdx: E.arr });
  const EXCEPTION = L.add("exception", THROWN);
  const CTAB = L.add("ctab", { kind: "ref", typeIdx: E.arr });
  const field = (index: number): X => [...get(STATE), { op: "record.get", type: E.st, field: index }];
  const setField = (index: number, value: X): X => [
    ...get(STATE),
    ...value,
    { op: "record.set", type: E.st, field: index },
  ];
  const helper = (name: RxFnName, ...args: X[]): X => call(E.fn[name], get(STATE), ...args);
  const newArr = (len: number): X => [...c(len), { op: "sequence.new_default", type: E.arr }];
  const flag = (bit: number): X => ne(and(get(FBITS), c(bit)), c(0));
  const flat = (index: number): X => [
    ...get(FLAT),
    { op: "record.get", type: operands.flatStringTypeIdx, field: index },
  ];
  const init: X[] = Array.from({ length: STATE_FIELD_COUNT }, () => c(0));
  init[F_SRC] = flat(2);
  init[F_SOFF] = flat(1);
  init[F_SLEN] = flat(0);
  init[F_FLAGS] = get(FBITS);
  init[F_UMODE] = flag(RE_FLAG_U | RE_FLAG_V);
  init[F_NODES] = newArr(96);
  init[F_RP] = newArr(32);
  init[F_RLEN] = c(CLASS_BUCKETS); // Zeroed prefix reserved for sharing class tables at emission.
  init[F_NAMES] = newArr(2);
  init[F_NPOOL] = newArr(2);
  init[F_PAIRS] = newArr(0);
  init[F_PROG] = newArr(96);
  init[F_CTAB] = newArr(16);
  init[F_CI] = flag(RE_FLAG_I);
  init[F_DOTALL] = flag(RE_FLAG_S);
  init[F_MULTI] = flag(RE_FLAG_M);
  init[F_PEND] = newArr(6);
  init[F_PCI] = flag(RE_FLAG_I);
  init[F_PDOTALL] = flag(RE_FLAG_S);
  init[F_PROPS] = c(E.propertySpans !== null ? 1 : 0);
  const trimmed = (target: number, source: number, len: X): X => [
    ...set(target, [...len, { op: "sequence.new_default", type: E.arr }]),
    ...get(target),
    ...c(0),
    ...field(source),
    ...c(0),
    ...len,
    { op: "sequence.copy", to: E.arr, from: E.arr },
  ];
  const nullResult: X = [{ op: "object.null", type: operands.regexpTypeIdx }];
  const compile: X = [
    ...helper("scanGroups"),
    ...set(ROOT, helper("parseAlt")),
    // Input left over after a complete Disjunction can only be a stray `)`.
    ...if_(lt(field(F_POS), field(F_SLEN)), [
      ...setField(F_ERR, c(ERR_SYNTAX)),
      { op: "value.null" },
      { op: "throw", tagIdx: E.tag },
    ]),
    // Scratch (PROGRESS) slots live after the 2 * nGroups capture slots.
    ...setField(F_SBASE, mul(c(2), add(field(F_NCAP), c(1)))),
    ...drop(helper("emit", c(ReOp.SAVE), c(0), c(0))),
    ...helper("emitNode", get(ROOT)),
    ...drop(helper("emit", c(ReOp.SAVE), c(1), c(0))),
    ...drop(helper("emit", c(ReOp.MATCH), c(0), c(0))),
    ...helper("drain"),
  ];
  const body: X = [
    ...reuseMatcher(operands, get(PATTERN), get(FBITS)),
    ...set(FLAT, call(operands.flattenFuncIdx, get(PATTERN))),
    ...init.flat(),
    { op: "record.new", type: E.st },
    { op: "local.set", index: STATE },
    // Every bail throws out of the helper stack and has a reason. Without one, the exception is the program's: the
    // parser calls itself, and that can go too deep (#10080).
    ...block("compiled", [
      ...block(
        "failed",
        [
          // Depth 0 = the enclosing `failed` block.
          {
            op: "try_table",
            blockType: { kind: "empty" },
            body: compile,
            catches: [{ kind: "catch", tagIdx: E.tag, depth: 0 }],
          },
          ...br("compiled"),
        ],
        { kind: "val", type: THROWN },
      ),
      { op: "local.set", index: EXCEPTION },
      ...if_(eqz(field(F_ERR)), [...get(EXCEPTION), { op: "throw", tagIdx: E.tag }]),
      ...if_(eq(field(F_ERR), c(ERR_SYNTAX)), operands.throwSyntax),
      ...ret(nullResult),
    ]),
    ...trimmed(PROG, F_PROG, mul(field(F_PC), c(3))),
    ...trimmed(CTAB, F_CTAB, field(F_CLEN)),
    ...(operands.indexedWordAlternatives ? indexPlainWordAlternatives(E, L, PROG, FBITS, flat) : []),
    ...get(FBITS),
    ...add(field(F_NCAP), c(1)),
    ...get(PROG),
    ...get(CTAB),
    ...get(PATTERN),
    ...field(F_NSCR),
    ...finishRegExpMatcher(operands.regexpTypeIdx, [...replacementNameTable(E, L, field, get(STATE)), ...get(PATTERN)]),
    ...operands.afterCreate,
    { op: "global.set", index: operands.lastMatcher },
    { op: "global.get", index: operands.lastMatcher },
  ];
  return { locals: L.defs, body: resolveLabels(body) };
}

/**
 * Encode the parser's names in the layout of `literal-table.ts`: `[count, (group, length, chars…)*]`, and (#8847) under
 * `d` the place of each group's name.
 */
function replacementNameTable(E: RxEnv, locals: Locals, field: (index: number) => X, state: X): X {
  const table = locals.add("replacementNames", { kind: "ref", typeIdx: E.arr });
  const count = locals.add("replacementNameCount");
  const group = locals.add("replacementGroup");
  const pos = locals.add("replacementNameWrite");
  const length = locals.add("replacementNameLength");
  const offset = locals.add("replacementNameOffset");
  const char = locals.add("replacementNameIndex");
  const nameAt = (word: number) => add(mul(get(group), c(NAME_WIDTH)), c(word));
  const nameOf = (word: number) => ag(E, field(F_NAMES), nameAt(word));
  const write = (value: X) => [...as(E, get(table), get(pos), value), ...inc(pos)];
  const capacity: X = [
    ...field(F_HASNAMES),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: add(c(1), add(mul(field(F_TCAP), c(3)), field(F_SLEN))),
      else: c(1),
    },
  ];
  return [
    ...set(table, [...capacity, { op: "sequence.new_default", type: E.arr }]),
    ...if_(field(F_HASNAMES), [
      ...set(pos, c(1)),
      ...set(group, c(1)),
      ...whileLoop("replacementGroups", le(get(group), field(F_TCAP)), [
        ...if_(nameOf(NAME_TARGET), [
          ...inc(count),
          ...as(E, field(F_NAMES), nameAt(NAME_PLACE), get(pos)),
          ...write(nameOf(NAME_TARGET)),
          ...set(length, nameOf(NAME_LENGTH)),
          ...write(get(length)),
          ...set(offset, nameOf(NAME_START)),
          ...set(char, c(0)),
          ...whileLoop("replacementNameChars", lt(get(char), get(length)), [
            ...write(ag(E, field(F_NPOOL), add(get(offset), get(char)))),
            ...inc(char),
          ]),
        ]),
        ...inc(group),
      ]),
      ...as(E, get(table), c(0), get(count)),
      ...if_(and(field(F_FLAGS), c(RE_FLAG_D)), [
        ...set(count, c(1)),
        ...whileLoop("namePlaces", le(get(count), field(F_TCAP)), [
          ...set(group, get(count)),
          ...set(length, nameOf(NAME_LENGTH)),
          // The place stands in the row of the first group of the name.
          ...if_(
            get(length),
            set(group, call(E.fn.nameIndex, state, nameOf(NAME_START), get(length), get(count), c(0))),
          ),
          ...write(nameOf(NAME_PLACE)),
          ...inc(count),
        ]),
      ]),
    ]),
    ...get(table),
  ];
}
