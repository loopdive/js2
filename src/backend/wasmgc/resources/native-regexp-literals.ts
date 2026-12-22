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

const programKey = (key: string, index: number, field: "prog" | "class_table") => `${key}:${index}:${field}`;

/** One constructor for the whole table, and immutable slots for shared program arrays. */
export function declareNativeRegExpLiteralResources(
  key: string,
  wordsKey: string,
  stringKey: string,
  count: number,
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
      key: key + ":matcher",
      role: ["regexp-literals", "matcher"],
      space: "function",
      name: "__regexp_create_matcher",
      signature: { params: [{ kind: "i32" }], results: [{ kind: "ref", typeKey: carrierKey }] },
    },
  ];
  for (let index = 0; index < count; index++) {
    for (const field of ["prog", "class_table"] as const) {
      declarations.push({
        key: programKey(key, index, field),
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
  const recipe = declareNativeRegExpLiteralResources(key, words.key, anyString.key, selected.length);
  const records = executeNativeResourceRecipe(
    tx,
    recipe,
    new Map([
      [words.key, words],
      [anyString.key, anyString],
    ]),
  );
  const carrier = requireNativeDeclaredReservation(records, key + ":carrier", "type");
  const matcher = requireNativeDeclaredReservation(records, key + ":matcher", "function");
  const rows = selected.map((program, index) => ({
    program,
    prog: requireNativeDeclaredReservation(records, programKey(key, index, "prog"), "global"),
    class_table: requireNativeDeclaredReservation(records, programKey(key, index, "class_table"), "global"),
  }));

  function fill(emitSource: (source: string) => readonly NeutralInstr[]) {
    const body: NeutralInstr[] = [];
    for (const [index, row] of rows.entries()) {
      tx.fillGlobal(row.prog, regExpI32ArrayInstrs(words.typeIndex, row.program.prog));
      tx.fillGlobal(row.class_table, regExpI32ArrayInstrs(words.typeIndex, row.program.classTable));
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
    globals: Object.freeze(rows.flatMap(({ prog, class_table }) => [prog, class_table])),
    fill,
  });
}
