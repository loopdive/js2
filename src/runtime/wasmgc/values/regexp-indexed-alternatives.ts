// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Indexed representation for runtime-built, no-flags
 * `^(?:literal|literal|...)$` programs.
 *
 * The dynamic compiler stores the literal source body plus one
 * `(start,length,FNV)` record per alternative. The search helper hashes the
 * subject once, then uses length/hash as a rejection filter before an
 * authoritative UTF-16 comparison. Prepared can index those same records
 * with a bounded bucket trailer.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER } from "../../contracts/regexp-bytecode.js";
import {
  I32,
  add,
  and,
  andThen,
  block,
  br,
  brIf,
  c,
  call,
  eq,
  eqz,
  ge,
  geU,
  get,
  gt,
  if_,
  inc,
  loop,
  mul,
  ne,
  resolveLabels,
  ret,
  sel,
  set,
  xor,
  type X,
} from "./regexp-pattern-compiler/dsl.js";
import {
  INDEXED_ALTERNATIVE_HEADER_WORDS,
  INDEXED_ALTERNATIVE_RECORD_WORDS,
  firstWordBucketAlternative,
  indexedBucketTrailerLength,
  indexedProgramWord,
  indexedRecord,
  nextWordBucketAlternative,
  writeIndexedWordBuckets,
} from "./regexp-word-buckets.js";

export const REGEX_ALT_HASH_OFFSET = 0x811c9dc5 | 0;
export const REGEX_ALT_HASH_PRIME = 0x01000193;

export interface IndexedAlternativeLocals {
  readonly cursor: number;
  readonly unit: number;
  readonly start: number;
  readonly end: number;
  readonly separators: number;
  readonly length: number;
  readonly count: number;
  readonly program: number;
  readonly record: number;
  readonly wordStart: number;
  readonly ordinal: number;
  readonly hash: number;
  readonly data: number;
  readonly offset: number;
}

