// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6677 — Unicode property escapes (`\p{…}` / `\P{…}`, u mode) for the runtime
 * RegExp compiler.
 *
 * The compile-time path asks the host `RegExp` for a property's members; a
 * pattern built at RUN time has no host to ask. So the General_Category
 * partition of the code space is enumerated ONCE at compile time (same host
 * oracle, same Unicode version as the static path) and linked into the module
 * as a sorted span table: one i32 per span, `start << 5 | category`, where a
 * span runs to the next span's start. Any General_Category value — a leaf
 * (`Lu`, `Po`, …) or a group (`L`, `P`, `S`, …) — is a bit mask over the 30
 * leaf categories, and its ranges fall out of one table walk. The linking
 * module enumerates the table (category ids per
 * {@link GENERAL_CATEGORY_LEAF_NAMES}) and passes it as `RxEnv.propertySpans`;
 * without it `\p` refuses (poisoned value).
 *
 * Scripts, Script_Extensions and the binary properties other than `Any`,
 * `ASCII` and `Assigned` are answered where the module links their members
 * (`named-properties.ts`) and refuse otherwise.
 */
import {
  F_PCI,
  F_POS,
  F_PROPS,
  F_RLEN,
  F_RP,
  ST,
  ag,
  as,
  advance,
  defineRxFn,
  sg,
  src,
  fixedArray,
  spells,
  type RxEnv,
} from "./env.js";
import {
  I32,
  add,
  allOf,
  andThen,
  anyOf,
  and,
  cont,
  brk,
  c,
  call,
  eq,
  eqz,
  ge,
  get,
  gt,
  if_,
  inc,
  lt,
  ne,
  or,
  ret,
  sel,
  set,
  shrU,
  sub,
  whileLoop,
  between,
  type X,
} from "./dsl.js";
import { isAsciiLetter, isDigit, peek, syntax, unsupported } from "./core.js";
import { appendNamedProperty } from "./named-properties.js";

/** Leaf General_Category values; the index is the category id in the table. */
const LEAVES: ReadonlyArray<readonly [string, string, ...string[]]> = [
  ["Lu", "Uppercase_Letter"],
  ["Ll", "Lowercase_Letter"],
  ["Lt", "Titlecase_Letter"],
  ["Lm", "Modifier_Letter"],
  ["Lo", "Other_Letter"],
  ["Mn", "Nonspacing_Mark"],
  ["Mc", "Spacing_Mark"],
  ["Me", "Enclosing_Mark"],
  ["Nd", "Decimal_Number", "digit"],
  ["Nl", "Letter_Number"],
  ["No", "Other_Number"],
  ["Pc", "Connector_Punctuation"],
  ["Pd", "Dash_Punctuation"],
  ["Ps", "Open_Punctuation"],
  ["Pe", "Close_Punctuation"],
  ["Pi", "Initial_Punctuation"],
  ["Pf", "Final_Punctuation"],
  ["Po", "Other_Punctuation"],
  ["Sm", "Math_Symbol"],
  ["Sc", "Currency_Symbol"],
  ["Sk", "Modifier_Symbol"],
  ["So", "Other_Symbol"],
  ["Zs", "Space_Separator"],
  ["Zl", "Line_Separator"],
  ["Zp", "Paragraph_Separator"],
  ["Cc", "Control", "cntrl"],
  ["Cf", "Format"],
  ["Cs", "Surrogate"],
  ["Co", "Private_Use"],
  ["Cn", "Unassigned"],
];
/** Short name of each leaf category; the index is its category id in the span table. */
export const GENERAL_CATEGORY_LEAF_NAMES: readonly string[] = LEAVES.map(([short]) => short);
const leafMask = (...shorts: string[]): number =>
  shorts.reduce((mask, short) => mask | (1 << LEAVES.findIndex((names) => names[0] === short)), 0);
