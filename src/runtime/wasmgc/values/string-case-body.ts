// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
const i32: ValType = { kind: "i32" };
/**
 * Emit the two Final_Sigma context scans used by `__str_toLowerCase_uni`.
 *
 * Final_Sigma is the one locale-insensitive conditional SpecialCasing rule:
 * `Σ` lowercases to final `ς` when it is preceded by a Cased code point and
 * NOT followed by one, skipping Case_Ignorable code points on both sides. Both
 * scans decode surrogate pairs, because Cased/Case_Ignorable are full
 * code-point properties while the backing store holds UTF-16 code units.
 */
function buildFinalSigmaScans(o: {
  /** Emits the source code unit at an instruction-computed index. */
  srcCharAt: (idxInstrs: NeutralInstr[]) => NeutralInstr[];
  /** funcIdx of `__case_in_ranges(cp, ranges) -> i32`. */
  inRangesIdx: number;
  LEN: number;
  I: number;
  CTX: number;
  CP: number;
  PAIR: number;
  PREVCASED: number;
  NEXTCASED: number;
  CASED: number;
  IGNORABLE: number;
}): { scanPreviousCased: () => NeutralInstr[]; scanNextCased: () => NeutralInstr[] } {
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const set = (index: number): PlainInstr => ({ op: "local.set", index });
  const c = (value: number): PlainInstr => ({ op: "i32.const", value });
  const inRanges = (cpLocal: number, rangesLocal: number): NeutralInstr[] => [
    get(cpLocal),
    get(rangesLocal),
    { op: "call", funcIdx: o.inRangesIdx },
  ];
  const between = (local: number, lo: number, hi: number): NeutralInstr[] => [
    get(local),
    c(lo),
    { op: "i32.ge_u" },
    get(local),
    c(hi),
    { op: "i32.le_u" },
    { op: "i32.and" },
  ];
  const combineSurrogates = (highLocal: number, lowLocal: number): NeutralInstr[] => [
    get(highLocal),
    c(0xd800),
    { op: "i32.sub" },
    c(10),
    { op: "i32.shl" },
    get(lowLocal),
    c(0xdc00),
    { op: "i32.sub" },
    { op: "i32.add" },
    c(0x10000),
    { op: "i32.add" },
    set(o.CP),
  ];
  const scanPreviousCased = (): NeutralInstr[] => [
    c(0),
    set(o.PREVCASED),
    get(o.I),
    set(o.CTX),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(o.CTX),
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            get(o.CTX),
            c(1),
            { op: "i32.sub" },
            set(o.CTX),
            ...o.srcCharAt([get(o.CTX)]),
            set(o.CP),
            // Decode a preceding high+low surrogate pair while moving
            // backward. CP initially holds the low surrogate.
            ...between(o.CP, 0xdc00, 0xdfff),
            get(o.CTX),
            { op: "i32.eqz" },
            { op: "i32.eqz" },
            { op: "i32.and" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...o.srcCharAt([get(o.CTX), c(1), { op: "i32.sub" }]),
                set(o.PAIR),
                ...between(o.PAIR, 0xd800, 0xdbff),
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [...combineSurrogates(o.PAIR, o.CP), get(o.CTX), c(1), { op: "i32.sub" }, set(o.CTX)],
                },
              ],
            },
            // Case_Ignorable wins when a code point has both properties
            // (for example U+0345 COMBINING GREEK YPOGEGRAMMENI).
            ...inRanges(o.CP, o.IGNORABLE),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [{ op: "br", depth: 1 }],
            },
            ...inRanges(o.CP, o.CASED),
            set(o.PREVCASED),
            { op: "br", depth: 1 },
          ],
        },
      ],
    },
  ];
  const scanNextCased = (): NeutralInstr[] => [
    c(0),
    set(o.NEXTCASED),
    get(o.I),
    c(1),
    { op: "i32.add" },
    set(o.CTX),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(o.CTX),
            get(o.LEN),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            ...o.srcCharAt([get(o.CTX)]),
            set(o.CP),
            get(o.CTX),
            c(1),
            { op: "i32.add" },
            set(o.CTX),
            // CP is a high surrogate and CTX now points at its possible low
            // surrogate. Decode it before consulting Unicode properties.
            ...between(o.CP, 0xd800, 0xdbff),
            get(o.CTX),
            get(o.LEN),
            { op: "i32.lt_u" },
            { op: "i32.and" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...o.srcCharAt([get(o.CTX)]),
                set(o.PAIR),
                ...between(o.PAIR, 0xdc00, 0xdfff),
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [...combineSurrogates(o.CP, o.PAIR), get(o.CTX), c(1), { op: "i32.add" }, set(o.CTX)],
                },
              ],
            },
            ...inRanges(o.CP, o.IGNORABLE),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [{ op: "br", depth: 1 }],
            },
            ...inRanges(o.CP, o.CASED),
            set(o.NEXTCASED),
            { op: "br", depth: 1 },
          ],
        },
      ],
    },
  ];
  return { scanPreviousCased, scanNextCased };
}

