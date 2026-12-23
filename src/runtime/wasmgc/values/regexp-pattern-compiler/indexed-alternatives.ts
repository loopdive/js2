// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { writeIndexedLiteralAlternatives } from "../regexp-indexed-alternatives.js";
import type { RxEnv } from "./env.js";
import {
  type Locals,
  type X,
  add,
  allOf,
  anyOf,
  between,
  block,
  brIf,
  c,
  eq,
  eqz,
  get,
  gt,
  inc,
  lt,
  set,
  sub,
  whileLoop,
} from "./dsl.js";

/** Replace an already validated program for an exact, no-flags ^(?:word|word)$ source. */
export function indexPlainWordAlternatives(
  E: RxEnv,
  locals: Locals,
  program: number,
  flags: number,
  flat: (field: number) => X,
): X {
  const data = locals.add("altData", { kind: "ref", typeIdx: E.sdata });
  const offset = locals.add("altOffset");
  const start = locals.add("altBodyStart");
  const end = locals.add("altBodyEnd");
  const cursor = locals.add("altCursor");
  const unit = locals.add("altUnit");
  const separators = locals.add("altSeparators");
  const read = (index: X): X => [
    ...get(data),
    ...add(get(offset), index),
    { op: "sequence.get_unsigned", type: E.sdata },
  ];
  const characterIs = (index: X, ch: string): X => eq(read(index), c(ch.charCodeAt(0)));
  const reject = (condition: X) => brIf("notWordAlternatives", condition);
  return block("notWordAlternatives", [
    ...reject(get(flags)),
    ...reject(lt(flat(0), c(7))),
    // Header and three metadata words per alternative must fit a signed Wasm array length.
    ...reject(gt(flat(0), c(0x1fffffff))),
    ...set(data, flat(2)),
    ...set(offset, flat(1)),
    ...set(start, c(4)),
    ...set(end, sub(flat(0), c(2))),
    ...reject(
      eqz(
        allOf(
          characterIs(c(0), "^"),
          characterIs(c(1), "("),
          characterIs(c(2), "?"),
          characterIs(c(3), ":"),
          characterIs(get(end), ")"),
          characterIs(add(get(end), c(1)), "$"),
        ),
      ),
    ),
    ...set(cursor, get(start)),
    ...whileLoop("altWords", lt(get(cursor), get(end)), [
      ...set(unit, read(get(cursor))),
      ...reject(
        eqz(
          anyOf(
            between(get(unit), 65, 90),
            between(get(unit), 97, 122),
            between(get(unit), 48, 57),
            eq(get(unit), c(95)),
            eq(get(unit), c(124)),
          ),
        ),
      ),
      ...set(separators, add(get(separators), eq(get(unit), c(124)))),
      ...inc(cursor),
    ]),
    ...reject(eqz(get(separators))),
    ...writeIndexedLiteralAlternatives(
      E.arr,
      E.sdata,
      {
        data,
        offset,
        start,
        end,
        cursor,
        unit,
        separators,
        program,
        length: locals.add("altLength"),
        count: locals.add("altCount"),
        record: locals.add("altRecord"),
        wordStart: locals.add("altWordStart"),
        ordinal: locals.add("altOrdinal"),
        hash: locals.add("altHash"),
      },
      true,
    ),
  ]);
}