const GROUPS: ReadonlyArray<readonly [number, ...string[]]> = [
  [leafMask("Lu", "Ll", "Lt", "Lm", "Lo"), "L", "Letter"],
  [leafMask("Lu", "Ll", "Lt"), "LC", "Cased_Letter"],
  [leafMask("Mn", "Mc", "Me"), "M", "Mark", "Combining_Mark"],
  [leafMask("Nd", "Nl", "No"), "N", "Number"],
  [leafMask("Pc", "Pd", "Ps", "Pe", "Pi", "Pf", "Po"), "P", "Punctuation", "punct"],
  [leafMask("Sm", "Sc", "Sk", "So"), "S", "Symbol"],
  [leafMask("Zs", "Zl", "Zp"), "Z", "Separator"],
  [leafMask("Cc", "Cf", "Cs", "Co", "Cn"), "C", "Other"],
];
const ALL_LEAVES = (1 << LEAVES.length) - 1;
/** Mask bit 30: the binary property ASCII (not a category union). */
const ASCII_BIT = 1 << 30;

/** Every name the partition answers, with its mask and whether it is a value of General_Category. */
const NAMES: ReadonlyArray<readonly [name: string, mask: number, isValue: boolean]> = [
  ...LEAVES.flatMap((names, index) => names.map((name) => [name, 1 << index, true] as const)),
  ...GROUPS.flatMap(([mask, ...names]) => names.map((name) => [name, mask, true] as const)),
  ["Any", ALL_LEAVES, false],
  ["Assigned", ALL_LEAVES & ~leafMask("Cn"), false],
  ["ASCII", ASCII_BIT, false],
];
/** Whether the partition answers `\p{property}`. */
export const partitionAnswers = (property: string): boolean =>
  /^(gc|General_Category)=/.test(property) || NAMES.some(([name]) => name === property);

/** `[len, mask, isCategoryValue, ...units]` records for every accepted name. */
const propertyNameTable = (): number[] =>
  NAMES.flatMap(([name, mask, isValue]) => [
    name.length,
    mask,
    isValue ? 1 : 0,
    ...Array.from(name, (ch) => ch.charCodeAt(0)),
  ]);

