// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9492) What the `i` flag adds to a set of characters (§22.2.2.7.3 Canonicalize): every character that is equal to one
 * of its own. Without `u` and `v` two characters are equal by their uppercase forms, with them by simple case folding.
 * The second takes all pairs of the first and some more, so one table answers both.
 */
import { CASE_PAIR_RUNS, UNICODE_CASE_PAIR_RUNS } from "../../../../shared/contracts/standalone-case-tables.js";
import { F_PAIRS, F_UMODE, ST, ag, defineRxFn, fixedArray, sg, ss, type RxEnv } from "./env.js";
import {
  I32,
  add,
  allOf,
  and,
  c,
  call,
  eq,
  eqz,
  get,
  gt,
  if_,
  inc,
  le,
  lt,
  mul,
  ret,
  sel,
  set,
  sub,
  whileLoop,
  type X,
} from "./dsl.js";

const TABLE = [...CASE_PAIR_RUNS, ...UNICODE_CASE_PAIR_RUNS];
const [UPPER_A, LETTERS, , TO_LOWER] = CASE_PAIR_RUNS;

export function defineCaseImages(E: RxEnv): void {
  const { fn } = E;

  // imagesOf(st, lo, hi, first, count, stride, distance): append what one run of pairs, of `count` characters `stride`
  // apart from `first` on, makes of [lo, hi].
  defineRxFn(E, "imagesOf", [I32, I32, I32, I32, I32, I32], [], (L) => {
    const [LO, HI, FROM, COUNT, STRIDE, DISTANCE] = [1, 2, 3, 4, 5, 6];
    const TO = L.add("to");
    const append = (from: X, to: X): X => call(fn.range, ST, add(from, get(DISTANCE)), add(to, get(DISTANCE)));
    return [
      ...set(TO, add(get(FROM), mul(sub(get(COUNT), c(1)), get(STRIDE)))),
      ...if_(lt(get(HI), get(TO)), set(TO, get(HI))),
      // The first of the run that is not below `lo`.
      ...if_(gt(get(LO), get(FROM)), set(FROM, add(get(LO), and(sub(get(LO), get(FROM)), sub(get(STRIDE), c(1)))))),
      ...if_(
        eq(get(STRIDE), c(1)),
        if_(le(get(FROM), get(TO)), append(get(FROM), get(TO))),
        whileLoop("members", le(get(FROM), get(TO)), [...append(get(FROM), get(FROM)), ...inc(FROM, 2)]),
      ),
    ];
  });

  // caseImages(st, lo, hi): append every character that is equal to one of [lo, hi].
  defineRxFn(E, "caseImages", [I32, I32], [], (L) => {
    const [LO, HI] = [1, 2];
    const [ROW, END, FIRST, DISTANCE] = ["row", "end", "first", "distance"].map((name) => L.add(name));
    const word = (k: number): X => ag(E, sg(E, F_PAIRS), add(get(ROW), c(k)));
    // One run read forth and back.
    const images = (first: X, count: X, stride: X, distance: X): X => [
      ...call(fn.imagesOf, ST, get(LO), get(HI), first, count, stride, distance),
      ...call(fn.imagesOf, ST, get(LO), get(HI), add(first, distance), count, stride, sub(c(0), distance)),
    ];
    return [
      // Without `u` an ASCII character is equal to ASCII characters only.
      ...if_(allOf(lt(get(HI), c(0x80)), eqz(sg(E, F_UMODE))), [
        ...images(c(UPPER_A!), c(LETTERS!), c(1), c(TO_LOWER!)),
        ...ret(),
      ]),
      ...if_(eqz([...sg(E, F_PAIRS), { op: "sequence.length" }]), ss(E, F_PAIRS, fixedArray(E, TABLE))),
      ...set(END, sel(I32, sg(E, F_UMODE), c(TABLE.length), c(CASE_PAIR_RUNS.length))),
      ...whileLoop("rows", lt(get(ROW), get(END)), [
        ...set(FIRST, word(0)),
        ...set(DISTANCE, word(3)),
        ...images(get(FIRST), word(1), word(2), get(DISTANCE)),
        ...inc(ROW, 4),
      ]),
    ];
  });
}
