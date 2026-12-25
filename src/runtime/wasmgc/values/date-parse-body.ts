// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2164, #8297) The Date string parser, `(s: externref) -> f64`: the time value of a native string, NaN where it is
 * not recognised. The legacy `__date_parse` and the realm's `js.object.date-parse` build this one body.
 *
 * Two grammars fill the same field locals, and one tail validates and composes them:
 *   - the Date Time String Format (§21.4.1.32): `YYYY[-MM[-DD]]` (or a ±YYYYYY expanded year), then optionally
 *     `THH:mm[:ss[.sss]]` and `Z` or `±HH:mm`;
 *   - a string that starts with a letter or (#9345) with a day: the RFC 2822 / toString / toDateString forms the
 *     formatters write (`date-format-body.ts`, `src/stdlib/date/text.ts`) and the RFC 850 form of cookies: an optional
 *     weekday, `DD Mon YYYY` or `Mon DD YYYY`, with spaces or `-` between them, an optional `HH:mm[:ss]` with `AM` /
 *     `PM`, an optional zone by name (`ZONE_WORDS`) and, after a time or a name, by `±HHMM`, and an optional
 *     comment in parentheses (a `(Coordinated Universal Time)` suffix). Any other text is no date: skipping it would
 *     give a wrong time.
 * Without a host there is no timezone database, so local time is UTC (offset 0).
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { DATE_MONTH_ABBR } from "../../../shared/contracts/date-components.js";
import { TIME_CLIP_LIMIT } from "./date-time-clip.js";
import { flattenStringParam } from "./string-flatten-bodies.js";
import type { NativeStringLayout } from "./string-layouts.js";

const C_PLUS = 43;
const C_MINUS = 45;
const C_DOT = 46;
const C_COLON = 58;
const C_T = 84; // 'T'
const C_t = 116; // 't' (lenient; spec is 'T' but some impls accept ' ' / 't')
const C_Z = 90; // 'Z'
const C_ZERO = 48;
const C_NINE = 57;
const C_SPACE = 32;
const C_COMMA = 44;
const C_OPEN = 40;
const C_CLOSE = 41;

/** The zones RFC 2822 names (§4.3) but for the military letters other than Z, and UTC, as hours from UTC. */
const ZONE_WORDS: readonly (readonly [string, number])[] = [
  ["GMT", 0],
  ["UTC", 0],
  ["UT", 0],
  ["Z", 0],
  ["EST", -5],
  ["EDT", -4],
  ["CST", -6],
  ["CDT", -5],
  ["MST", -7],
  ["MDT", -6],
  ["PST", -8],
  ["PDT", -7],
];

/** The halves of a twelve-hour clock, as the hour each starts at. */
const HALF_DAYS: readonly (readonly [string, bigint])[] = [
  ["AM", 0n],
  ["PM", 12n],
];

type ParseLayout = Pick<NativeStringLayout, "anyStrTypeIdx" | "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

// Param 0 is the string; the locals follow (`parseLocals`).
const L_FLAT = 1;
const L_DATA = 2;
const L_LEN = 3;
const L_I = 4;
const L_C = 5;
const L_SIGN = 6;
const L_YEAR = 7;
const L_MONTH = 8;
const L_DAY = 9;
const L_HOUR = 10;
const L_MIN = 11;
const L_SEC = 12;
const L_MS = 13;
const L_TZSIGN = 14;
const L_TZH = 15;
const L_TZM = 16;
const L_FAIL = 17;
const L_ACC = 18;
const L_DAYS = 19;
// The lowercased letters of a word (`readWord`), 0 where it is shorter.
const L_M0 = 20;
const L_M1 = 21;
const L_M2 = 22;
// Where a word starts that may belong to the next stage.
const L_WORD = 23;

const getI = (l: number): PlainInstr => ({ op: "local.get", index: l });
const setI = (l: number): PlainInstr => ({ op: "local.set", index: l });
const i32c = (v: number): PlainInstr => ({ op: "i32.const", value: v });
const i64c = (v: bigint): PlainInstr => ({ op: "i64.const", value: v });
const fail = (): NeutralInstr[] => [i32c(1), setI(L_FAIL)];
const advance = (n: number): NeutralInstr[] => [getI(L_I), i32c(n), { op: "i32.add" }, setI(L_I)];
// `if (!fail) { … }`: a failure short-circuits the remaining stages and leaves the accumulators well-defined.
const guarded = (inner: NeutralInstr[]): NeutralInstr[] => [
  getI(L_FAIL),
  { op: "i32.eqz" },
  { op: "if", blockType: { kind: "empty" }, then: inner },
];
// Whether `c` is in [lo, hi], an i32 bool.
const cInRange = (lo: number, hi: number): NeutralInstr[] => [
  getI(L_C),
  i32c(lo),
  { op: "i32.ge_s" },
  getI(L_C),
  i32c(hi),
  { op: "i32.le_s" },
  { op: "i32.and" },
];
const cIsAlpha = (): NeutralInstr[] => [...cInRange(65, 90), ...cInRange(97, 122), { op: "i32.or" }];
// A space, a tab or a line end.
const cIsSpace = (): NeutralInstr[] => [
  ...cInRange(9, 13),
  getI(L_C),
  i32c(C_SPACE),
  { op: "i32.eq" },
  { op: "i32.or" },
];
// acc-style `target = target*10 + (c - '0')`.
const accumulate = (target: number): NeutralInstr[] => [
  getI(target),
  i64c(10n),
  { op: "i64.mul" },
  getI(L_C),
  i32c(C_ZERO),
  { op: "i32.sub" },
  { op: "i64.extend_i32_s" },
  { op: "i64.add" },
  setI(target),
];

/** The scanner's reads of the string's code units (`data`, an i16 array). */
function scanner(dataTypeIdx: number) {
  // c = data[i]  (no bounds check; callers guard i<len first)
  const loadC = (): NeutralInstr[] => [
    getI(L_DATA),
    getI(L_I),
    { op: "sequence.get_unsigned", type: dataTypeIdx },
    setI(L_C),
  ];
  // c = data[i+k]  (no advance; callers guard the bound)
  const loadAt = (k: number): NeutralInstr[] => [
    getI(L_DATA),
    getI(L_I),
    i32c(k),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: dataTypeIdx },
    setI(L_C),
  ];
  // `then` where another code unit follows (i<len), with it in `c`.
  const ifMore = (then: NeutralInstr[], else_?: NeutralInstr[], type?: "i32"): NeutralInstr[] => [
    getI(L_I),
    getI(L_LEN),
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: type ? { kind: "val", type: { kind: type } } : { kind: "empty" },
      then: [...loadC(), ...then],
      ...(else_ ? { else: else_ } : {}),
    },
  ];
  // Leaves an i32 bool: (i<len) && data[i]==code, or another comparison with it.
  const peekIs = (code: number, op: "i32.eq" | "i32.ne" = "i32.eq"): NeutralInstr[] =>
    ifMore([getI(L_C), i32c(code), { op }], [i32c(0)], "i32");
  // Leaves an i32 bool: (i<len) && isAlpha(data[i]).
  const peekLetter = (): NeutralInstr[] => ifMore(cIsAlpha(), [i32c(0)], "i32");
  // `then` where the next code unit is a digit (not consumed).
  const ifDigitNext = (then: NeutralInstr[]): NeutralInstr[] =>
    ifMore([...cInRange(C_ZERO, C_NINE), { op: "if", blockType: { kind: "empty" }, then }]);
  // If the next code unit is `code`: consume it, then `then`.
  const ifNext = (code: number, then: NeutralInstr[] = []): NeutralInstr[] => [
    ...peekIs(code),
    { op: "if", blockType: { kind: "empty" }, then: [...advance(1), ...then] },
  ];
  // Leaves an i32 bool: (i<len) && data[i] is '+' or '-'.
  const peekSign = (): NeutralInstr[] => [...peekIs(C_PLUS), ...peekIs(C_MINUS), { op: "i32.or" }];
  // Consume code units while `peek` holds, each with what `then` consumes behind it: the back-edge (depth 1) leaves the
  // `if` for the loop.
  const skipWhile = (peek: NeutralInstr[], then: NeutralInstr[] = []): NeutralInstr => ({
    op: "loop",
    blockType: { kind: "empty" },
    body: [...peek, { op: "if", blockType: { kind: "empty" }, then: [...advance(1), ...then, { op: "br", depth: 1 }] }],
  });
  const peekSpace = (): NeutralInstr[] => ifMore(cIsSpace(), [i32c(0)], "i32");
  const skipSpaces = (): NeutralInstr => skipWhile(peekSpace());
  const skipDigits = (): NeutralInstr => skipWhile(ifMore(cInRange(C_ZERO, C_NINE), [i32c(0)], "i32"));
  /** Exactly `n` decimal digits at `i` into `dest` (an i64), advancing `i`; fewer set `fail`. */
  const readDigits = (n: number, dest: number): NeutralInstr[] => [
    i64c(0n),
    setI(L_ACC),
    ...Array.from({ length: n }, (): NeutralInstr[] => [
      getI(L_I),
      getI(L_LEN),
      { op: "i32.ge_s" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: fail(),
        else: [
          ...loadC(),
          // if c < '0' || c > '9' -> fail; else acc = acc*10 + (c-'0'); i++
          getI(L_C),
          i32c(C_ZERO),
          { op: "i32.lt_s" },
          getI(L_C),
          i32c(C_NINE),
          { op: "i32.gt_s" },
          { op: "i32.or" },
          { op: "if", blockType: { kind: "empty" }, then: fail(), else: [...accumulate(L_ACC), ...advance(1)] },
        ],
      },
    ]).flat(),
    getI(L_ACC),
    setI(dest),
  ];
  /** `least` to `most` digits into `dest`; one more sets `fail`, so numbers run together are not split by guess. */
  const readDigitRun = (least: number, most: number, dest: number): NeutralInstr[] => [
    ...readDigits(least, dest),
    ...Array.from({ length: most - least }, () => ifDigitNext([...accumulate(dest), ...advance(1)])).flat(),
    ...ifDigitNext(fail()),
  ];
  // if (i<len && data[i]==code) i++; else fail.
  const expectChar = (code: number): NeutralInstr[] =>
    ifMore(
      [
        getI(L_C),
        i32c(code),
        { op: "i32.eq" },
        { op: "if", blockType: { kind: "empty" }, then: advance(1), else: fail() },
      ],
      fail(),
    );
  return {
    loadAt,
    peekIs,
    peekSign,
    peekLetter,
    peekSpace,
    ifDigitNext,
    ifNext,
    skipWhile,
    skipSpaces,
    skipDigits,
    readDigits,
    readDigitRun,
    expectChar,
  };
}
type Scanner = ReturnType<typeof scanner>;

