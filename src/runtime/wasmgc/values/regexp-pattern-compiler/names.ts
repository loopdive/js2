// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8847) Group names of the run-time RegExp compiler. A name's code units, its escapes decoded, lie in a pool
 * (`F_NPOOL`), so `(?<\u{3c0}>…)` and `\k<π>` compare equal. `F_NAMES` holds {@link NAME_WIDTH} words for each capture:
 * where its name lies, what the name reads ({@link NAME_TARGET}) and whether an alternative keeps the group apart from
 * the current position ({@link NAME_SEPARATED}).
 *
 * A name several groups declare gets an alias, as in `regexp-compiler/parse.ts` (`GroupScan`): a capture past the
 * numbered ones, in the first scratch slots, that each of the groups writes beside its own.
 */
import { isAsciiLetter, isDigit, peek, peekAt, syntax } from "./core.js";
import {
  I32,
  type X,
  add,
  allOf,
  and,
  andThen,
  anyOf,
  c,
  call,
  cont,
  eq,
  eqz,
  ge,
  get,
  gt,
  if_,
  inc,
  le,
  lt,
  mul,
  ne,
  or,
  ret,
  sel,
  set,
  shrU,
  sub,
  whileLoop,
} from "./dsl.js";
import {
  F_HASNAMES,
  F_NAMES,
  F_NCAP,
  F_NPLEN,
  F_NPOOL,
  F_NSCR,
  F_POS,
  F_SLEN,
  F_T0,
  F_TCAP,
  F_UMODE,
  NAME_LENGTH,
  NAME_SEPARATED,
  NAME_START,
  NAME_TARGET,
  NAME_WIDTH,
  type RxEnv,
  ST,
  advance,
  ag,
  as,
  defineRxFn,
  sg,
  ss,
} from "./env.js";

const wordAt = (group: X, word: number): X => add(mul(group, c(NAME_WIDTH)), c(word));
/** One word of capture `group`'s row. */
export const nameWord = (E: RxEnv, group: X, word: number): X => ag(E, sg(E, F_NAMES), wordAt(group, word));
const setNameWord = (E: RxEnv, group: X, word: number, value: X): X =>
  as(E, sg(E, F_NAMES), wordAt(group, word), value);
const growNames = (E: RxEnv, count: X): X =>
  ss(E, F_NAMES, call(E.fn.grow, sg(E, F_NAMES), mul(add(count, c(1)), c(NAME_WIDTH))));

/** For every capture past `first` up to `last`, add `by` to the alternatives that keep it apart from what follows. */
export const separate = (E: RxEnv, group: number, first: X, last: X, by: number): X =>
  if_(sg(E, F_HASNAMES), [
    ...set(group, first),
    ...whileLoop(`separate${by}`, lt(get(group), last), [
      ...inc(group),
      ...setNameWord(E, get(group), NAME_SEPARATED, add(nameWord(E, get(group), NAME_SEPARATED), c(by))),
    ]),
  ]);