/**
 * (#3900) The ASCII fast path of a string-level case-conversion helper.
 *
 * A single fused scan+map loop over the flattened i16 backing array: while
 * every code unit is < 0x80 it writes the ASCII-folded unit straight into a
 * same-length output array and returns; the first unit >= 0x80 branches out of
 * the emitted block so the caller's full Unicode path runs instead (discarding
 * the partial output array — one wasted allocation on the rare path).
 *
 * Correctness: ASCII has no length-changing (`ß` → `SS`) and no
 * context-sensitive (Final_Sigma) case mappings, and the generated tables hold
 * no ASCII entry other than the `A-Z`/`a-z` +-32 runs (the lowest special-table
 * source code point is U+00DF), so for an all-ASCII input this loop is exactly
 * equivalent to the two-pass Unicode path — at a few instructions per character
 * instead of a per-call table build plus a binary search plus a linear scan of
 * the special table.
 */
function buildAsciiFastPath(o: {
  strTypeIdx: number;
  strDataTypeIdx: number;
  /** true for `toLowerCase` (fold `A-Z` +32), false for `toUpperCase` (fold `a-z` -32). */
  toLower: boolean;
  /** Emits the source code unit at an instruction-computed index. */
  srcChar: (idxLocal: number) => NeutralInstr[];
  LEN: number;
  I: number;
  CH: number;
  OUTARR: number;
}): NeutralInstr[] {
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const set = (index: number): PlainInstr => ({ op: "local.set", index });
  const c = (value: number): PlainInstr => ({ op: "i32.const", value });
  const lo = o.toLower ? 65 : 97;
  const hi = o.toLower ? 90 : 122;
  const delta = o.toLower ? 32 : -32;
  return [
    {
      // Branch depth 2 from inside the loop — the non-ASCII bail-out target.
      op: "block",
      blockType: { kind: "empty" },
      body: [
        get(o.LEN),
        { op: "sequence.new_default", type: o.strDataTypeIdx },
        set(o.OUTARR),
        c(0),
        set(o.I),
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                get(o.I),
                get(o.LEN),
                { op: "i32.ge_u" },
                { op: "br_if", depth: 1 },
                ...o.srcChar(o.I),
                { op: "local.tee", index: o.CH },
                c(0x80),
                { op: "i32.ge_u" },
                { op: "br_if", depth: 2 }, // non-ASCII → fall through to the Unicode path
                get(o.OUTARR),
                get(o.I),
                // `(ch - lo) <= (hi - lo)` is the same unsigned interval
                // test as `ch >= lo && ch <= hi`, with one comparison and no
                // boolean combine on the per-code-unit ASCII hot path.
                get(o.CH),
                c(lo),
                { op: "i32.sub" },
                c(hi - lo),
                { op: "i32.le_u" },
                {
                  op: "if",
                  blockType: { kind: "val", type: i32 },
                  then: [get(o.CH), c(delta), { op: "i32.add" }],
                  else: [get(o.CH)],
                },
                { op: "sequence.set", type: o.strDataTypeIdx },
                get(o.I),
                c(1),
                { op: "i32.add" },
                set(o.I),
                { op: "br", depth: 0 },
              ],
            },
          ],
        },
        // Every code unit was ASCII — return the folded copy directly.
        get(o.LEN),
        c(0),
        get(o.OUTARR),
        { op: "record.new", type: o.strTypeIdx },
        { op: "return" },
      ],
    },
  ];
}