/** The flattened string's code units, the scan's bounds and the fields' defaults (month and day 1, UTC). */
function prelude(layout: ParseLayout, flatten: FuncHandle): NeutralInstr[] {
  const field = (index: number): NeutralInstr[] => [
    getI(L_FLAT),
    { op: "record.get", type: layout.nativeStrTypeIdx, field: index },
  ];
  const defaults: [number, bigint][] = [
    [L_SIGN, 1n],
    [L_MONTH, 1n],
    [L_DAY, 1n],
    [L_HOUR, 0n],
    [L_MIN, 0n],
    [L_SEC, 0n],
    [L_MS, 0n],
    // 0 = no explicit time zone (UTC)
    [L_TZSIGN, 0n],
    [L_TZH, 0n],
    [L_TZM, 0n],
  ];
  return [
    ...flattenStringParam(layout.anyStrTypeIdx, flatten),
    setI(L_FLAT),
    ...field(2),
    setI(L_DATA),
    ...field(1),
    setI(L_I), // i = off
    ...field(0),
    getI(L_I),
    { op: "i32.add" },
    setI(L_LEN), // len = off + len
    ...defaults.flatMap(([local, value]) => [i64c(value), setI(local)]),
    i32c(0),
    setI(L_FAIL),
  ];
}

/** `tzSign` from the sign at `i`, consumed, then the zone's hours. */
const zoneHours = (s: Scanner): NeutralInstr[] => [
  ...s.peekIs(C_MINUS),
  { op: "if", blockType: { kind: "val", type: { kind: "i64" } }, then: [i64c(-1n)], else: [i64c(1n)] },
  setI(L_TZSIGN),
  ...advance(1),
  ...s.readDigits(2, L_TZH),
];

