// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9081) The Unicode properties the General_Category partition cannot answer (`Alphabetic`, `Script=Greek`). Their
 * members are too many to link them all, so a module links those its own texts spell: a pattern put together at run
 * time from such a text compiles, and a module that spells none carries an empty table.
 *
 * (#9587) They are data, a table in a global which the compiler walks. So no body of the compiler depends on the
 * texts of a program, and one compiled library serves every program.
 */
import type { UnicodeProperty } from "../../../../shared/contracts/regexp-unicode-ranges.js";
import type { TypeHandle } from "../../../../wasm/model/instructions.js";
import type { ArrayTypeDef } from "../../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../../wasm/model/neutral-instructions.js";
import { buildConstI32Array } from "../string-case-lookup.js";
import { ST, ag, countSameUnits, type RxEnv } from "./env.js";
import { add, c, call, eq, get, if_, inc, lt, ret, set, whileLoop } from "./dsl.js";
import type { Locals, X } from "./dsl.js";
import { unsupported } from "./core.js";

/** The arrays per property: its names as `[length, ...units]`, then its members as `lo, hi, lo, hi, …`. */
const ROW_LENGTH = 2;

/** The table: arrays of `i32`. */
export const namedPropertyTableType = (words: TypeHandle): ArrayTypeDef => ({
  kind: "array",
  name: "__RxProperties",
  element: { kind: "ref_null", typeIdx: words },
  mutable: false,
});

/** The table of `properties`, a constant expression. */
export const namedPropertyTable = (
  properties: readonly UnicodeProperty[],
  table: TypeHandle,
  words: TypeHandle,
): NeutralInstr[] => [
  ...properties.flatMap(({ names, bounds }) => {
    const spelled = names.flatMap((name) => [name.length, ...Array.from(name, (unit) => unit.charCodeAt(0))]);
    return [spelled, bounds].flatMap((row) => buildConstI32Array(row, words));
  }),
  { op: "sequence.new_fixed", type: table, length: properties.length * ROW_LENGTH },
];

/** Append the members of the property named by the `length` units at `start` to the pool and return, or refuse. */
export function appendNamedProperty(E: RxEnv, L: Locals, start: X, length: X): X {
  if (!E.namedProperties) return unsupported(E);
  const { type, global } = E.namedProperties;
  const WORDS = L.add("words", { kind: "ref_null", typeIdx: E.arr });
  const ROW = L.add("row");
  const I = L.add("i");
  const SAME = L.add("same");
  const table: X = [{ op: "global.get", index: global }];
  const lengthOf = (array: X): X => [...array, { op: "sequence.length" }];
  const word = ag(E, get(WORDS), get(I));
  const row = (at: X): X => [...set(WORDS, [...table, ...at, { op: "sequence.get", type }]), ...set(I, c(0))];
  const append = [
    ...row(add(get(ROW), c(1))),
    ...whileLoop("ranges", lt(get(I), lengthOf(get(WORDS))), [
      ...call(E.fn.range, ST, word, ag(E, get(WORDS), add(get(I), c(1)))),
      ...inc(I, 2),
    ]),
    ...ret(),
  ];
  return [
    ...whileLoop("properties", lt(get(ROW), lengthOf(table)), [
      ...row(get(ROW)),
      ...whileLoop("names", lt(get(I), lengthOf(get(WORDS))), [
        ...if_(eq(word, length), [
          ...countSameUnits(E, get(WORDS), add(get(I), c(1)), start, length, SAME),
          ...if_(eq(get(SAME), length), append),
        ]),
        ...set(I, add(add(get(I), c(1)), word)),
      ]),
      ...inc(ROW, ROW_LENGTH),
    ]),
    ...unsupported(E),
  ];
}