/** Build the indexed representation after the caller has proved a literal-only, no-flags pattern. */
export function writeIndexedLiteralAlternatives(
  arrayTypeIdx: number,
  stringDataTypeIdx: number,
  slots: IndexedAlternativeLocals,
  bucketWords = false,
): NeutralInstr[] {
  function programCell(index: NeutralInstr[], value: NeutralInstr[]): NeutralInstr[] {
    return [{ op: "local.get", index: slots.program }, ...index, ...value, { op: "sequence.set", type: arrayTypeIdx }];
  }
  return [
    { op: "local.get", index: slots.end },
    { op: "local.get", index: slots.start },
    { op: "i32.sub" },
    { op: "local.set", index: slots.length },
    { op: "local.get", index: slots.separators },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: slots.count },
    { op: "local.get", index: slots.length },
    { op: "local.get", index: slots.count },
    { op: "i32.const", value: INDEXED_ALTERNATIVE_RECORD_WORDS },
    { op: "i32.mul" },
    { op: "i32.add" },
    { op: "i32.const", value: INDEXED_ALTERNATIVE_HEADER_WORDS },
    { op: "i32.add" },
    ...(bucketWords ? [...indexedBucketTrailerLength(get(slots.count)), { op: "i32.add" } as const] : []),
    { op: "sequence.new_default", type: arrayTypeIdx },
    { op: "local.set", index: slots.program },
    ...programCell(
      [{ op: "i32.const", value: 0 }],
      [{ op: "i32.const", value: REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER }],
    ),
    ...programCell([{ op: "i32.const", value: 1 }], [{ op: "local.get", index: slots.length }]),
    ...programCell([{ op: "i32.const", value: 2 }], [{ op: "local.get", index: slots.count }]),
    // PLAIN proves every source unit is the unit the regexp matches (no
    // escapes, wildcard, or other source-to-value transformation).
    { op: "i32.const", value: 0 },
    { op: "local.set", index: slots.cursor },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: slots.cursor },
            { op: "local.get", index: slots.length },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            ...programCell(
              [
                { op: "i32.const", value: INDEXED_ALTERNATIVE_HEADER_WORDS },
                { op: "local.get", index: slots.cursor },
                { op: "i32.add" },
              ],
              [
                { op: "local.get", index: slots.data },
                { op: "local.get", index: slots.offset },
                { op: "local.get", index: slots.start },
                { op: "i32.add" },
                { op: "local.get", index: slots.cursor },
                { op: "i32.add" },
                { op: "sequence.get_unsigned", type: stringDataTypeIdx },
              ],
            ),
            { op: "local.get", index: slots.cursor },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: slots.cursor },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // Scan the copied body once and append metadata per alternative.
    { op: "i32.const", value: 0 },
    { op: "local.set", index: slots.cursor }, // raw cursor
    { op: "i32.const", value: 0 },
    { op: "local.set", index: slots.wordStart }, // current alternative start
    { op: "i32.const", value: 0 },
    { op: "local.set", index: slots.ordinal }, // alternative ordinal
    { op: "i32.const", value: REGEX_ALT_HASH_OFFSET },
    { op: "local.set", index: slots.hash },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: slots.cursor },
            { op: "local.get", index: slots.length },
            { op: "i32.gt_s" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: slots.cursor },
            { op: "local.get", index: slots.length },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "val", type: { kind: "i32" } },
              then: [{ op: "i32.const", value: -1 }],
              else: [
                { op: "local.get", index: slots.program },
                { op: "i32.const", value: INDEXED_ALTERNATIVE_HEADER_WORDS },
                { op: "local.get", index: slots.cursor },
                { op: "i32.add" },
                { op: "sequence.get", type: arrayTypeIdx },
              ],
            },
            { op: "local.set", index: slots.unit },
            { op: "local.get", index: slots.cursor },
            { op: "local.get", index: slots.length },
            { op: "i32.eq" },
            { op: "local.get", index: slots.unit },
            { op: "i32.const", value: 0x7c },
            { op: "i32.eq" },
            { op: "i32.or" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "i32.const", value: INDEXED_ALTERNATIVE_HEADER_WORDS },
                { op: "local.get", index: slots.length },
                { op: "i32.add" },
                { op: "local.get", index: slots.ordinal },
                { op: "i32.const", value: INDEXED_ALTERNATIVE_RECORD_WORDS },
                { op: "i32.mul" },
                { op: "i32.add" },
                { op: "local.set", index: slots.record },
                ...programCell(
                  [{ op: "local.get", index: slots.record }],
                  [{ op: "local.get", index: slots.wordStart }],
                ),
                ...programCell(
                  [{ op: "local.get", index: slots.record }, { op: "i32.const", value: 1 }, { op: "i32.add" }],
                  [
                    { op: "local.get", index: slots.cursor },
                    { op: "local.get", index: slots.wordStart },
                    { op: "i32.sub" },
                  ],
                ),
                ...programCell(
                  [{ op: "local.get", index: slots.record }, { op: "i32.const", value: 2 }, { op: "i32.add" }],
                  [{ op: "local.get", index: slots.hash }],
                ),
                { op: "local.get", index: slots.ordinal },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: slots.ordinal },
                { op: "local.get", index: slots.cursor },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: slots.wordStart },
                { op: "i32.const", value: REGEX_ALT_HASH_OFFSET },
                { op: "local.set", index: slots.hash },
              ],
              else: [
                { op: "local.get", index: slots.hash },
                { op: "local.get", index: slots.unit },
                { op: "i32.xor" },
                { op: "i32.const", value: REGEX_ALT_HASH_PRIME },
                { op: "i32.mul" },
                { op: "local.set", index: slots.hash },
              ],
            },
            { op: "local.get", index: slots.cursor },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: slots.cursor },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    ...(bucketWords
      ? writeIndexedWordBuckets(arrayTypeIdx, {
          program: slots.program,
          rawLength: slots.length,
          count: slots.count,
          base: slots.hash,
          ordinal: slots.ordinal,
          record: slots.record,
          start: slots.wordStart,
          length: slots.unit,
          head: slots.cursor,
        })
      : []),
  ];
}

const arrayLength = (program: number): X => [...get(program), { op: "sequence.length" }];
const hasIndexHeader = (program: number): X => ge(arrayLength(program), c(INDEXED_ALTERNATIVE_HEADER_WORDS));
const hasIndexMarker = (words: number, program: number): X =>
  eq(indexedProgramWord(words, program, c(0)), c(REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER));

/** Authenticate the private indexed program before a Boolean caller supplies an empty capture array. */
export const hasIndexedAlternativeProgram = (words: number, program: number): X =>
  andThen(hasIndexHeader(program), hasIndexMarker(words, program));

const PROG = 0,
  START = 6,
  CAPS = 8,
  SEARCH_LENGTH = 5;

