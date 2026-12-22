// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const br = (depth: number): PlainInstr => ({ op: "br", depth });
const brIf = (depth: number): PlainInstr => ({ op: "br_if", depth });
const empty = { kind: "empty" } as const;

export interface TriviaCursor {
  readonly cursor: number;
  readonly length: number;
  readonly input: number;
  readonly dataType: number;
  readonly offset: number;
  readonly character: number;
  readonly lookahead: number;
  readonly commentEnd: number;
}

export interface TriviaGuards {
  readonly locations: readonly NeutralInstr[];
  readonly callback: readonly NeutralInstr[];
  readonly line: readonly NeutralInstr[];
  readonly block: readonly NeutralInstr[];
  readonly locationsChecked: number;
  readonly callbackChecked: number;
  readonly lineChecked: number;
  readonly blockChecked: number;
}

interface TriviaOptionOperands {
  readonly receiver: number;
  readonly options: number;
  readonly property: number;
  readonly raw: number;
  readonly objectType: number;
  readonly entryType: number;
  readonly boxedBoolean: number;
  readonly find: (base: number, key: number) => NeutralInstr[];
  readonly checkDescriptor: (local: number) => NeutralInstr[];
}

export function buildTriviaOptionGuards(d: TriviaOptionOperands): Pick<TriviaGuards, "locations" | "callback"> {
  const optionValue = (key: number): NeutralInstr[] => [
    ...d.find(d.receiver, 3),
    set(d.property),
    ...d.checkDescriptor(d.property),
    get(d.property),
    { op: "record.get", type: d.entryType, field: PROP_ENTRY_FIELD.value },
    tee(d.raw),
    { op: "object.is", type: d.objectType },
    { op: "i32.eqz" },
    brIf(0),
    get(d.raw),
    { op: "object.as", type: d.objectType },
    tee(d.options),
    { op: "record.get", type: d.objectType, field: OBJECT_FIELD.flags },
    brIf(0),
    ...d.find(d.options, key),
    set(d.property),
    ...d.checkDescriptor(d.property),
    get(d.property),
    { op: "record.get", type: d.entryType, field: PROP_ENTRY_FIELD.value },
  ];
  return {
    locations: [
      ...optionValue(4),
      tee(d.raw),
      { op: "object.is", type: d.boxedBoolean },
      { op: "i32.eqz" },
      brIf(0),
      get(d.raw),
      { op: "object.as", type: d.boxedBoolean },
      { op: "record.get", type: d.boxedBoolean, field: 0 },
      brIf(0),
    ],
    callback: [...optionValue(5), { op: "object.is_null" }, { op: "i32.eqz" }, brIf(0)],
  };
}

/** All probes are effect-free. A miss leaves the cursor at the first unhandled source iteration. */
function checkedOnce(done: number, tests: readonly NeutralInstr[], exit: number): NeutralInstr[] {
  return [
    get(done),
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: empty,
      then: [
        {
          op: "block",
          blockType: empty,
          body: [{ op: "block", blockType: empty, body: [...tests, br(1)] }, br(exit + 2)],
        },
        n(1),
        set(done),
      ],
    },
  ];
}

const eq = (local: number, value: number): NeutralInstr[] => [get(local), n(value), { op: "i32.eq" }];
function newline(local: number): NeutralInstr[] {
  return [
    ...eq(local, 10),
    ...eq(local, 13),
    { op: "i32.or" },
    ...eq(local, 8232),
    ...eq(local, 8233),
    { op: "i32.or" },
    { op: "i32.or" },
  ];
}

const plus = (local: number, count: number): NeutralInstr[] => [get(local), n(count), { op: "i32.add" }];
const step = (local: number, count: number): NeutralInstr[] => [...plus(local, count), set(local)];
const at = (data: TriviaCursor, local: number, offset = 0): NeutralInstr[] => [
  get(data.input),
  get(data.offset),
  ...(offset ? plus(local, offset) : [get(local)]),
  { op: "i32.add" },
  { op: "sequence.get_unsigned", type: data.dataType },
];

function lineCommentScan(cursor: TriviaCursor): NeutralInstr[] {
  const { commentEnd, lookahead, length } = cursor;
  return [
    {
      op: "block",
      blockType: empty,
      body: [
        {
          op: "loop",
          blockType: empty,
          body: [
            get(commentEnd),
            get(length),
            { op: "i32.ge_u" },
            brIf(1),
            ...at(cursor, commentEnd),
            set(lookahead),
            ...newline(lookahead),
            brIf(1),
            ...step(commentEnd, 1),
            br(0),
          ],
        },
      ],
    },
    get(commentEnd),
    set(cursor.cursor),
  ];
}

function blockCommentScan(cursor: TriviaCursor): NeutralInstr {
  const { commentEnd, length } = cursor;
  return {
    op: "loop",
    blockType: empty,
    body: [
      // An unterminated comment remains entirely with the original error path.
      ...plus(commentEnd, 1),
      get(length),
      { op: "i32.ge_u" },
      brIf(3),
      ...at(cursor, commentEnd),
      n(42),
      { op: "i32.eq" },
      {
        op: "if",
        blockType: empty,
        then: [
          ...at(cursor, commentEnd, 1),
          n(47),
          { op: "i32.eq" },
          { op: "if", blockType: empty, then: [...plus(commentEnd, 2), set(cursor.cursor), br(4)] },
        ],
      },
      ...step(commentEnd, 1),
      br(0),
    ],
  };
}

/** Consume run members, or leave ordinary ASCII selection and original-loop continuation in charge. */
export function buildTriviaStep(c: TriviaCursor, proof: TriviaGuards): NeutralInstr[] {
  const { cursor, length, character, lookahead, commentEnd } = c;
  const locationsOff = checkedOnce(proof.locationsChecked, proof.locations, 2);
  return [
    ...eq(character, 160),
    { op: "if", blockType: empty, then: [...step(cursor, 1), br(1)] },
    ...newline(character),
    {
      op: "if",
      blockType: empty,
      then: [
        ...locationsOff,
        ...eq(character, 13),
        {
          op: "if",
          blockType: empty,
          then: [
            ...plus(cursor, 1),
            get(length),
            { op: "i32.lt_u" },
            {
              op: "if",
              blockType: empty,
              then: [
                ...at(c, cursor, 1),
                n(10),
                { op: "i32.eq" },
                { op: "if", blockType: empty, then: step(cursor, 1) },
              ],
            },
          ],
        },
        ...step(cursor, 1),
        br(1),
      ],
    },
    ...eq(character, 47),
    {
      op: "if",
      blockType: empty,
      then: [
        ...plus(cursor, 1),
        get(length),
        { op: "i32.ge_u" },
        brIf(2),
        ...at(c, cursor, 1),
        set(lookahead),
        ...eq(lookahead, 47),
        ...eq(lookahead, 42),
        { op: "i32.or" },
        { op: "i32.eqz" },
        brIf(2),
        ...checkedOnce(proof.callbackChecked, proof.callback, 2),
        ...plus(cursor, 2),
        set(commentEnd),
        ...eq(lookahead, 47),
        {
          op: "if",
          blockType: empty,
          then: [...checkedOnce(proof.lineChecked, proof.line, 3), ...lineCommentScan(c), br(2)],
        },
        ...locationsOff,
        ...checkedOnce(proof.blockChecked, proof.block, 2),
        blockCommentScan(c),
        br(2),
      ],
    },
  ];
}