interface CaseBindings {
  readonly strTypeIdx: number;
  readonly strDataTypeIdx: number;
  readonly i32ArrTypeIdx: number;
  readonly simpleIdx: number;
  readonly sigma?: { readonly inRangesIdx: number; readonly casedGlobal: number; readonly ignorableGlobal: number };
  readonly runsGlobal: number;
  readonly specGlobal: number;
  readonly astralGlobal: number;
  readonly flattenIdx?: number;
}
// params: s(0)
// locals: len(1) srcData(2) sOff(3) runs(4) spec(5) specN(6), source/
// destination indices and scratch through scan(15), then Final_Sigma
// code-point context scratch (16..20) and property tables (21..22).
const S = 0,
  LEN = 1,
  DATA = 2,
  OFF = 3,
  RUNS = 4,
  SPEC = 5,
  SPECN = 6,
  I = 7,
  CH = 8,
  OUTLEN = 9,
  OUTARR = 10,
  SPECHIT = 11,
  SPECBASE = 12,
  M = 13,
  FS = 14, // flattened input as the concrete $NativeString struct ref
  SCAN = 15, // findSpecial's scan index (distinct from M, the dest write idx)
  CTX = 16,
  CP = 17,
  PAIR = 18,
  PREVCASED = 19,
  NEXTCASED = 20,
  CASED = 21,
  IGNORABLE = 22;
const get = (i: number): PlainInstr => ({ op: "local.get", index: i });
const set = (i: number): PlainInstr => ({ op: "local.set", index: i });
const tee = (i: number): PlainInstr => ({ op: "local.tee", index: i });
const c = (value: number): PlainInstr => ({ op: "i32.const", value });

function caseOperations({ strDataTypeIdx, i32ArrTypeIdx, simpleIdx, sigma }: CaseBindings) {
  const specGet = (idxInstrs: NeutralInstr[]): NeutralInstr[] => [
    get(SPEC),
    ...idxInstrs,
    { op: "sequence.get", type: i32ArrTypeIdx },
  ];
  // Source code unit at an instruction-computed index (i16, unsigned).
  const srcCharAt = (idxInstrs: NeutralInstr[]): NeutralInstr[] => [
    get(DATA),
    get(OFF),
    ...idxInstrs,
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: strDataTypeIdx },
  ];
  const srcChar = (idxLocal: number): NeutralInstr[] => srcCharAt([get(idxLocal)]);
  const scans =
    sigma &&
    buildFinalSigmaScans({
      srcCharAt,
      inRangesIdx: sigma.inRangesIdx,
      LEN,
      I,
      CTX,
      CP,
      PAIR,
      PREVCASED,
      NEXTCASED,
      CASED,
      IGNORABLE,
    });
  const simpleMapped = (): NeutralInstr[] => [get(CH), get(RUNS), { op: "call", funcIdx: simpleIdx }];
  const finalSigmaMapped =
    scans &&
    ((): NeutralInstr[] => [
      ...scans.scanPreviousCased(),
      ...scans.scanNextCased(),
      get(PREVCASED),
      get(NEXTCASED),
      { op: "i32.eqz" },
      { op: "i32.and" },
      {
        op: "if",
        blockType: { kind: "val", type: i32 },
        then: [c(0x03c2)],
        else: simpleMapped(),
      },
    ]);
  // Find special entry index for ch (linear scan over specN entries of 5 i32);
  // sets SPECHIT = base index (entry*5) or -1. Special tables are tiny
  // (≤102), a linear scan is fine and avoids a second binary search.
  const findSpecial = (): NeutralInstr[] => [
    c(-1),
    set(SPECHIT),
    c(0),
    set(SCAN),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(SCAN),
            get(SPECN),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            // if spec[scan*5] == ch → hit
            ...specGet([get(SCAN), c(5), { op: "i32.mul" }]),
            get(CH),
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                get(SCAN),
                c(5),
                { op: "i32.mul" },
                set(SPECHIT),
                { op: "br", depth: 2 }, // break out
              ],
            },
            get(SCAN),
            c(1),
            { op: "i32.add" },
            set(SCAN),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];

  // (#40) The input may be a cons-string/rope; flatten to a concrete
  // $NativeString first (into FS) so the field reads below see a contiguous
  // i16 backing array. __str_flatten is registered in nativeStrHelpers by the
  // time string-level helpers emit; it returns the supertype $AnyString, so we
  // ref.cast to the concrete struct before reading fields.
  return { srcChar, srcCharAt, specGet, findSpecial, simpleMapped, finalSigmaMapped };
}