function indexedMatch(words: number, emptyCapturesAllowed: boolean): X {
  const write: X = [
    ...get(CAPS),
    ...c(0),
    ...c(0),
    { op: "sequence.set", type: words },
    ...get(CAPS),
    ...c(1),
    ...get(SEARCH_LENGTH),
    { op: "sequence.set", type: words },
  ];
  return [...(emptyCapturesAllowed ? if_(arrayLength(CAPS), write) : write), ...ret(c(1))];
}

// Search reuses four of its scratch slots. A standalone predicate takes
// (program, data, offset, length) and owns all twelve scratch slots.
function indexedScan(
  arrayTypeIdx: number,
  stringDataTypeIdx: number,
  prepared: boolean,
  predicate: boolean,
): { body: X; locals: LocalDef[] } {
  const SDATA = predicate ? 1 : 3,
    SOFF = SDATA + 1,
    SLEN = SDATA + 2;
  const ALT_POS = predicate ? 4 : 12,
    ALT_INDEX = ALT_POS + 1,
    ALT_MATCH = ALT_POS + 2,
    ALT_BODY_LEN = ALT_POS + 3;
  const ALT_START = ALT_POS + 4,
    ALT_LEN = ALT_POS + 5,
    ALT_HASH = ALT_POS + 6,
    SUBJECT_HASH = ALT_POS + 7;
  const ALT_COUNT = ALT_POS + 8,
    ALT_META = ALT_POS + 9,
    BUCKET_BASE = ALT_POS + 10,
    BUCKETED = ALT_POS + 11;
  const subjectUnit = (stringData: number, index: X): X => [
    ...get(SDATA),
    ...add(get(SOFF), index),
    { op: "sequence.get_unsigned", type: stringData },
  ];

  function hashSubject(stringData: number): X {
    return [
      ...set(SUBJECT_HASH, c(REGEX_ALT_HASH_OFFSET)),
      ...set(ALT_INDEX, c(0)),
      ...block(
        "hashDone",
        loop("hashUnit", [
          ...brIf("hashDone", ge(get(ALT_INDEX), get(SLEN))),
          ...set(
            SUBJECT_HASH,
            mul(xor(get(SUBJECT_HASH), subjectUnit(stringData, get(ALT_INDEX))), c(REGEX_ALT_HASH_PRIME)),
          ),
          ...inc(ALT_INDEX),
          ...br("hashUnit"),
        ]),
      ),
      ...set(ALT_POS, c(0)),
    ];
  }

  function compareAlternative(words: number, stringData: number): X {
    const unit = indexedProgramWord(
      words,
      PROG,
      add(add(c(INDEXED_ALTERNATIVE_HEADER_WORDS), get(ALT_START)), get(ALT_INDEX)),
    );
    // The Boolean leaf has no captures or alternatives to resume on a hit.
    // Equal lengths dominate the loop. Count down to zero and return on
    // equality, or continue with the next candidate on the first mismatch.
    if (predicate)
      return [
        ...if_(eqz(get(ALT_LEN)), ret(c(1))),
        ...set(ALT_INDEX, get(ALT_LEN)),
        ...block("differentWord", [
          ...loop("wordUnit", [
            ...inc(ALT_INDEX, -1),
            ...brIf("differentWord", ne(unit, subjectUnit(stringData, get(ALT_INDEX)))),
            ...brIf("wordUnit", get(ALT_INDEX)),
          ]),
          ...ret(c(1)),
        ]),
      ];
    return [
      ...set(ALT_INDEX, c(0)),
      ...set(ALT_MATCH, c(1)),
      ...block(
        "comparisonDone",
        loop("compareUnit", [
          ...brIf("comparisonDone", ge(get(ALT_INDEX), get(ALT_LEN))),
          ...if_(ne(unit, subjectUnit(stringData, get(ALT_INDEX))), [
            ...set(ALT_MATCH, c(0)),
            ...set(ALT_INDEX, get(ALT_LEN)),
          ]),
          ...inc(ALT_INDEX),
          ...br("compareUnit"),
        ]),
      ),
    ];
  }

  function scanIndexedAlternatives(words: number, stringData: number, prepared: boolean): X {
    const word = (index: X): X => indexedProgramWord(words, PROG, index);
    const lengthMatches = eq(get(ALT_LEN), get(SLEN));
    const hashMatches = eq(get(ALT_HASH), get(SUBJECT_HASH));
    const loadHash = set(ALT_HASH, word(add(get(ALT_META), c(2))));
    const candidate = prepared
      ? sel(I32, get(BUCKETED), lengthMatches, [...loadHash, ...and(lengthMatches, hashMatches)])
      : [...loadHash, ...and(lengthMatches, hashMatches)];
    const advance = prepared
      ? if_(get(BUCKETED), set(ALT_POS, nextWordBucketAlternative(words, PROG, BUCKET_BASE, ALT_POS)), inc(ALT_POS))
      : inc(ALT_POS);
    // A missing bucket link becomes -1 and therefore also fails the unsigned bound.
    const exhausted = (prepared ? geU : ge)(get(ALT_POS), get(ALT_COUNT));
    return [
      ...block(
        "scanDone",
        loop("scanAlternative", [
          ...brIf("scanDone", exhausted),
          ...set(ALT_META, indexedRecord(get(ALT_BODY_LEN), get(ALT_POS))),
          ...set(ALT_START, word(get(ALT_META))),
          ...set(ALT_LEN, word(add(get(ALT_META), c(1)))),
          ...if_(candidate, [
            ...compareAlternative(words, stringData),
            ...(predicate ? [] : if_(get(ALT_MATCH), indexedMatch(words, prepared))),
          ]),
          ...advance,
          ...br("scanAlternative"),
        ]),
      ),
      ...ret(c(0)),
    ];
  }

  function selectIndexedCandidates(words: number, stringData: number, prepared: boolean): X {
    if (!prepared) return hashSubject(stringData);
    const first = firstWordBucketAlternative(words, stringData, {
      program: PROG,
      base: BUCKET_BASE,
      data: SDATA,
      offset: SOFF,
      length: SLEN,
    });
    return [
      ...set(BUCKET_BASE, indexedRecord(get(ALT_BODY_LEN), get(ALT_COUNT))),
      ...set(BUCKETED, ne(arrayLength(PROG), get(BUCKET_BASE))),
      ...if_(get(BUCKETED), set(ALT_POS, first), hashSubject(stringData)),
    ];
  }

  const word = (index: X): X => indexedProgramWord(arrayTypeIdx, PROG, index);
  const body: X = [
    ...set(ALT_BODY_LEN, word(c(1))),
    ...(predicate ? if_(gt(get(SLEN), get(ALT_BODY_LEN)), ret(c(0))) : []),
    ...set(ALT_COUNT, word(c(2))),
    ...selectIndexedCandidates(arrayTypeIdx, stringDataTypeIdx, prepared),
    ...scanIndexedAlternatives(arrayTypeIdx, stringDataTypeIdx, prepared),
  ];
  const names = ["altStart", "altLen", "altHash", "subjectHash", "altCount", "altMeta"];
  if (prepared) names.push("bucketBase", "bucketed");
  if (predicate) names.unshift("altPos", "altIndex", "altMatch", "altBodyLen");
  return { body, locals: names.map((name) => ({ name, type: I32 })) };
}