/** One to three digits of a second's fraction; (#9258) more, which other languages write, are read and dropped. */
const milliseconds = (s: Scanner): NeutralInstr[] => [
  ...s.readDigits(1, L_MS),
  getI(L_MS),
  i64c(100n),
  { op: "i64.mul" },
  setI(L_MS),
  ...[10n, 1n].flatMap((unit) =>
    s.ifDigitNext([
      getI(L_MS),
      getI(L_C),
      i32c(C_ZERO),
      { op: "i32.sub" },
      { op: "i64.extend_i32_s" },
      i64c(unit),
      { op: "i64.mul" },
      { op: "i64.add" },
      setI(L_MS),
      ...advance(1),
    ]),
  ),
  s.skipDigits(),
];

/** The Date Time String Format's fields (§21.4.1.32). */
function isoFields(s: Scanner): NeutralInstr[] {
  // An expanded year's six digits, times its sign.
  const expandedYear = (): NeutralInstr[] => [
    ...s.readDigits(6, L_YEAR),
    getI(L_YEAR),
    getI(L_SIGN),
    { op: "i64.mul" },
    setI(L_YEAR),
  ];
  return [
    // Year: an optional sign and 6 digits (expanded), or 4 digits.
    ...s.peekIs(C_PLUS),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...advance(1), ...expandedYear()],
      else: [
        ...s.peekIs(C_MINUS),
        {
          op: "if",
          blockType: { kind: "empty" },
          // -000000 is not a year (§21.4.1.32.1).
          then: [
            ...advance(1),
            i64c(-1n),
            setI(L_SIGN),
            ...expandedYear(),
            getI(L_YEAR),
            { op: "i64.eqz" },
            { op: "if", blockType: { kind: "empty" }, then: fail() },
          ],
          else: s.readDigits(4, L_YEAR),
        },
      ],
    },
    // -MM[-DD]
    ...guarded(s.ifNext(C_MINUS, [...s.readDigits(2, L_MONTH), ...s.ifNext(C_MINUS, s.readDigits(2, L_DAY))])),
    // THH:mm[:ss[.sss]] and a zone: Z | ±HH:mm
    ...guarded([
      ...s.peekIs(C_T),
      ...s.peekIs(C_t),
      { op: "i32.or" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          ...advance(1),
          ...s.readDigits(2, L_HOUR),
          ...s.expectChar(C_COLON),
          ...s.readDigits(2, L_MIN),
          ...s.ifNext(C_COLON, [...s.readDigits(2, L_SEC), ...s.ifNext(C_DOT, milliseconds(s))]),
          ...s.peekIs(C_Z),
          {
            op: "if",
            blockType: { kind: "empty" },
            then: advance(1),
            else: [
              ...s.peekSign(),
              {
                op: "if",
                blockType: { kind: "empty" },
                then: [...zoneHours(s), ...s.expectChar(C_COLON), ...s.readDigits(2, L_TZM)],
              },
            ],
          },
        ],
      },
    ]),
  ];
}

