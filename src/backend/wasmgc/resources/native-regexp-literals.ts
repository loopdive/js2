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
import {
  REGEXP_I32_ARRAY_CHUNK,
  RE_FLAG_D,
  type NativeRegExpLiteralProgram,
} from "../../../runtime/contracts/regexp-bytecode.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";

const PROGRAM_FIELDS = ["prog", "class_table"] as const;
/** The array of a program field, by its words (#8584): equal arrays share one slot. */
const wordsGlobalKey = (key: string, program: NativeRegExpLiteralProgram, field: (typeof PROGRAM_FIELDS)[number]) =>
  `${key}:words:${(field === "prog" ? program.prog : program.classTable).join(",")}`;

/** (#8640) The constructor takes the number of a literal in this table, so its key says which literals, in order. */
const matcherKey = (key: string, programs: readonly NativeRegExpLiteralProgram[]) =>
  `${key}:matcher:${JSON.stringify(programs.map(({ originalSource, source, flags }) => [originalSource ?? source, flags]))}`;

/** One constructor for the whole table, and immutable slots for shared program arrays. */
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
      const slotKey = wordsGlobalKey(key, program, field);
      if (slots.has(slotKey)) continue;
      slots.add(slotKey);
      declarations.push({
        key: slotKey,
        role: ["regexp-literals", String(index), field],
        space: "global",
        name: `__regexp_${field}_${index}`,
        valueType: { kind: "ref", typeKey: wordsKey },
        mutable: false,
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
      (program) =>
        !Object.isFrozen(program) ||
        !Object.isFrozen(program.prog) ||
        !Object.isFrozen(program.classTable) ||
        program.prog.length > REGEXP_I32_ARRAY_CHUNK ||
        program.classTable.length > REGEXP_I32_ARRAY_CHUNK,
    )
  )
    throw new Error("native RegExp literal table requires supported constant arrays");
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
  const rows = selected.map((program) => ({
    program,
    prog: requireNativeDeclaredReservation(records, wordsGlobalKey(key, program, "prog"), "global"),
    class_table: requireNativeDeclaredReservation(records, wordsGlobalKey(key, program, "class_table"), "global"),
  }));

  const slots = new Map(
    rows.flatMap(({ program, prog, class_table }) => [
      [prog, program.prog] as const,
      [class_table, program.classTable] as const,
    ]),
  );

  function fill(emitSource: (source: string) => readonly NeutralInstr[]) {
    for (const [slot, values] of slots) tx.fillGlobal(slot, regExpI32ArrayInstrs(words.typeIndex, values));
    const body: NeutralInstr[] = [];
    for (const [index, row] of rows.entries()) {
      const arm: NeutralInstr[] = [];
      emitNativeRegExpCreation(carrier.typeIndex, row.program, {
        emit: (...instructions) => arm.push(...instructions),
        words: (field) => arm.push({ op: "global.get", index: tx.physicalIndex(row[field]) }),
        preparedFields: () => [
          ...regExpI32ArrayInstrs(words.typeIndex, row.program.captureNames ?? [0]),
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
    tx.fillFunction(matcher, { locals: [], body });
  }

  return Object.freeze({
    recipe,
    carrier,
    matcher,
    globals: Object.freeze([...slots.keys()]),
    /** (#8847) Whether a literal has the `d` flag. */
    hasIndices: selected.some(({ flags }) => (flags & RE_FLAG_D) !== 0),
    fill,
  });
}
