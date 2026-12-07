// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Indexed representation for runtime-built, no-flags
 * `^(?:literal|literal|...)$` programs.
 *
 * The dynamic compiler stores the literal source body plus one
 * `(start,length,FNV)` record per alternative. The search helper hashes the
 * subject once, then uses length/hash as a rejection filter before an
 * authoritative UTF-16 comparison. Hash collisions therefore cannot change
 * RegExp semantics.
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER } from "../../contracts/regexp-bytecode.js";

export const REGEX_ALT_HASH_OFFSET = 0x811c9dc5 | 0;
export const REGEX_ALT_HASH_PRIME = 0x01000193;
const I32: ValType = { kind: "i32" };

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
): Instr[] {
  function programCell(index: Instr[], value: Instr[]): Instr[] {
    return [{ op: "local.get", index: slots.program }, ...index, ...value, { op: "array.set", typeIdx: arrayTypeIdx }];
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
    { op: "i32.const", value: 3 },
    { op: "i32.mul" },
    { op: "i32.add" },
    { op: "i32.const", value: 3 },
    { op: "i32.add" },
    { op: "array.new_default", typeIdx: arrayTypeIdx },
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
              [{ op: "i32.const", value: 3 }, { op: "local.get", index: slots.cursor }, { op: "i32.add" }],
              [
                { op: "local.get", index: slots.data },
                { op: "local.get", index: slots.offset },
                { op: "local.get", index: slots.start },
                { op: "i32.add" },
                { op: "local.get", index: slots.cursor },
                { op: "i32.add" },
                { op: "array.get_u", typeIdx: stringDataTypeIdx },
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
                { op: "i32.const", value: 3 },
                { op: "local.get", index: slots.cursor },
                { op: "i32.add" },
                { op: "array.get", typeIdx: arrayTypeIdx },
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
                { op: "i32.const", value: 3 },
                { op: "local.get", index: slots.length },
                { op: "i32.add" },
                { op: "local.get", index: slots.ordinal },
                { op: "i32.const", value: 3 },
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
  ];
}

/**
 * Emit the search-time indexed matcher and its private locals. Indices 16–21
 * immediately follow the parameters and own locals of `__regex_search`
 * (`buildRegExpSearchBody`, which splices this in as `indexedLiteralAlt`).
 */
export function buildIndexedAnchoredLiteralAltSearch(
  arrayTypeIdx: number,
  stringDataTypeIdx: number,
): { body: Instr[]; locals: LocalDef[] } {
  const PROG = 0;
  const SDATA = 3;
  const SOFF = 4;
  const SLEN = 5;
  const START = 6;
  const CAPS = 8;
  const ALT_POS = 12;
  const ALT_INDEX = 13;
  const ALT_MATCH = 14;
  const ALT_BODY_LEN = 15;
  const ALT_START = 16;
  const ALT_LEN = 17;
  const ALT_HASH = 18;
  const SUBJECT_HASH = 19;
  const ALT_COUNT = 20;
  const ALT_META = 21;

  const body: Instr[] = [
    // [marker, rawBodyLen, altCount, ...rawBody,
    //  start0, len0, hash0, start1, len1, hash1, ...]
    { op: "local.get", index: PROG },
    { op: "array.len" },
    { op: "i32.const", value: 3 },
    { op: "i32.ge_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: PROG },
        { op: "i32.const", value: 0 },
        { op: "array.get", typeIdx: arrayTypeIdx },
        { op: "i32.const", value: REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            // A non-multiline ^ can only match at index zero. Negative starts
            // are ToLength-clamped to zero by the ordinary path.
            { op: "local.get", index: START },
            { op: "i32.const", value: 0 },
            { op: "i32.gt_s" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [{ op: "i32.const", value: 0 }, { op: "return" }],
            },
            { op: "local.get", index: PROG },
            { op: "i32.const", value: 1 },
            { op: "array.get", typeIdx: arrayTypeIdx },
            { op: "local.set", index: ALT_BODY_LEN },
            { op: "local.get", index: PROG },
            { op: "i32.const", value: 2 },
            { op: "array.get", typeIdx: arrayTypeIdx },
            { op: "local.set", index: ALT_COUNT },
            // Hash the subject once, over its UTF-16 code units.
            { op: "i32.const", value: REGEX_ALT_HASH_OFFSET },
            { op: "local.set", index: SUBJECT_HASH },
            { op: "i32.const", value: 0 },
            { op: "local.set", index: ALT_INDEX },
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "local.get", index: ALT_INDEX },
                    { op: "local.get", index: SLEN },
                    { op: "i32.ge_s" },
                    { op: "br_if", depth: 1 },
                    { op: "local.get", index: SUBJECT_HASH },
                    { op: "local.get", index: SDATA },
                    { op: "local.get", index: SOFF },
                    { op: "local.get", index: ALT_INDEX },
                    { op: "i32.add" },
                    { op: "array.get_u", typeIdx: stringDataTypeIdx },
                    { op: "i32.xor" },
                    { op: "i32.const", value: REGEX_ALT_HASH_PRIME },
                    { op: "i32.mul" },
                    { op: "local.set", index: SUBJECT_HASH },
                    { op: "local.get", index: ALT_INDEX },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: ALT_INDEX },
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            { op: "i32.const", value: 0 },
            { op: "local.set", index: ALT_POS },
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "local.get", index: ALT_POS },
                    { op: "local.get", index: ALT_COUNT },
                    { op: "i32.ge_s" },
                    { op: "br_if", depth: 1 },
                    // meta = 3 + rawBodyLen + 3 * alternativeIndex
                    { op: "i32.const", value: 3 },
                    { op: "local.get", index: ALT_BODY_LEN },
                    { op: "i32.add" },
                    { op: "local.get", index: ALT_POS },
                    { op: "i32.const", value: 3 },
                    { op: "i32.mul" },
                    { op: "i32.add" },
                    { op: "local.set", index: ALT_META },
                    { op: "local.get", index: PROG },
                    { op: "local.get", index: ALT_META },
                    { op: "array.get", typeIdx: arrayTypeIdx },
                    { op: "local.set", index: ALT_START },
                    { op: "local.get", index: PROG },
                    { op: "local.get", index: ALT_META },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "array.get", typeIdx: arrayTypeIdx },
                    { op: "local.set", index: ALT_LEN },
                    { op: "local.get", index: PROG },
                    { op: "local.get", index: ALT_META },
                    { op: "i32.const", value: 2 },
                    { op: "i32.add" },
                    { op: "array.get", typeIdx: arrayTypeIdx },
                    { op: "local.set", index: ALT_HASH },
                    { op: "local.get", index: ALT_LEN },
                    { op: "local.get", index: SLEN },
                    { op: "i32.eq" },
                    { op: "local.get", index: ALT_HASH },
                    { op: "local.get", index: SUBJECT_HASH },
                    { op: "i32.eq" },
                    { op: "i32.and" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [
                        { op: "i32.const", value: 0 },
                        { op: "local.set", index: ALT_INDEX },
                        { op: "i32.const", value: 1 },
                        { op: "local.set", index: ALT_MATCH },
                        {
                          op: "block",
                          blockType: { kind: "empty" },
                          body: [
                            {
                              op: "loop",
                              blockType: { kind: "empty" },
                              body: [
                                { op: "local.get", index: ALT_INDEX },
                                { op: "local.get", index: ALT_LEN },
                                { op: "i32.ge_s" },
                                { op: "br_if", depth: 1 },
                                { op: "local.get", index: PROG },
                                { op: "i32.const", value: 3 },
                                { op: "local.get", index: ALT_START },
                                { op: "i32.add" },
                                { op: "local.get", index: ALT_INDEX },
                                { op: "i32.add" },
                                { op: "array.get", typeIdx: arrayTypeIdx },
                                { op: "local.get", index: SDATA },
                                { op: "local.get", index: SOFF },
                                { op: "local.get", index: ALT_INDEX },
                                { op: "i32.add" },
                                { op: "array.get_u", typeIdx: stringDataTypeIdx },
                                { op: "i32.ne" },
                                {
                                  op: "if",
                                  blockType: { kind: "empty" },
                                  then: [
                                    { op: "i32.const", value: 0 },
                                    { op: "local.set", index: ALT_MATCH },
                                    { op: "local.get", index: ALT_LEN },
                                    { op: "local.set", index: ALT_INDEX },
                                  ],
                                },
                                { op: "local.get", index: ALT_INDEX },
                                { op: "i32.const", value: 1 },
                                { op: "i32.add" },
                                { op: "local.set", index: ALT_INDEX },
                                { op: "br", depth: 0 },
                              ],
                            },
                          ],
                        },
                        { op: "local.get", index: ALT_MATCH },
                        {
                          op: "if",
                          blockType: { kind: "empty" },
                          then: [
                            { op: "local.get", index: CAPS },
                            { op: "i32.const", value: 0 },
                            { op: "i32.const", value: 0 },
                            { op: "array.set", typeIdx: arrayTypeIdx },
                            { op: "local.get", index: CAPS },
                            { op: "i32.const", value: 1 },
                            { op: "local.get", index: SLEN },
                            { op: "array.set", typeIdx: arrayTypeIdx },
                            { op: "i32.const", value: 1 },
                            { op: "return" },
                          ],
                        },
                      ],
                    },
                    { op: "local.get", index: ALT_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: ALT_POS },
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            { op: "i32.const", value: 0 },
            { op: "return" },
          ],
        },
      ],
    },
  ];

  return {
    body,
    locals: [
      { name: "altStart", type: I32 },
      { name: "altLen", type: I32 },
      { name: "altHash", type: I32 },
      { name: "subjectHash", type: I32 },
      { name: "altCount", type: I32 },
      { name: "altMeta", type: I32 },
    ],
  };
}
