// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7739 — EscapeRegExpPattern (§22.2.6.13.1) at run time: the body of `(regexp) -> regexp`, which replaces a new
 * `$NativeRegExp`'s source (the pattern P it was compiled from) by the text `source` answers, so that
 * `"/" + source + "/" + flags` reparses as an equivalent literal. The run-time twin of
 * `src/regexp-compiler/source.ts`, which a literal's source takes at compile time, with the same output:
 *
 * - the empty pattern is `(?:)`;
 * - `/` outside a class is `\/`;
 * - a LineTerminator, alone or escaped, is its escape sequence (`RE_LINE_TERMINATOR_ESCAPES`: `\n`, `\r`,
 *   `\u2028`, `\u2029`).
 *
 * Idempotent: a pattern that is already its own escape keeps its string. Otherwise two walks over the pattern: the
 * first counts the output's code units (and whether any differs), the second writes them.
 */
import type { FuncHandle, TypeHandle } from "../../../../wasm/model/instructions.js";
import { RE_LINE_TERMINATOR_ESCAPES } from "../../../contracts/regexp-bytecode.js";
import { RE_FIELD_SOURCE } from "../regexp-carrier-layouts.js";
import type { RegExpVmBody } from "../regexp-vm-bodies.js";
import type { RegExpFlatStringTypes } from "./construction.js";
import {
  Locals,
  add,
  andThen,
  c,
  call,
  eq,
  eqz,
  get,
  if_,
  inc,
  lt,
  resolveLabels,
  ret,
  set,
  whileLoop,
  type X,
} from "./dsl.js";

export interface RegExpEscapeSourceOperands extends RegExpFlatStringTypes {
  /** `$NativeRegExp`, whose source field is mutable. */
  readonly regexpTypeIdx: TypeHandle;
  /** Flattens an AnyString into `flatStringTypeIdx`. */
  readonly flattenFuncIdx: FuncHandle;
}

const BACKSLASH = 0x5c;
const SLASH = 0x2f;
const units = (text: string): X[] => Array.from(text, (ch) => c(ch.charCodeAt(0)));

/** The pattern a walk reads: its length, and its code unit at an index. */
interface Pattern {
  readonly length: () => X;
  readonly unitAt: (index: X) => X;
}
/** The i32 locals of a walk. */
interface WalkLocals {
  readonly index: number;
  readonly unit: number;
  readonly inClass: number;
}

/**
 * One walk over the pattern, handing the code units each step outputs to `put`, and whether they differ from the
 * units the step read (`changed`).
 */
function escapeWalk(pattern: Pattern, l: WalkLocals, put: (out: X[], changed: boolean) => X): X {
  const lineTerminatorOr = (otherwise: X): X =>
    RE_LINE_TERMINATOR_ESCAPES.reduceRight<X>(
      (rest, [unit, sequence]) => if_(eq(get(l.unit), c(unit)), put(units(sequence), true), rest),
      otherwise,
    );
  const escapedPair: X = [
    ...inc(l.index),
    ...set(l.unit, pattern.unitAt(get(l.index))),
    ...lineTerminatorOr(put([c(BACKSLASH), get(l.unit)], false)),
  ];
  const single: X = [
    ...if_(eq(get(l.unit), c(0x5b)), set(l.inClass, c(1))),
    ...if_(eq(get(l.unit), c(0x5d)), set(l.inClass, c(0))),
    ...if_(
      andThen(eq(get(l.unit), c(SLASH)), eqz(get(l.inClass))),
      put([c(BACKSLASH), c(SLASH)], true),
      lineTerminatorOr(put([get(l.unit)], false)),
    ),
  ];
  return [
    ...set(l.index, c(0)),
    ...set(l.inClass, c(0)),
    ...if_(eqz(pattern.length()), put(units("(?:)"), true)),
    ...whileLoop("units", lt(get(l.index), pattern.length()), [
      ...set(l.unit, pattern.unitAt(get(l.index))),
      ...if_(
        andThen(eq(get(l.unit), c(BACKSLASH)), lt(add(get(l.index), c(1)), pattern.length())),
        escapedPair,
        single,
      ),
      ...inc(l.index),
    ]),
  ];
}

export function buildRegExpEscapeSourceBody(d: RegExpEscapeSourceOperands): RegExpVmBody {
  const REGEXP = 0;
  const L = new Locals(1);
  const FLAT = L.add("flat", { kind: "ref", typeIdx: d.flatStringTypeIdx });
  const walkLocals = { index: L.add("index"), unit: L.add("unit"), inClass: L.add("inClass") };
  const [LENGTH, CHANGED] = [L.add("length"), L.add("changed")];
  const OUT = L.add("out", { kind: "ref_null", typeIdx: d.stringDataTypeIdx });
  const flat = (field: number): X => [
    ...get(FLAT),
    { op: "struct.get", typeIdx: d.flatStringTypeIdx, fieldIdx: field },
  ];
  const pattern: Pattern = {
    length: () => flat(0),
    unitAt: (index) => [...flat(2), ...add(flat(1), index), { op: "array.get_u", typeIdx: d.stringDataTypeIdx }],
  };
  const count = (out: X[], changed: boolean): X => [...inc(LENGTH, out.length), ...(changed ? set(CHANGED, c(1)) : [])];
  const write = (out: X[]): X =>
    out.flatMap((unit) => [
      ...get(OUT),
      ...get(LENGTH),
      ...unit,
      { op: "array.set", typeIdx: d.stringDataTypeIdx },
      ...inc(LENGTH),
    ]);
  const body: X = [
    ...set(
      FLAT,
      call(d.flattenFuncIdx, [
        ...get(REGEXP),
        { op: "struct.get", typeIdx: d.regexpTypeIdx, fieldIdx: RE_FIELD_SOURCE },
      ]),
    ),
    ...escapeWalk(pattern, walkLocals, count),
    // A pattern that is already its own escape keeps its string.
    ...if_(eqz(get(CHANGED)), ret(get(REGEXP))),
    ...set(OUT, [...get(LENGTH), { op: "array.new_default", typeIdx: d.stringDataTypeIdx }]),
    ...set(LENGTH, c(0)),
    ...escapeWalk(pattern, walkLocals, write),
    ...get(REGEXP),
    ...get(LENGTH),
    ...c(0),
    ...get(OUT),
    { op: "ref.as_non_null" },
    { op: "struct.new", typeIdx: d.flatStringTypeIdx },
    { op: "struct.set", typeIdx: d.regexpTypeIdx, fieldIdx: RE_FIELD_SOURCE },
    ...get(REGEXP),
  ];
  return { locals: L.defs, body: resolveLabels(body) };
}