/** The letters at `i` lowercased into `m0`..`m2`, consumed. A fourth letter stays. */
const readWord = (s: Scanner): NeutralInstr[] => [
  ...[L_M0, L_M1, L_M2].flatMap((reg) => [i32c(0), setI(reg)]),
  ...[L_M0, L_M1, L_M2].flatMap((reg): NeutralInstr[] => [
    ...s.peekLetter(),
    {
      op: "if",
      blockType: { kind: "empty" },
      // An ASCII letter's lower case has bit 5 set.
      then: [getI(L_C), i32c(32), { op: "i32.or" }, setI(reg), ...advance(1)],
    },
  ]),
];

/** The instructions `words` has for the word `readWord` read, else `otherwise`. */
const byWord = (words: readonly (readonly [string, NeutralInstr[]])[], otherwise: NeutralInstr[]): NeutralInstr[] =>
  words.reduceRight<NeutralInstr[]>(
    (rest, [word, then]) => [
      ...[L_M0, L_M1, L_M2].flatMap((reg, index): NeutralInstr[] => [
        getI(reg),
        i32c(index < word.length ? word.toLowerCase().charCodeAt(index) : 0),
        { op: "i32.eq" },
        ...(index > 0 ? [{ op: "i32.and" } satisfies NeutralInstr] : []),
      ]),
      { op: "if", blockType: { kind: "empty" }, then, else: rest },
    ],
    otherwise,
  );