export function defineUnicodeProperties(E: RxEnv, checkedBounds = false): void {
  const { fn } = E;
  // property(st): parse `p{Name}` / `P{Name}` (cursor on the letter) and
  // append the property's ranges to the pool.
  defineRxFn(E, "property", [], [], (L) => {
    const START = L.add("start");
    const CH = L.add("ch");
    const MASK = L.add("mask");
    return [
      ...advance(E),
      ...if_(ne(peek(E), c(0x7b)), syntax(E)),
      ...advance(E),
      ...set(START, sg(E, F_POS)),
      ...whileLoop("name", c(1), [
        ...set(CH, peek(E)),
        ...if_(lt(get(CH), c(0)), syntax(E)),
        ...if_(eq(get(CH), c(0x7d)), brk("name")),
        ...if_(
          eqz(anyOf(isAsciiLetter(get(CH)), isDigit(get(CH)), eq(get(CH), c(0x5f)), eq(get(CH), c(0x3d)))),
          syntax(E),
        ),
        ...advance(E),
      ]),
      ...if_(eq(sg(E, F_POS), get(START)), syntax(E)),
      ...set(CH, sub(sg(E, F_POS), get(START))),
      ...advance(E),
      // Without the linked table, or under `i` (the member set would need
      // case closure), refuse rather than guess.
      ...if_(or(eqz(sg(E, F_PROPS)), sg(E, F_PCI)), unsupported(E)),
      ...set(MASK, call(fn.propMask, ST, get(START), get(CH))),
      ...if_(eqz(get(MASK)), appendNamedProperty(E, L, get(START), get(CH))),
      ...call(fn.gcRanges, ST, get(MASK)),
    ];
  });

  const spans = E.propertySpans;
  if (spans === null) {
    defineRxFn(E, "isIdentifier", [I32, I32], [I32], () => [...unsupported(E), ...c(0)]);
    defineRxFn(E, "propMask", [I32, I32], [I32], () => c(0));
    defineRxFn(E, "gcRanges", [I32], [], () => []);
    defineRxFn(E, "gcSpans", [], [{ kind: "ref", typeIdx: E.arr }], () => fixedArray(E, []));
    return;
  }

  // gcSpans(st) -> the span table, which only this body holds.
  defineRxFn(E, "gcSpans", [], [{ kind: "ref", typeIdx: E.arr }], () => fixedArray(E, spans));
  defineIsIdentifier(E);

  // propMask(st, start, len) -> category mask (bit 30 = ASCII), 0 if unknown.
  defineRxFn(E, "propMask", [I32, I32], [I32], (L) => {
    const START = 1;
    const LEN = 2;
    const TAB = L.add("tab", { kind: "ref", typeIdx: E.arr });
    const N = L.add("n");
    const P = L.add("p");
    const I = L.add("i");
    const EQ_AT = L.add("eqAt");
    const VSTART = L.add("vstart");
    const VLEN = L.add("vlen");
    const VALUE_ONLY = L.add("valueOnly");
    const RLEN_ = L.add("rlen");
    const tab = (index: X): X => ag(E, get(TAB), index);
    const prefixIs = (word: string): X => spells(E, get(START), get(EQ_AT), word, checkedBounds);
    return [
      ...set(TAB, fixedArray(E, propertyNameTable())),
      ...set(N, [...get(TAB), { op: "sequence.length" }]),
      ...set(EQ_AT, c(-1)),
      ...whileLoop("findEq", lt(get(I), get(LEN)), [
        ...if_(eq(src(E, add(get(START), get(I))), c(0x3d)), [...set(EQ_AT, get(I)), ...brk("findEq")]),
        ...inc(I),
      ]),
      ...set(VSTART, get(START)),
      ...set(VLEN, get(LEN)),
      ...if_(ge(get(EQ_AT), c(0)), [
        ...if_(eqz(or(prefixIs("General_Category"), prefixIs("gc"))), ret(c(0))),
        ...set(VSTART, add(add(get(START), get(EQ_AT)), c(1))),
        ...set(VLEN, sub(sub(get(LEN), get(EQ_AT)), c(1))),
        ...set(VALUE_ONLY, c(1)),
      ]),
      ...whileLoop("names", lt(get(P), get(N)), [
        ...set(RLEN_, tab(get(P))),
        ...if_(allOf(eq(get(RLEN_), get(VLEN)), or(tab(add(get(P), c(2))), eqz(get(VALUE_ONLY)))), [
          ...set(I, c(0)),
          ...whileLoop("chars", lt(get(I), get(VLEN)), [
            ...if_(ne(tab(add(add(get(P), c(3)), get(I))), src(E, add(get(VSTART), get(I)))), brk("chars")),
            ...inc(I),
          ]),
          ...if_(eq(get(I), get(VLEN)), ret(tab(add(get(P), c(1))))),
        ]),
        ...set(P, add(add(get(P), c(3)), get(RLEN_))),
      ]),
      ...c(0),
    ];
  });

  // gcRanges(st, mask): append the (merged) ranges of every span whose
  // category is in `mask`.
  defineRxFn(E, "gcRanges", [I32], [], (L) => {
    const MASK = 1;
    const TAB = L.add("tab", { kind: "ref", typeIdx: E.arr });
    const N = L.add("n");
    const I = L.add("i");
    const S = L.add("s");
    const LO = L.add("lo");
    const HI = L.add("hi");
    const E_ = L.add("e");
    const rp = (index: X): X => ag(E, sg(E, F_RP), index);
    const hasNext = lt(get(I), get(N));
    const beforeNext = sub(shrU(ag(E, get(TAB), get(I)), c(5)), c(1));
    const maxCodePoint = c(0x10ffff);
    const endOfSpan: X = checkedBounds
      ? [...hasNext, { op: "if", blockType: { kind: "val", type: I32 }, then: beforeNext, else: maxCodePoint }]
      : sel(I32, hasNext, beforeNext, maxCodePoint);
    return [
      ...if_(ge(get(MASK), c(ASCII_BIT)), [...call(fn.range, ST, c(0), c(0x7f)), ...ret()]),
      ...set(TAB, call(fn.gcSpans, ST)),
      ...set(N, [...get(TAB), { op: "sequence.length" }]),
      ...set(S, sg(E, F_RLEN)),
      ...whileLoop("spans", lt(get(I), get(N)), [
        ...set(E_, ag(E, get(TAB), get(I))),
        ...inc(I),
        ...if_(eqz(and(shrU(get(MASK), and(get(E_), c(31))), c(1))), cont("spans")),
        ...set(LO, shrU(get(E_), c(5))),
        ...set(HI, endOfSpan),
        ...if_(
          andThen(gt(sg(E, F_RLEN), get(S)), eq(add(rp(sub(sg(E, F_RLEN), c(1))), c(1)), get(LO))),
          as(E, sg(E, F_RP), sub(sg(E, F_RLEN), c(1)), get(HI)),
          call(fn.range, ST, get(LO), get(HI)),
        ),
      ]),
    ];
  });
}

