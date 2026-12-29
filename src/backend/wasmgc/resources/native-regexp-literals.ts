// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mayNeedLinearSearch } from "../../../runtime/contracts/regexp-step-bound.js";
import type {
  NativeResourceRecipe,
  NativeStringValueDeclaration,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import {
  declareNativeRegExpType,
  emitNativeRegExpCreation,
  regExpI32ArrayInstrs,
} from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import { madeOnceBody } from "../../../runtime/wasmgc/values/made-once-body.js";
import {
  literalPattern,
  REGEX_DIRECT_MARKER,
  REGEXP_I32_ARRAY_CHUNK,
  type NativeRegExpLiteralProgram,
} from "../../../runtime/contracts/regexp-bytecode.js";
import { directPatternSteps } from "../../../runtime/wasmgc/values/regexp-direct/program-flow.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";

/** (#8969) A constant expression holds one chunk of words, so a longer table is made by code, at its first read. */
const isLong = (words: readonly number[]): boolean => words.length > REGEXP_I32_ARRAY_CHUNK;

/** The tables of `program` that have a slot. A short names table is written where the literal is created. */
function slottedTables({ prog, classTable, captureNames }: NativeRegExpLiteralProgram) {
  return [
    ["prog", prog],
    ["class_table", classTable],
    ...(captureNames && isLong(captureNames) ? [["names", captureNames] as const] : []),
  ] as const;
}

/** The slot of a table, by its words (#8584): equal tables share one. */
const slotKey = (key: string, words: readonly number[]) => `${key}:words:${words.join(",")}`;
/** (#8969) The function that answers a long table's slot. */
const readerKey = (slot: string) => `${slot}:reader`;

/**
 * (#8988) What a literal's carrier holds: a program with a function of its own only names it and needs no classes, unless
 * the linear search may have to go on with the program itself (`dispatch-body.ts`).
 */
function storedProgram(program: NativeRegExpLiteralProgram, index: number): NativeRegExpLiteralProgram {
  if (!directPatternSteps(program)) return program;
  const named = [REGEX_DIRECT_MARKER, index];
  return mayNeedLinearSearch(program)
    ? { ...program, prog: [...named, ...program.prog] }
    : { ...program, prog: named, classTable: [0] };
}

/**
 * A chain of conditional returns lets wasm-opt build every preceding matcher as a br_if
 * operand. Branch before constructing the selected matcher. Limit block nesting for large
 * literal tables; the default continues at the next group or traps past the last one.
 */
function literalDispatch(arms: readonly NeutralInstr[][]): NeutralInstr[] {
  const width = 64;
  const empty = { kind: "empty" } as const;
  const body: NeutralInstr[] = [];
  for (let first = 0; first < arms.length; first += width) {
    const group = arms.slice(first, first + width);
    let select: NeutralInstr[] = [{ op: "local.get", index: 0 }];
    if (first) select.push({ op: "i32.const", value: first }, { op: "i32.sub" });
    select.push({ op: "br_table", targets: group.map((_, i) => i), defaultDepth: group.length });
    for (const arm of group) select = [{ op: "block", blockType: empty, body: select }, ...arm, { op: "return" }];
    body.push({ op: "block", blockType: empty, body: select });
  }
  body.push({ op: "unreachable" });
  return body;
}

/** (#8640) The constructor takes the number of a literal in this table, so its key says which literals, in order. */
const matcherKey = (key: string, programs: readonly NativeRegExpLiteralProgram[]) =>
  `${key}:matcher:${JSON.stringify(programs.map(literalPattern))}`;

/** One constructor for the whole table, and a slot for each distinct table. */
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
      owner: "program",
      space: "function",
      name: "__regexp_create_matcher",
      signature: { params: [{ kind: "i32" }], results: [{ kind: "ref", typeKey: carrierKey }] },
    },
  ];
  const slots = new Set<string>();
  for (const [index, program] of programs.map(storedProgram).entries()) {
    for (const [table, words] of slottedTables(program)) {
      const slot = slotKey(key, words);
      if (slots.has(slot)) continue;
      slots.add(slot);
      const long = isLong(words);
      declarations.push({
        key: slot,
        role: ["regexp-literals", String(index), table],
        owner: "program",
        space: "global",
        name: `__regexp_${table}_${index}`,
        valueType: { kind: long ? "ref_null" : "ref", typeKey: wordsKey },
        mutable: long,
      });
      if (long)
        declarations.push({
          key: readerKey(slot),
          role: ["regexp-literals", String(index), table, "reader"],
          owner: "program",
          space: "function",
          name: `__regexp_read_${table}_${index}`,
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
  const stored = selected.map(storedProgram);
  const slots = new Map(
    stored.flatMap(slottedTables).map(([, table]) => {
      const slot = slotKey(key, table);
      const global = requireNativeDeclaredReservation(records, slot, "global");
      const reader = isLong(table) ? requireNativeDeclaredReservation(records, readerKey(slot), "function") : undefined;
      return [slot, { table, global, reader }] as const;
    }),
  );

  const readTable = (table: readonly number[]): NeutralInstr => {
    const { global, reader } = slots.get(slotKey(key, table))!;
    return reader ? { op: "call", funcIdx: reader.handle } : { op: "global.get", index: tx.physicalIndex(global) };
  };

  function fillSlots(): void {
    const local = { name: "words", type: { kind: "ref", typeIdx: words.typeIndex } } as const;
    for (const { table, global, reader } of slots.values()) {
      const make = regExpI32ArrayInstrs(words.typeIndex, table, () => 0);
      tx.fillGlobal(global, reader ? [{ op: "object.null", type: words.typeIndex }] : make);
      if (reader) tx.fillFunction(reader, madeOnceBody(tx.physicalIndex(global), [local], make));
    }
  }

  function fill(emitSource: (source: string) => readonly NeutralInstr[]) {
    fillSlots();
    const arms = stored.map((program) => {
      const names = program.captureNames ?? [0];
      const arm: NeutralInstr[] = [];
      emitNativeRegExpCreation(carrier.typeIndex, program, {
        emit: (...instructions) => arm.push(...instructions),
        words: (field) => arm.push(readTable(field === "prog" ? program.prog : program.classTable)),
        preparedFields: () => [
          ...(isLong(names) ? [readTable(names)] : regExpI32ArrayInstrs(words.typeIndex, names)),
          ...emitSource(program.originalSource ?? program.source),
        ],
        source: () => {
          for (const instruction of emitSource(program.source)) arm.push(instruction);
          return true;
        },
      });
      return arm;
    });
    tx.fillFunction(matcher, { locals: [], body: literalDispatch(arms) });
  }

  return Object.freeze({
    recipe,
    carrier,
    matcher,
    programs: selected,
    slots: Object.freeze([...slots.values()].flatMap(({ global, reader }) => (reader ? [global, reader] : [global]))),
    fill,
  });
}