/** The month whose name starts the word at `i` (any case) into `month`; any other word sets `fail`. */
const monthName = (s: Scanner): NeutralInstr[] =>
  guarded([
    ...readWord(s),
    s.skipWhile(s.peekLetter()),
    ...byWord(
      DATE_MONTH_ABBR.map((name, index) => [name, [i64c(BigInt(index + 1)), setI(L_MONTH)]]),
      fail(),
    ),
  ]);

/** The zone `hours` from UTC. */
const zoneOf = (hours: number): NeutralInstr[] => [
  i64c(BigInt(Math.sign(hours))),
  setI(L_TZSIGN),
  i64c(BigInt(Math.abs(hours))),
  setI(L_TZH),
];

/** `hour` of a twelve-hour clock, 0 to 12, on a clock of 24: 12 is the half day's start at `offset`. */
const halfDay = (offset: bigint): NeutralInstr[] => [
  getI(L_HOUR),
  i64c(12n),
  { op: "i64.gt_s" },
  { op: "if", blockType: { kind: "empty" }, then: fail() },
  getI(L_HOUR),
  i64c(12n),
  { op: "i64.rem_s" },
  i64c(offset),
  { op: "i64.add" },
  setI(L_HOUR),
];

/** Any word but a month's name, a weekday's above all, with its comma; a month's is left for the date. */
const weekday = (s: Scanner): NeutralInstr[] => [
  getI(L_I),
  setI(L_WORD),
  ...readWord(s),
  s.skipWhile(s.peekLetter()),
  ...byWord(
    DATE_MONTH_ABBR.map((name) => [name, [getI(L_WORD), setI(L_I)]]),
    [...s.ifNext(C_COMMA), s.skipSpaces()],
  ),
];

/** (#9345) What stands between day, month and year: one `-`, as in a cookie's `24-Jun-2026`, or spaces. */
const dateSeparator = (s: Scanner): NeutralInstr[] => [...s.ifNext(C_MINUS), s.skipSpaces()];

/** The i64 `then` leaves where the year is below `limit`, else what `otherwise` leaves. */
const belowYear = (limit: bigint, then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
  getI(L_YEAR),
  i64c(limit),
  { op: "i64.lt_s" },
  { op: "if", blockType: { kind: "val", type: { kind: "i64" } }, then, else: otherwise },
];

/** A year of one to six digits; (#9345) one below 50 is of this century, any other below 100 of the last, as in Node. */
const calendarYear = (s: Scanner): NeutralInstr[] => [
  ...s.readDigitRun(1, 6, L_YEAR),
  getI(L_YEAR),
  ...belowYear(50n, [i64c(2000n)], belowYear(100n, [i64c(1900n)], [i64c(0n)])),
  { op: "i64.add" },
  setI(L_YEAR),
];

/** `Mon DD YYYY` (letter first) or `DD Mon YYYY` (digit first). */
const calendarDate = (s: Scanner): NeutralInstr[] => {
  const day = (): NeutralInstr[] => guarded(s.readDigitRun(1, 2, L_DAY));
  return guarded([
    ...s.peekLetter(),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...monthName(s), ...dateSeparator(s), ...day()],
      else: [...day(), ...dateSeparator(s), ...monthName(s)],
    },
    ...s.ifNext(C_COMMA),
    ...dateSeparator(s),
    ...guarded(calendarYear(s)),
    ...s.ifNext(C_COMMA),
    s.skipSpaces(),
  ]);
};

