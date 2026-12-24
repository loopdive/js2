// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type {
  NativeResourceRecipe,
  NativeStringValueDeclaration,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import {
  declareNativeRegExpType,
  emitNativeRegExpCreation,
  regExpI32ArrayInstrs,
} from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import { REGEXP_I32_ARRAY_CHUNK, type NativeRegExpLiteralProgram } from "../../../runtime/contracts/regexp-bytecode.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";

const PROGRAM_FIELDS = ["prog", "class_table"] as const;
type ProgramField = (typeof PROGRAM_FIELDS)[number];

const wordsOf = (program: NativeRegExpLiteralProgram, field: ProgramField): readonly number[] =>
  field === "prog" ? program.prog : program.classTable;

/** (#8969) A constant expression holds one chunk, so a longer array is made by code, at its first read. */
const madeAtFirstRead = (values: readonly number[]): boolean => values.length > REGEXP_I32_ARRAY_CHUNK;

/** The array of a program field, by its words (#8584): equal arrays share one slot. */
const wordsGlobalKey = (key: string, values: readonly number[]) => `${key}:words:${values.join(",")}`;
/** (#8969) The function that makes a {@link madeAtFirstRead} array once and answers it. */
const wordsReaderKey = (key: string, values: readonly number[]) => `${wordsGlobalKey(key, values)}:reader`;

/** (#8640) The constructor takes the number of a literal in this table, so its key says which literals, in order. */
const matcherKey = (key: string, programs: readonly NativeRegExpLiteralProgram[]) =>
  `${key}:matcher:${JSON.stringify(programs.map(({ originalSource, source, flags }) => [originalSource ?? source, flags]))}`;

/** The matcher's local for a names table of more than one chunk; its parameter is the selector. */
const CAPTURE_NAMES_LOCAL = 1;

/** One constructor for the whole table, and a slot for each distinct program array. */
export function declareNativeRegExpLiteralResources(
  key: string,
  wordsKey: string,
  stringKey: string,
  programs: readonly NativeRegExpLiteralProgram[],
): NativeResourceRecipe {
  const carrierKey = key + ":carrier";
  const declarations: NativeStringValueDeclaration[] = [
    {
      key: carrierKey,
      role: ["regexp-literals", "carrier"],
      space: "type",
      shape: declareNativeRegExpType(wordsKey, stringKey),
    },
    {
      key: matcherKey(key, programs),
      role: ["regexp-literals", "matcher"],
      space: "function",
      name: "__regexp_create_matcher",
      signature: { params: [{ kind: "i32" }], results: [{ kind: "ref", typeKey: carrierKey }] },
    },
  ];
  const slots = new Set<string>();
  for (const [index, program] of programs.entries()) {
    for (const field of PROGRAM_FIELDS) {
      const values = wordsOf(program, field);
      const slotKey = wordsGlobalKey(key, values);
      if (slots.has(slotKey)) continue;
      slots.add(slotKey);
      const late = madeAtFirstRead(values);
      declarations.push({
        key: slotKey,
        role: ["regexp-literals", String(index), field],
        space: "global",
        name: `__regexp_${field}_${index}`,
        valueType: { kind: late ? "ref_null" : "ref", typeKey: wordsKey },
        mutable: late,
      });
      if (late)
        declarations.push({
          key: wordsReaderKey(key, values),
          role: ["regexp-literals", String(index), field, "reader"],
          space: "function",
          name: `__regexp_read_${field}_${index}`,
          signature: { params: [], results: [{ kind: "ref", typeKey: wordsKey }] },
        });
    }
  }
  return freezeNativeResourceRecipe({
    declarations,
    reservationSteps: declarations.map(({ key: resourceKey }) => ({
      phase: "resources",
      kind: "reserve",
      resourceKey,
    })),
  });
}