function writeMappedUnits(
  ops: ReturnType<typeof caseOperations>,
  strDataTypeIdx: number,
  simpleIdx: number,
  ASTRAL: number,
): NeutralInstr[] {
  const { srcChar, srcCharAt, specGet, findSpecial, simpleMapped, finalSigmaMapped } = ops;
  const AFLAG = ASTRAL + 1,
    ACP = ASTRAL + 2,
    APAIR = ASTRAL + 3;
  return [
    // ── pass 2: fill ──  i=src idx, reuse M as dest idx
    c(0),
    set(I),
    c(0),
    set(M), // dest write index
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(I),
            get(LEN),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            ...srcChar(I),
            set(CH),
            ...findSpecial(),
            get(SPECHIT),
            c(0),
            { op: "i32.ge_s" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // special: write spec[base+2 .. base+2+outLen)
                get(SPECHIT),
                set(SPECBASE),
                // count = spec[base+1]
                ...specGet([get(SPECBASE), c(1), { op: "i32.add" }]),
                set(CH), // reuse CH as a small loop bound (outLen)
                c(0),
                set(OUTLEN), // reuse OUTLEN as inner index
                {
                  op: "block",
                  blockType: { kind: "empty" },
                  body: [
                    {
                      op: "loop",
                      blockType: { kind: "empty" },
                      body: [
                        get(OUTLEN),
                        get(CH),
                        { op: "i32.ge_u" },
                        { op: "br_if", depth: 1 },
                        // outArr[M] = spec[base+2+outLen]
                        get(OUTARR),
                        get(M),
                        ...specGet([get(SPECBASE), c(2), { op: "i32.add" }, get(OUTLEN), { op: "i32.add" }]),
                        { op: "sequence.set", type: strDataTypeIdx },
                        get(M),
                        c(1),
                        { op: "i32.add" },
                        set(M),
                        get(OUTLEN),
                        c(1),
                        { op: "i32.add" },
                        set(OUTLEN),
                        { op: "br", depth: 0 },
                      ],
                    },
                  ],
                },
              ],
              else: [
                // (#5152) A well-formed surrogate PAIR is one astral code
                // point: decode it, map through the astral runs, re-encode.
                // The image is always astral, so two units in / two out and
                // the pass-1 length count (1 per unit) still matches.
                c(0),
                set(AFLAG),
                get(CH),
                c(0xd800),
                { op: "i32.ge_u" },
                get(CH),
                c(0xdbff),
                { op: "i32.le_u" },
                { op: "i32.and" },
                get(I),
                c(1),
                { op: "i32.add" },
                get(LEN),
                { op: "i32.lt_u" },
                { op: "i32.and" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...srcCharAt([get(I), c(1), { op: "i32.add" }]),
                    tee(APAIR),
                    c(0xdc00),
                    { op: "i32.ge_u" },
                    get(APAIR),
                    c(0xdfff),
                    { op: "i32.le_u" },
                    { op: "i32.and" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [c(1), set(AFLAG)],
                    },
                  ],
                },
                get(AFLAG),
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    // cp = 0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00)
                    get(CH),
                    c(0xd800),
                    { op: "i32.sub" },
                    c(10),
                    { op: "i32.shl" },
                    get(APAIR),
                    c(0xdc00),
                    { op: "i32.sub" },
                    { op: "i32.add" },
                    c(0x10000),
                    { op: "i32.add" },
                    get(ASTRAL),
                    { op: "call", funcIdx: simpleIdx },
                    c(0x10000),
                    { op: "i32.sub" },
                    set(ACP),
                    get(OUTARR),
                    get(M),
                    get(ACP),
                    c(10),
                    { op: "i32.shr_u" },
                    c(0xd800),
                    { op: "i32.add" },
                    { op: "sequence.set", type: strDataTypeIdx },
                    get(OUTARR),
                    get(M),
                    c(1),
                    { op: "i32.add" },
                    get(ACP),
                    c(0x3ff),
                    { op: "i32.and" },
                    c(0xdc00),
                    { op: "i32.add" },
                    { op: "sequence.set", type: strDataTypeIdx },
                    get(M),
                    c(2),
                    { op: "i32.add" },
                    set(M),
                    // consume the trailing surrogate (the loop tail adds 1 more)
                    get(I),
                    c(1),
                    { op: "i32.add" },
                    set(I),
                  ],
                  else: [
                    // Simple mapping, except for the one language-insensitive
                    // conditional SpecialCasing rule: Final_Sigma.
                    get(OUTARR),
                    get(M),
                    ...(finalSigmaMapped
                      ? [
                          get(CH),
                          c(0x03a3),
                          { op: "i32.eq" } as NeutralInstr,
                          {
                            op: "if",
                            blockType: { kind: "val", type: i32 },
                            then: finalSigmaMapped(),
                            else: simpleMapped(),
                          } as NeutralInstr,
                        ]
                      : simpleMapped()),
                    { op: "sequence.set", type: strDataTypeIdx },
                    get(M),
                    c(1),
                    { op: "i32.add" },
                    set(M),
                  ],
                },
              ],
            },
            get(I),
            c(1),
            { op: "i32.add" },
            set(I),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

