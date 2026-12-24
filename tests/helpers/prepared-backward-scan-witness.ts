// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { buildBackwardArrayScan } from "../../src/runtime/wasmgc/values/backward-array-scan-body.js";
import { BUILTIN_REALM_INITIALIZED } from "../../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { denseArraySlots } from "../../src/runtime/wasmgc/values/dense-array-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { NeutralInstr } from "../../src/wasm/model/neutral-instructions.js";
import { type Backend, constant, I32, nullable, run } from "./neutral-programs.js";

const ANY = { kind: "anyref" } as const;
const EXTERNAL = { kind: "externref" } as const;

/** The object whose own field the scan reads, the array in that field, and the second mask. */
export interface ScanCase {
  /** The field `bits` of each element: null is a missing or accessor field, a string any other value. */
  readonly elements: readonly (number | null | "text" | "hole")[];
  readonly mask?: number;
  readonly otherMask?: number | "text";
  /** The array is an ordinary one, whose elements lie in its table. */
  readonly sparse?: true;
  /** Holes behind the last element. */
  readonly holes?: number;
  readonly accessor?: true;
  readonly markedOwner?: true;
}

/** The place of the element the scan finds, counted from 1, and 0 where it finds none or declines. */
export function scanFinds(backend: Backend, scan: ScanCase): number {
  const exports = run(backend, (tx) => {
    const field = (name: string, type: typeof I32 | typeof ANY) => ({ name, type, mutable: false });
    const object = tx.reserveType("object", {
      kind: "struct",
      name: "Owner",
      final: false,
      superTypeIdx: -1,
      fields: [...["proto", "props", "count", "tombstones"].map((name) => field(name, I32)), field("flags", I32)],
    });
    const element = tx.reserveType("element", {
      kind: "struct",
      name: "Element",
      fields: [field("place", I32), field("bits", ANY)],
    });
    const entry = tx.reserveType("entry", {
      kind: "struct",
      name: "Entry",
      fields: [field("key", ANY), field("value", ANY), field("flags", I32)],
    });
    const elements = tx.reserveType("elements", { kind: "array", name: "Elements", element: EXTERNAL, mutable: true });
    const slots = { elementsTypeIdx: elements.typeIndex, entryTypeIdx: entry.typeIndex };
    if (object.object.kind !== "struct") throw new Error("the owner is a struct");
    const firstSlot = object.object.fields.length;
    const array = tx.reserveType("array", {
      kind: "struct",
      name: "Array",
      final: true,
      superTypeIdx: object.typeIndex,
      fields: [...object.object.fields, ...denseArraySlots(slots)],
    });
    const state = tx.reserveGlobal("state", "state", I32, false);
    const find = tx.reserveFunction("find", "find", {
      params: [{ kind: "ref", typeIdx: object.typeIndex }, EXTERNAL],
      results: [nullable(entry.typeIndex)],
    });
    const fieldRead = tx.reserveFunction("field", "field", { params: [EXTERNAL, EXTERNAL], results: [EXTERNAL] });
    const search = tx.reserveFunction("scan", "scan", {
      params: [EXTERNAL, EXTERNAL, EXTERNAL, I32, EXTERNAL],
      results: [EXTERNAL],
    });
    const main = tx.reserveFunction("run", "run", { params: [], results: [I32] });
    tx.freezeReservations();
    tx.defineExport("export:run", "run", main);
    tx.fillGlobal(state, [constant(BUILTIN_REALM_INITIALIZED)]);

    const box = (value: number): NeutralInstr[] => [constant(value), { op: "integer.box" }];
    const none: NeutralInstr = { op: "object.null", type: object.typeIndex };
    const other: NeutralInstr[] = [constant(0), none, { op: "record.new", type: element.typeIndex }];
    const carrier = (value: number | null | "text"): NeutralInstr[] =>
      value === null ? [none] : value === "text" ? other : box(value);
    const header = (flags: number) => [0, 0, 0, 0, flags].map(constant);
    const { length } = scan.elements;

    tx.fillFunction(find, {
      locals: [],
      body: [
        none,
        ...header(flags.arrayExotic),
        ...(scan.sparse
          ? [{ op: "object.null", type: elements.typeIndex } as const]
          : [
              ...scan.elements.flatMap((bits, index): NeutralInstr[] =>
                bits === "hole"
                  ? [{ op: "value.null" }]
                  : [
                      constant(index + 1),
                      ...carrier(bits),
                      { op: "record.new", type: element.typeIndex },
                      { op: "value.from_object" },
                    ],
              ),
              { op: "sequence.new_fixed", type: elements.typeIndex, length } as const,
            ]),
        constant(length),
        none,
        ...box(length + (scan.holes ?? 0)),
        constant(0),
        { op: "record.new", type: entry.typeIndex },
        { op: "object.null", type: elements.typeIndex },
        constant(0),
        { op: "record.new", type: array.typeIndex },
        constant(scan.accessor ? flags.accessor : 0),
        { op: "record.new", type: entry.typeIndex },
      ],
    });
    const read = (field: number): NeutralInstr[] => [
      { op: "value.to_object" },
      { op: "object.as", type: element.typeIndex },
      { op: "record.get", type: element.typeIndex, field },
    ];
    const whereNull = (then: NeutralInstr[]): NeutralInstr[] => [
      { op: "local.get", index: 0 },
      { op: "object.is_null" },
      { op: "if", blockType: { kind: "empty" }, then },
    ];
    tx.fillFunction(fieldRead, {
      locals: [],
      body: [
        ...whereNull([{ op: "value.null" }, { op: "return" }]),
        { op: "local.get", index: 0 },
        ...read(1),
        { op: "value.from_object" },
      ],
    });
    tx.fillFunction(
      search,
      buildBackwardArrayScan(
        {
          state: tx.physicalIndex(state),
          objectTypeIdx: object.typeIndex,
          entryTypeIdx: entry.typeIndex,
          findOrdinary: find.handle,
        },
        { arrayTypeIdx: array.typeIndex, ...slots, firstSlot },
        fieldRead.handle,
      ),
    );
    tx.fillFunction(main, {
      locals: [{ name: "found", type: EXTERNAL }],
      body: [
        ...header(scan.markedOwner ? flags.nonExtensible : 0),
        { op: "record.new", type: object.typeIndex },
        { op: "value.from_object" },
        { op: "value.null" },
        { op: "value.null" },
        constant(scan.mask ?? 8),
        ...carrier(scan.otherMask ?? null),
        { op: "value.from_object" },
        { op: "call", funcIdx: search.handle },
        { op: "local.set", index: 0 },
        ...whereNull([constant(0), { op: "return" }]),
        { op: "local.get", index: 0 },
        ...read(0),
      ],
    });
  });
  return exports.run!() as number;
}