/** Internal only. Both callers authenticate the private program marker first. */
export function buildIndexedBooleanTest(words: number, stringData: number) {
  const { body, locals } = indexedScan(words, stringData, true, true);
  return { body: resolveLabels(body), locals };
}

/** Emit the indexed search extension. The default retains the direct compiler's original instruction stream. */
export function buildIndexedAnchoredLiteralAltSearch(
  arrayTypeIdx: number,
  stringDataTypeIdx: number,
  prepared = false,
  indexedTest?: FuncHandle,
): { body: NeutralInstr[]; locals: LocalDef[] } {
  const scan =
    indexedTest === undefined
      ? indexedScan(arrayTypeIdx, stringDataTypeIdx, prepared, false)
      : {
          locals: [],
          body: [
            ...if_(
              call(indexedTest, get(PROG), get(3), get(4), get(SEARCH_LENGTH)),
              indexedMatch(arrayTypeIdx, prepared),
            ),
            ...ret(c(0)),
          ],
        };
  const body = if_(
    hasIndexHeader(PROG),
    if_(hasIndexMarker(arrayTypeIdx, PROG), [
      // Non-multiline ^ can only match at zero, even when the caller uses sticky search.
      ...if_(gt(get(START), c(0)), ret(c(0))),
      ...scan.body,
    ]),
  );
  return { body: resolveLabels(body), locals: scan.locals };
}