const IDENTIFIER_START = leafMask("Lu", "Ll", "Lt", "Lm", "Lo", "Nl");
const IDENTIFIER_PART = IDENTIFIER_START | leafMask("Mn", "Mc", "Nd", "Pc");
/**
 * What UAX #31 adds to those categories, by code point: Other_ID_Start, and Other_ID_Continue with the joiners a
 * RegExp's name admits. U+2E2F, a letter by category, is Pattern_Syntax. The tests compare the sets with the host's
 * `\p{ID_Start}` and `\p{ID_Continue}`.
 */
const OTHER_START: readonly (readonly [number, number])[] = [
  [0x1885, 0x1886],
  [0x2118, 0x2118],
  [0x212e, 0x212e],
  [0x309b, 0x309c],
];
const OTHER_PART: readonly (readonly [number, number])[] = [
  [0xb7, 0xb7],
  [0x387, 0x387],
  [0x1369, 0x1371],
  [0x19da, 0x19da],
  [0x200c, 0x200d],
  [0x30fb, 0x30fb],
  [0xff65, 0xff65],
];
const VERTICAL_TILDE = 0x2e2f;

/** isIdentifier(st, cp, first) (#8847): whether the non-ASCII `cp` may stand in a group name, as its first or later. */
function defineIsIdentifier(E: RxEnv): void {
  const { fn } = E;
  defineRxFn(E, "isIdentifier", [I32, I32], [I32], (L) => {
    const [CP, FIRST] = [1, 2];
    const TAB = L.add("tab", { kind: "ref", typeIdx: E.arr });
    const LOW = L.add("low");
    const HIGH = L.add("high");
    const MIDDLE = L.add("middle");
    const span = (at: X): X => ag(E, get(TAB), at);
    const inRanges = (ranges: typeof OTHER_PART): X => anyOf(...ranges.map(([lo, hi]) => between(get(CP), lo, hi)));
    return [
      ...if_(eq(get(CP), c(VERTICAL_TILDE)), ret(c(0))),
      ...if_(inRanges(OTHER_START), ret(c(1))),
      ...if_(allOf(eqz(get(FIRST)), inRanges(OTHER_PART)), ret(c(1))),
      ...set(TAB, call(fn.gcSpans, ST)),
      // The span that holds `cp` is the last that does not start after it.
      ...set(HIGH, [...get(TAB), { op: "sequence.length" }]),
      ...whileLoop("search", gt(sub(get(HIGH), get(LOW)), c(1)), [
        ...set(MIDDLE, shrU(add(get(LOW), get(HIGH)), c(1))),
        ...if_(gt(shrU(span(get(MIDDLE)), c(5)), get(CP)), set(HIGH, get(MIDDLE)), set(LOW, get(MIDDLE))),
      ]),
      ...and(shrU(sel(I32, get(FIRST), c(IDENTIFIER_START), c(IDENTIFIER_PART)), and(span(get(LOW)), c(31))), c(1)),
    ];
  });
}