/** Fails for a sign: an offset stands after a time or a zone's name, as in Node. */
const noOffset = (s: Scanner): NeutralInstr[] => [
  ...s.peekSign(),
  { op: "if", blockType: { kind: "empty" }, then: fail() },
];

/** Fails for a letter directly after a time's digits; (#9345) Node reads only `Z` there. */
const noAttachedWord = (s: Scanner): NeutralInstr[] => [
  ...s.peekLetter(),
  ...s.peekIs(C_Z),
  { op: "i32.eqz" },
  { op: "i32.and" },
  { op: "if", blockType: { kind: "empty" }, then: fail() },
];

/** An optional HH:mm[:ss], with an optional AM or PM. Any other word is left for the zone. */
const clockTime = (s: Scanner): NeutralInstr[] =>
  guarded([
    ...noOffset(s),
    ...s.ifDigitNext([
      ...s.readDigitRun(1, 2, L_HOUR),
      ...s.expectChar(C_COLON),
      ...s.readDigits(2, L_MIN),
      ...guarded(s.ifNext(C_COLON, s.readDigits(2, L_SEC))),
      ...noAttachedWord(s),
      s.skipSpaces(),
      getI(L_I),
      setI(L_WORD),
      ...readWord(s),
      ...byWord(
        HALF_DAYS.map(([word, start]) => [word, halfDay(start)]),
        [getI(L_WORD), setI(L_I)],
      ),
    ]),
  ]);

/** An optional zone: a word, ±HH[:]MM, or both (`GMT+0100`), where the number counts. */
const zone = (s: Scanner): NeutralInstr[] =>
  guarded([
    s.skipSpaces(),
    ...readWord(s),
    ...byWord([["", []], ...ZONE_WORDS.map(([word, hours]) => [word, zoneOf(hours)] as const)], fail()),
    s.skipSpaces(),
    ...guarded([
      ...s.peekSign(),
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [...zoneHours(s), ...guarded(s.ifNext(C_COLON)), ...s.readDigits(2, L_TZM)],
      },
    ]),
  ]);

/** Any comments in parentheses; the last one may stay open. */
const comments = (s: Scanner): NeutralInstr[] =>
  guarded([
    s.skipSpaces(),
    s.skipWhile(s.peekIs(C_OPEN), [s.skipWhile(s.peekIs(C_CLOSE, "i32.ne")), ...s.ifNext(C_CLOSE), s.skipSpaces()]),
  ]);

/** Leaves an i32 bool: a digit that starts no run of three, where the ISO format has a year or a sign. */
const startsWithDay = (s: Scanner): NeutralInstr[] => {
  const digitAt = (k: number): NeutralInstr[] => [...s.loadAt(k), ...cInRange(C_ZERO, C_NINE)];
  return [
    getI(L_I),
    i32c(2),
    { op: "i32.add" },
    getI(L_LEN),
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [...digitAt(0), ...digitAt(1), ...digitAt(2), { op: "i32.and" }, { op: "i32.eqz" }, { op: "i32.and" }],
      else: [i32c(0)],
    },
  ];
};

/** The RFC 2822 / RFC 850 / toString / toDateString forms' fields. */
const rfcFields = (s: Scanner): NeutralInstr[] => [
  ...weekday(s),
  ...calendarDate(s),
  ...clockTime(s),
  ...zone(s),
  ...comments(s),
];

/** A value outside of [lo, hi] sets `fail`. */
const outside = (l: number, lo: bigint, hi: bigint): NeutralInstr[] => [
  getI(l),
  i64c(lo),
  { op: "i64.lt_s" },
  getI(l),
  i64c(hi),
  { op: "i64.gt_s" },
  { op: "i32.or" },
  { op: "if", blockType: { kind: "empty" }, then: fail() },
];