export function reserveNativeRegExpLiteralResources(
  tx: PhysicalModuleReservations,
  key: string,
  words: TypeReservation,
  anyString: TypeReservation,
  programs: readonly NativeRegExpLiteralProgram[],
) {
  const selected = Object.freeze([...programs]);
  if (
    selected.some(
      (program) => !Object.isFrozen(program) || !Object.isFrozen(program.prog) || !Object.isFrozen(program.classTable),
    )
  )
    throw new Error("native RegExp literal table requires frozen programs");
  const recipe = declareNativeRegExpLiteralResources(key, words.key, anyString.key, selected);
  const records = executeNativeResourceRecipe(
    tx,
    recipe,
    new Map([
      [words.key, words],
      [anyString.key, anyString],
    ]),
  );
  const carrier = requireNativeDeclaredReservation(records, key + ":carrier", "type");
  const matcher = requireNativeDeclaredReservation(records, matcherKey(key, selected), "function");
  const slotOf = (values: readonly number[]) => ({
    values,
    global: requireNativeDeclaredReservation(records, wordsGlobalKey(key, values), "global"),
    reader: madeAtFirstRead(values)
      ? requireNativeDeclaredReservation(records, wordsReaderKey(key, values), "function")
      : undefined,
  });
  const rows = selected.map((program) => ({
    program,
    prog: slotOf(program.prog),
    class_table: slotOf(program.classTable),
  }));
  const slots = new Map(rows.flatMap((row) => PROGRAM_FIELDS.map((field) => [row[field].global, row[field]] as const)));

  function fillSlot({ values, global, reader }: ReturnType<typeof slotOf>): void {
    if (!reader) {
      tx.fillGlobal(global, regExpI32ArrayInstrs(words.typeIndex, values));
      return;
    }
    tx.fillGlobal(global, [{ op: "object.null", type: words.typeIndex }]);
    const index = tx.physicalIndex(global);
    tx.fillFunction(reader, {
      locals: [{ name: "words", type: { kind: "ref_null", typeIdx: words.typeIndex } }],
      body: [
        { op: "global.get", index },
        { op: "object.is_null" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [...regExpI32ArrayInstrs(words.typeIndex, values, () => 0), { op: "global.set", index }],
          else: [],
        },
        { op: "global.get", index },
        { op: "object.non_null" },
      ],
    });
  }

  function fill(emitSource: (source: string) => readonly NeutralInstr[]) {
    for (const slot of slots.values()) fillSlot(slot);
    const body: NeutralInstr[] = [];
    for (const [index, row] of rows.entries()) {
      const arm: NeutralInstr[] = [];
      emitNativeRegExpCreation(carrier.typeIndex, row.program, {
        emit: (...instructions) => arm.push(...instructions),
        words: (field) => {
          const { global, reader } = row[field];
          arm.push(
            reader ? { op: "call", funcIdx: reader.handle } : { op: "global.get", index: tx.physicalIndex(global) },
          );
        },
        preparedFields: () => [
          ...regExpI32ArrayInstrs(words.typeIndex, row.program.captureNames ?? [0], () => CAPTURE_NAMES_LOCAL),
          ...emitSource(row.program.originalSource ?? row.program.source),
        ],
        source: () => {
          for (const instruction of emitSource(row.program.source)) arm.push(instruction);
          return true;
        },
      });
      arm.push({ op: "return" });
      body.push(
        { op: "local.get", index: 0 },
        { op: "i32.const", value: index },
        { op: "i32.eq" },
        { op: "if", blockType: { kind: "empty" }, then: arm, else: [] },
      );
    }
    body.push({ op: "unreachable" });
    const longNames = rows.some(({ program }) => madeAtFirstRead(program.captureNames ?? []));
    tx.fillFunction(matcher, {
      locals: longNames ? [{ name: "names", type: { kind: "ref_null", typeIdx: words.typeIndex } }] : [],
      body,
    });
  }

  return Object.freeze({
    recipe,
    carrier,
    matcher,
    slots: Object.freeze([...slots.values()].flatMap(({ global, reader }) => (reader ? [global, reader] : [global]))),
    fill,
  });
}
