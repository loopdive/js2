// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7699 — the run-time checks of a constructed RegExp (`new RegExp(p, f)`) that precede the pattern compiler, each a
 * body over one flat native string `{ len, off, data }` (param 0) answering an i32:
 *
 * - {@link buildRegExpFlagParseBody}: RegExpInitialize's flag parse (§22.2.3.1 step 5), the `RE_FLAG_*` bits, or -1
 *   for an unknown or repeated flag (the caller's SyntaxError).
 * - {@link buildRegExpMayNameGroupBody}: whether the pattern may declare a named group, by the test a literal's
 *   pattern takes (`(?<` not followed by `=` or `!`): a realm whose `exec` builds no `groups` refuses such a RegExp.
 */
import {
  RE_FLAG_D,
  RE_FLAG_G,
  RE_FLAG_I,
  RE_FLAG_M,
  RE_FLAG_S,
  RE_FLAG_U,
  RE_FLAG_V,
  RE_FLAG_Y,
} from "../../../contracts/regexp-bytecode.js";
import type { TypeHandle } from "../../../../wasm/model/instructions.js";
import type { RegExpVmBody } from "../regexp-vm-bodies.js";
import {
  I32,
  Locals,
  add,
  allOf,
  and,
  c,
  eq,
  eqz,
  get,
  if_,
  inc,
  lt,
  ne,
  or,
  resolveLabels,
  ret,
  sel,
  set,
  whileLoop,
  type X,
} from "./dsl.js";

/** The flat native string's type and its code-unit array's. */
export interface RegExpFlatStringTypes {
  readonly flatStringTypeIdx: TypeHandle;
  readonly stringDataTypeIdx: TypeHandle;
}

const FLAG_BITS: readonly (readonly [string, number])[] = [
  ["d", RE_FLAG_D],
  ["g", RE_FLAG_G],
  ["i", RE_FLAG_I],
  ["m", RE_FLAG_M],
  ["s", RE_FLAG_S],
  ["u", RE_FLAG_U],
  ["v", RE_FLAG_V],
  ["y", RE_FLAG_Y],
];

/** A walk over the string's code units at least `lookahead` before its end; `step` reads one at an offset. */
function scanUnits(
  types: RegExpFlatStringTypes,
  L: Locals,
  step: (unitAt: (offset: number) => X) => X,
  lookahead = 0,
): X {
  const INDEX = L.add("index");
  const flat = (field: number): X => [
    ...get(0),
    { op: "struct.get", typeIdx: types.flatStringTypeIdx, fieldIdx: field },
  ];
  const unitAt = (offset: number): X => [
    ...flat(2),
    ...add(flat(1), add(get(INDEX), c(offset))),
    { op: "array.get_u", typeIdx: types.stringDataTypeIdx },
  ];
  return whileLoop("units", lt(add(get(INDEX), c(lookahead)), flat(0)), [...step(unitAt), ...inc(INDEX)]);
}

/** The flags' `RE_FLAG_*` bits, or -1 for a unit that names no flag or a flag already seen. */
export function buildRegExpFlagParseBody(types: RegExpFlatStringTypes): RegExpVmBody {
  const L = new Locals(1);
  const [BITS, UNIT, BIT] = [L.add("bits"), L.add("unit"), L.add("bit")];
  const bitOf = FLAG_BITS.reduceRight<X>(
    (otherwise, [flag, bit]) => sel(I32, eq(get(UNIT), c(flag.charCodeAt(0))), c(bit), otherwise),
    c(0),
  );
  const body = [
    ...scanUnits(types, L, (unitAt) => [
      ...set(UNIT, unitAt(0)),
      ...set(BIT, bitOf),
      ...if_(or(eqz(get(BIT)), ne(and(get(BITS), get(BIT)), c(0))), ret(c(-1))),
      ...set(BITS, or(get(BITS), get(BIT))),
    ]),
    ...get(BITS),
  ];
  return { locals: L.defs, body: resolveLabels(body) };
}

/** 1 where the pattern holds `(?<` followed by a unit other than `=` and `!`, else 0. */
export function buildRegExpMayNameGroupBody(types: RegExpFlatStringTypes): RegExpVmBody {
  const L = new Locals(1);
  const namesGroup = (unitAt: (offset: number) => X): X =>
    allOf(
      eq(unitAt(0), c(0x28)),
      eq(unitAt(1), c(0x3f)),
      eq(unitAt(2), c(0x3c)),
      ne(unitAt(3), c(0x3d)),
      ne(unitAt(3), c(0x21)),
    );
  const body = [...scanUnits(types, L, (unitAt) => if_(namesGroup(unitAt), ret(c(1))), 3), ...c(0)];
  return { locals: L.defs, body: resolveLabels(body) };
}
