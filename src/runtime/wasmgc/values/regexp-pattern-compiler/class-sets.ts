// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8847) Character classes under the `v` flag (§22.2.1 ClassSetExpression) for the run-time RegExp compiler: nested
 * classes, `&&`, `--` and the reserved double punctuators. A class appends its ranges to the pool, sorted and merged,
 * so an operator works on the two topmost runs of the pool. A string (`\q{…}`, a property of strings) is refused.
 */
import { peek, peekAt, syntax, unsupported } from "./core.js";
import {
  I32,
  type X,
  add,
  allOf,
  andThen,
  anyOf,
  c,
  call,
  eq,
  eqz,
  ge,
  get,
  gt,
  if_,
  inc,
  le,
  lt,
  ne,
  or,
  ret,
  sel,
  set,
  sub,
  whileLoop,
} from "./dsl.js";
import { F_RLEN, F_RP, type RxEnv, ST, advance, ag, as, defineRxFn, sg, ss } from "./env.js";

const isOneOf = (unit: X, chars: string): X => anyOf(...Array.from(chars, (ch) => eq(unit, c(ch.charCodeAt(0)))));
const SYNTAX_CHARACTERS = "()[]{}/-|";
const RESERVED_PUNCTUATORS = "&-!#%,:;<=>@`~";
const RESERVED_DOUBLE = "&!#$%*+,.:;<=>?@^`~";
const [UNION, INTERSECTION, SUBTRACTION] = [0, 1, 2];

export function defineClassSets(E: RxEnv): void {
  const { fn } = E;
  const top = sg(E, F_RLEN);

  // classSet(st): `[…]` at the cursor; appends its ranges.
  defineRxFn(E, "classSet", [], [], (L) => {
    const [NEGATED, START, OPERAND, OPERATOR, COUNT] = ["negated", "start", "operand", "operator", "count"].map(
      (name) => L.add(name),
    );
    const [LOW, HIGH] = [L.add("low"), L.add("high")];
    // `&&` or `--` between two operands: a class has one operator, and no range is an operand of it.
    const operator = (char: string, code: number): X =>
      if_(allOf(isOneOf(peek(E), char), isOneOf(peekAt(E, 1), char)), [
        ...if_(or(eqz(get(COUNT)), allOf(ne(get(COUNT), c(1)), ne(get(OPERATOR), c(code)))), syntax(E)),
        ...set(OPERATOR, c(code)),
        ...advance(E, 2),
        // Neither operator is followed by its own character.
        ...if_(isOneOf(peek(E), char), syntax(E)),
        ...set(HIGH, c(1)),
      ]);
    return [
      ...advance(E),
      ...if_(isOneOf(peek(E), "^"), [...advance(E), ...set(NEGATED, c(1))]),
      ...set(START, top),
      ...whileLoop("operands", ne(peek(E), c(0x5d)), [
        // HIGH: an operator stood here.
        ...set(HIGH, c(0)),
        ...operator("&", INTERSECTION),
        ...if_(eqz(get(HIGH)), operator("-", SUBTRACTION)),
        ...if_(ne(get(HIGH), ne(get(OPERATOR), c(UNION))), syntax(E)),
        ...set(OPERAND, top),
        ...set(LOW, call(fn.setOperand, ST)),
        ...inc(COUNT),
        ...if_(ge(get(LOW), c(0)), [
          ...set(HIGH, get(LOW)),
          ...if_(allOf(isOneOf(peek(E), "-"), ne(peekAt(E, 1), c(0x2d))), [
            ...advance(E),
            ...set(HIGH, call(fn.setOperand, ST)),
            ...if_(or(lt(get(HIGH), get(LOW)), ne(get(OPERATOR), c(UNION))), syntax(E)),
            ...inc(COUNT),
          ]),
          ...call(fn.foldRange, ST, get(LOW), get(HIGH)),
        ]),
        ...if_(eq(get(OPERATOR), c(SUBTRACTION)), call(fn.complementFrom, ST, get(OPERAND))),
        ...if_(get(OPERATOR), call(fn.intersectFrom, ST, get(START), get(OPERAND))),
      ]),
      ...advance(E),
      ...ss(E, F_RLEN, call(fn.sortMerge, ST, get(START), top)),
      ...if_(get(NEGATED), call(fn.complementFrom, ST, get(START))),
    ];
  });

  // setOperand(st) -> the code point of a ClassSetCharacter, or -1 where the operand appended its ranges.
  defineRxFn(E, "setOperand", [], [I32], (L) => {
    const UNIT = L.add("unit");
    const NEXT = L.add("next");
    return [
      ...set(UNIT, peek(E)),
      ...set(NEXT, peekAt(E, 1)),
      ...if_(isOneOf(get(UNIT), "["), [...call(fn.classSet, ST), ...ret(c(-1))]),
      ...if_(isOneOf(get(UNIT), "\\"), [
        ...if_(isOneOf(get(NEXT), RESERVED_PUNCTUATORS), [...advance(E, 2), ...ret(get(NEXT))]),
        ...if_(isOneOf(get(NEXT), "q"), unsupported(E)),
        ...ret(call(fn.classAtom, ST)),
      ]),
      ...if_(
        anyOf(
          lt(get(UNIT), c(0)),
          isOneOf(get(UNIT), SYNTAX_CHARACTERS),
          allOf(eq(get(UNIT), get(NEXT)), isOneOf(get(UNIT), RESERVED_DOUBLE)),
        ),
        syntax(E),
      ),
      ...call(fn.readCp, ST),
    ];
  });

  // intersectFrom(st, start, middle): replace the pool's runs [start, middle) and [middle, end) by their intersection.
  defineRxFn(E, "intersectFrom", [I32, I32], [], (L) => {
    const [START, MIDDLE] = [1, 2];
    const [LEFT, RIGHT, END, OUT] = ["left", "right", "end", "out"].map((name) => L.add(name));
    const [LOW, HIGH] = [L.add("low"), L.add("high")];
    const pool = (at: X): X => ag(E, sg(E, F_RP), at);
    const highOf = (run: number): X => pool(add(get(run), c(1)));
    const larger = (left: X, right: X): X => sel(I32, gt(left, right), left, right);
    const smaller = (left: X, right: X): X => sel(I32, lt(left, right), left, right);
    return [
      ...set(END, call(fn.sortMerge, ST, get(MIDDLE), top)),
      ...ss(E, F_RLEN, get(END)),
      ...set(LEFT, get(START)),
      ...set(RIGHT, get(MIDDLE)),
      ...set(MIDDLE, call(fn.sortMerge, ST, get(START), get(RIGHT))),
      // The intersection is built past both runs, then moved down.
      ...whileLoop("walk", andThen(lt(get(LEFT), get(MIDDLE)), lt(get(RIGHT), get(END))), [
        ...set(LOW, larger(pool(get(LEFT)), pool(get(RIGHT)))),
        ...set(HIGH, smaller(highOf(LEFT), highOf(RIGHT))),
        ...if_(le(get(LOW), get(HIGH)), call(fn.range, ST, get(LOW), get(HIGH))),
        ...if_(eq(highOf(LEFT), get(HIGH)), inc(LEFT, 2), inc(RIGHT, 2)),
      ]),
      ...set(OUT, get(START)),
      ...whileLoop("move", lt(get(END), top), [
        ...as(E, sg(E, F_RP), get(OUT), pool(get(END))),
        ...inc(OUT),
        ...inc(END),
      ]),
      ...ss(E, F_RLEN, get(OUT)),
    ];
  });
}