/** The whole string consumed, and every field in range: else `fail`. */
function validated(): NeutralInstr[] {
  return [
    ...guarded([getI(L_I), getI(L_LEN), { op: "i32.ne" }, { op: "if", blockType: { kind: "empty" }, then: fail() }]),
    ...guarded([
      ...outside(L_MONTH, 1n, 12n),
      ...outside(L_DAY, 1n, 31n),
      ...outside(L_HOUR, 0n, 24n),
      // 24:00 is the end of a day only with no minutes, seconds or milliseconds (§21.4.1.32).
      getI(L_HOUR),
      i64c(24n),
      { op: "i64.eq" },
      getI(L_MIN),
      getI(L_SEC),
      { op: "i64.or" },
      getI(L_MS),
      { op: "i64.or" },
      { op: "i64.eqz" },
      { op: "i32.eqz" },
      { op: "i32.and" },
      { op: "if", blockType: { kind: "empty" }, then: fail() },
      ...outside(L_MIN, 0n, 59n),
      ...outside(L_SEC, 0n, 59n),
      ...outside(L_TZH, 0n, 23n),
      ...outside(L_TZM, 0n, 59n),
    ]),
  ];
}

/**
 * NaN on a failure or a time no Date has (§21.4.1.31 TimeClip), else
 * days*86400000 + h*3600000 + m*60000 + s*1000 + ms - tzSign*(tzH*3600000 + tzM*60000).
 */
function composed(daysFromCivil: FuncHandle): NeutralInstr[] {
  const scaled = (local: number, unit: bigint): NeutralInstr[] => [getI(local), i64c(unit), { op: "i64.mul" }];
  return [
    ...guarded([
      getI(L_YEAR),
      getI(L_MONTH),
      getI(L_DAY),
      { op: "call", funcIdx: daysFromCivil },
      setI(L_DAYS),
      ...scaled(L_DAYS, 86400000n),
      ...scaled(L_HOUR, 3600000n),
      { op: "i64.add" },
      ...scaled(L_MIN, 60000n),
      { op: "i64.add" },
      ...scaled(L_SEC, 1000n),
      { op: "i64.add" },
      getI(L_MS),
      { op: "i64.add" },
      getI(L_TZSIGN),
      ...scaled(L_TZH, 3600000n),
      ...scaled(L_TZM, 60000n),
      { op: "i64.add" },
      { op: "i64.mul" },
      { op: "i64.sub" },
      setI(L_ACC),
      ...outside(L_ACC, -BigInt(TIME_CLIP_LIMIT), BigInt(TIME_CLIP_LIMIT)),
    ]),
    getI(L_FAIL),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "f64" } },
      then: [{ op: "f64.const", value: NaN }],
      else: [getI(L_ACC), { op: "f64.convert_i64_s" }],
    },
  ];
}

/** The parser's locals, in `L_*` order. */
function parseLocals(layout: ParseLayout): LocalDef[] {
  const i32 = { kind: "i32" } as const;
  const i64 = { kind: "i64" } as const;
  return [
    { name: "flat", type: { kind: "ref", typeIdx: layout.nativeStrTypeIdx } },
    { name: "data", type: { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx } },
    { name: "len", type: i32 },
    { name: "i", type: i32 },
    { name: "c", type: i32 },
    ...["sign", "year", "month", "day", "hour", "min", "sec", "ms", "tzSign", "tzH", "tzM"].map((name) => ({
      name,
      type: i64,
    })),
    { name: "fail", type: i32 },
    { name: "acc", type: i64 },
    { name: "days", type: i64 },
    { name: "m0", type: i32 },
    { name: "m1", type: i32 },
    { name: "m2", type: i32 },
    { name: "word", type: i32 },
  ];
}

/** The parser's locals and body. */
export function buildDateParse(
  layout: ParseLayout,
  flatten: FuncHandle,
  daysFromCivil: FuncHandle,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const s = scanner(layout.nativeStrDataTypeIdx);
  return {
    locals: parseLocals(layout),
    body: [
      ...prelude(layout, flatten),
      ...s.peekLetter(),
      ...startsWithDay(s),
      { op: "i32.or" },
      { op: "if", blockType: { kind: "empty" }, then: rfcFields(s), else: isoFields(s) },
      ...validated(),
      ...composed(daysFromCivil),
    ],
  };
}