/** Full Unicode case conversion of a UTF-16 string, including expansions and final sigma. */
export function buildStringCaseDefinition(bindings: CaseBindings): { locals: LocalDef[]; body: NeutralInstr[] } {
  const {
    strTypeIdx,
    strDataTypeIdx,
    i32ArrTypeIdx,
    simpleIdx,
    sigma,
    runsGlobal,
    specGlobal,
    astralGlobal,
    flattenIdx,
  } = bindings;
  const finalSigma = sigma !== undefined;
  const i32ArrRef: ValType = { kind: "ref", typeIdx: i32ArrTypeIdx };
  // (#5152) Astral scratch. Declared AFTER the two conditional Final_Sigma
  // property-table locals, so the base shifts with them.
  const ASTRAL = finalSigma ? 23 : 21;
  const ops = caseOperations(bindings);
  const { srcChar, specGet, findSpecial } = ops;
  const flattenPrelude: NeutralInstr[] =
    flattenIdx === undefined
      ? [get(S), { op: "object.as", type: strTypeIdx }, set(FS)]
      : [get(S), { op: "call", funcIdx: flattenIdx }, { op: "object.as", type: strTypeIdx }, set(FS)];

  // (#3900) ASCII fast path. One fused scan+map pass over the flattened
  // backing array: while every code unit is < 0x80 we write the ASCII-folded
  // unit straight into a same-length output array; the first unit >= 0x80
  // branches out to the full Unicode path below (discarding the partial
  // output array — a single wasted allocation on the rare path).
  //
  // Correctness: ASCII has no length-changing (`ß`→`SS`) and no
  // context-sensitive (Final_Sigma) mappings, and the generated tables
  // contain no ASCII entry other than the `A-Z`/`a-z` +-32 runs, so for an
  // all-ASCII input this loop is exactly equivalent to the two-pass Unicode
  // path — at a few instructions per character instead of a per-call table
  // build plus a binary search plus a linear special-table scan.
  const asciiFastPath = buildAsciiFastPath({
    strTypeIdx,
    strDataTypeIdx,
    toLower: finalSigma, // only __str_toLowerCase_uni carries the Final_Sigma rule
    srcChar,
    LEN,
    I,
    CH,
    OUTARR,
  });

  const body: NeutralInstr[] = [
    ...flattenPrelude,
    // len = fs.len ; sOff = fs.off ; srcData = fs.data
    get(FS),
    { op: "record.get", type: strTypeIdx, field: 0 },
    set(LEN),
    get(FS),
    { op: "record.get", type: strTypeIdx, field: 1 },
    set(OFF),
    get(FS),
    { op: "record.get", type: strTypeIdx, field: 2 },
    set(DATA),
    ...asciiFastPath,
    // ── full Unicode path ──
    // (#3900) The tables are module globals built once at instantiation, not
    // ~1.9k `array.new_fixed` operands re-materialised on every call.
    { op: "global.get", index: runsGlobal },
    set(RUNS),
    { op: "global.get", index: astralGlobal },
    set(ASTRAL),
    { op: "global.get", index: specGlobal },
    tee(SPEC),
    { op: "sequence.length" },
    c(5),
    { op: "i32.div_u" },
    set(SPECN),
    ...(finalSigma
      ? ([
          { op: "global.get", index: sigma.casedGlobal },
          set(CASED),
          { op: "global.get", index: sigma.ignorableGlobal },
          set(IGNORABLE),
        ] as NeutralInstr[])
      : []),
    // ── pass 1: outLen ──
    c(0),
    set(OUTLEN),
    c(0),
    set(I),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(I),
            get(LEN),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            ...srcChar(I),
            set(CH),
            ...findSpecial(),
            // outLen += specHit>=0 ? spec[specHit+1] : 1
            get(OUTLEN),
            get(SPECHIT),
            c(0),
            { op: "i32.ge_s" },
            {
              op: "if",
              blockType: { kind: "val", type: i32 },
              then: [...specGet([get(SPECHIT), c(1), { op: "i32.add" }])],
              else: [c(1)],
            },
            { op: "i32.add" },
            set(OUTLEN),
            get(I),
            c(1),
            { op: "i32.add" },
            set(I),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // outArr = array.new_default(outLen)
    get(OUTLEN),
    { op: "sequence.new_default", type: strDataTypeIdx },
    set(OUTARR),
    ...writeMappedUnits(ops, strDataTypeIdx, simpleIdx, ASTRAL),
    // return struct.new(outLen=M, off=0, outArr)
    get(M),
    c(0),
    get(OUTARR),
    { op: "record.new", type: strTypeIdx },
  ];
  return {
    locals: [
      { name: "len", type: i32 }, // 1 LEN
      { name: "data", type: { kind: "ref", typeIdx: strDataTypeIdx } }, // 2 DATA
      { name: "off", type: i32 }, // 3 OFF
      { name: "runs", type: i32ArrRef }, // 4 RUNS
      { name: "spec", type: i32ArrRef }, // 5 SPEC
      { name: "specN", type: i32 }, // 6 SPECN
      { name: "i", type: i32 }, // 7 I
      { name: "ch", type: i32 }, // 8 CH
      { name: "outLen", type: i32 }, // 9 OUTLEN
      { name: "outArr", type: { kind: "ref", typeIdx: strDataTypeIdx } }, // 10 OUTARR
      { name: "specHit", type: i32 }, // 11 SPECHIT
      { name: "specBase", type: i32 }, // 12 SPECBASE
      { name: "m", type: i32 }, // 13 M
      { name: "fs", type: { kind: "ref", typeIdx: strTypeIdx } }, // 14 FS
      { name: "scan", type: i32 }, // 15 SCAN
      { name: "ctx", type: i32 }, // 16 CTX
      { name: "cp", type: i32 }, // 17 CP
      { name: "pair", type: i32 }, // 18 PAIR
      { name: "prevCased", type: i32 }, // 19 PREVCASED
      { name: "nextCased", type: i32 }, // 20 NEXTCASED
      ...(finalSigma
        ? [
            { name: "cased", type: i32ArrRef }, // 21 CASED
            { name: "ignorable", type: i32ArrRef }, // 22 IGNORABLE
          ]
        : []),
      { name: "astral", type: i32ArrRef }, // ASTRAL (#5152)
      { name: "aflag", type: i32 }, // AFLAG
      { name: "acp", type: i32 }, // ACP
      { name: "apair", type: i32 }, // APAIR
    ],
    body,
  };
}