export function defineNames(E: RxEnv): void {
  const { fn } = E;
  // parseName(st) -> start of the name in the pool; consumes `name>`; T0 = its length in code units.
  defineRxFn(E, "parseName", [], [I32], (L) => {
    const START = L.add("start");
    const CP = L.add("cp");
    const UMODE = L.add("umode");
    const ID = L.add("id");
    const put = (unit: X): X => [
      ...ss(E, F_NPOOL, call(fn.grow, sg(E, F_NPOOL), add(sg(E, F_NPLEN), c(1)))),
      ...as(E, sg(E, F_NPOOL), sg(E, F_NPLEN), unit),
      ...ss(E, F_NPLEN, add(sg(E, F_NPLEN), c(1))),
    ];
    const first = eq(sg(E, F_NPLEN), get(START));
    return [
      ...set(START, sg(E, F_NPLEN)),
      // A name is read by code points and takes `\u{…}`, whatever the flags (§22.2.1 GroupName).
      ...set(UMODE, sg(E, F_UMODE)),
      ...ss(E, F_UMODE, c(1)),
      ...whileLoop("name", ne(peek(E), c(0x3e)), [
        ...if_(lt(peek(E), c(0)), syntax(E)),
        ...if_(
          eq(peek(E), c(0x5c)),
          [...if_(ne(peekAt(E, 1), c(0x75)), syntax(E)), ...advance(E), ...set(CP, call(fn.escapeUnit, ST, c(0)))],
          set(CP, call(fn.readCp, ST)),
        ),
        ...set(ID, anyOf(isAsciiLetter(get(CP)), eq(get(CP), c(0x24)), eq(get(CP), c(0x5f)))),
        ...if_(isDigit(get(CP)), set(ID, eqz(first))),
        ...if_(ge(get(CP), c(0x80)), set(ID, call(fn.isIdentifier, ST, get(CP), first))),
        ...if_(eqz(get(ID)), syntax(E)),
        ...if_(
          gt(get(CP), c(0xffff)),
          [
            ...put(add(c(0xd800), shrU(sub(get(CP), c(0x10000)), c(10)))),
            ...put(add(c(0xdc00), and(get(CP), c(0x3ff)))),
          ],
          put(get(CP)),
        ),
      ]),
      ...if_(first, syntax(E)),
      ...ss(E, F_UMODE, get(UMODE)),
      ...ss(E, F_T0, sub(sg(E, F_NPLEN), get(START))),
      ...advance(E),
      ...get(START),
    ];
  });

  // nameIndex(st, start, len, limit, near) -> the first capture 1..limit named so, or -1. `near`: only one that might
  // take part in a match together with what stands at the cursor.
  defineRxFn(E, "nameIndex", [I32, I32, I32, I32], [I32], (L) => {
    const [START, LENGTH, LIMIT, NEAR] = [1, 2, 3, 4];
    const K = L.add("k");
    const I = L.add("i");
    const unit = (start: X): X => ag(E, sg(E, F_NPOOL), add(start, get(I)));
    return [
      ...set(K, c(1)),
      ...whileLoop("groups", le(get(K), get(LIMIT)), [
        ...if_(
          allOf(
            eq(nameWord(E, get(K), NAME_LENGTH), get(LENGTH)),
            or(eqz(get(NEAR)), eqz(nameWord(E, get(K), NAME_SEPARATED))),
          ),
          [
            ...set(I, c(0)),
            ...whileLoop(
              "chars",
              andThen(lt(get(I), get(LENGTH)), eq(unit(nameWord(E, get(K), NAME_START)), unit(get(START)))),
              inc(I),
            ),
            ...if_(eq(get(I), get(LENGTH)), ret(get(K))),
          ],
        ),
        ...inc(K),
      ]),
      ...c(-1),
    ];
  });

  // scanGroups(st): total capture count and every capture's name, before parsing (a decimal escape is a backreference
  // only up to the TOTAL count, and `\k<name>` may reference a later group).
  defineRxFn(E, "scanGroups", [], [], (L) => {
    const COUNT = L.add("count");
    const IN_CLASS = L.add("inClass");
    const CH = L.add("ch");
    const START = L.add("start");
    const K = L.add("k");
    const FIRST = L.add("first");
    const name = (word: number): X => nameWord(E, get(K), word);
    const setTarget = (group: number, target: X): X => setNameWord(E, get(group), NAME_TARGET, target);
    return [
      ...whileLoop("scan", lt(sg(E, F_POS), sg(E, F_SLEN)), [
        ...set(CH, peek(E)),
        ...if_(eq(get(CH), c(0x5c)), [...advance(E, 2), ...cont("scan")]),
        ...if_(get(IN_CLASS), [...if_(eq(get(CH), c(0x5d)), set(IN_CLASS, c(0))), ...advance(E), ...cont("scan")]),
        ...if_(eq(get(CH), c(0x5b)), set(IN_CLASS, c(1))),
        ...if_(eq(get(CH), c(0x28)), [
          ...if_(
            eq(peekAt(E, 1), c(0x3f)),
            if_(allOf(eq(peekAt(E, 2), c(0x3c)), ne(peekAt(E, 3), c(0x3d)), ne(peekAt(E, 3), c(0x21))), [
              ...inc(COUNT),
              ...advance(E, 3),
              ...set(START, call(fn.parseName, ST)),
              ...growNames(E, get(COUNT)),
              ...setNameWord(E, get(COUNT), NAME_START, get(START)),
              ...setNameWord(E, get(COUNT), NAME_LENGTH, sg(E, F_T0)),
              ...ss(E, F_HASNAMES, c(1)),
              ...cont("scan"),
            ]),
            inc(COUNT),
          ),
        ]),
        ...advance(E),
      ]),
      ...ss(E, F_POS, c(0)),
      ...ss(E, F_TCAP, get(COUNT)),
      ...if_(eqz(sg(E, F_HASNAMES)), ret()),
      ...growNames(E, get(COUNT)),
      ...whileLoop("targets", lt(get(K), get(COUNT)), [
        ...inc(K),
        ...if_(eqz(name(NAME_LENGTH)), cont("targets")),
        ...set(FIRST, call(fn.nameIndex, ST, name(NAME_START), name(NAME_LENGTH), get(K), c(0))),
        ...if_(eq(get(FIRST), get(K)), [...setTarget(K, get(K)), ...cont("targets")]),
        // The name repeats: its alias is the next capture past the numbered ones, whose two slots lead the scratch slots.
        ...if_(eq(nameWord(E, get(FIRST), NAME_TARGET), get(FIRST)), [
          ...ss(E, F_NSCR, add(sg(E, F_NSCR), c(2))),
          ...setTarget(FIRST, add(get(COUNT), shrU(sg(E, F_NSCR), c(1)))),
        ]),
      ]),
    ];
  });

  // groupAlias(st) -> consumes `name>` of the group F_NCAP and answers the alias it writes, 0 where its name is unique.
  // A group that might take part in a match with an earlier one of its name is an early error (§22.2.1.1).
  defineRxFn(E, "groupAlias", [], [I32], (L) => {
    const START = L.add("start");
    const LENGTH = L.add("length");
    const TARGET = L.add("target");
    const find = (limit: X, near: number): X => call(fn.nameIndex, ST, get(START), get(LENGTH), limit, c(near));
    return [
      ...set(START, call(fn.parseName, ST)),
      ...set(LENGTH, sg(E, F_T0)),
      ...if_(gt(find(sub(sg(E, F_NCAP), c(1)), 1), c(0)), syntax(E)),
      ...set(TARGET, nameWord(E, find(sg(E, F_NCAP), 0), NAME_TARGET)),
      ...sel(I32, eq(get(TARGET), sg(E, F_NCAP)), c(0), get(TARGET)),
    ];
  });

  // namedCapture(st) -> consumes `<name>` of a `\k` and answers the capture the name reads.
  defineRxFn(E, "namedCapture", [], [I32], (L) => {
    const START = L.add("start");
    const GROUP = L.add("group");
    return [
      ...if_(ne(peek(E), c(0x3c)), syntax(E)),
      ...advance(E),
      ...set(START, call(fn.parseName, ST)),
      ...set(GROUP, call(fn.nameIndex, ST, get(START), sg(E, F_T0), sg(E, F_TCAP), c(0))),
      ...if_(lt(get(GROUP), c(0)), syntax(E)),
      ...nameWord(E, get(GROUP), NAME_TARGET),
    ];
  });
}
