// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Existing $PropEntry/$Object encoding; these bits are not descriptor presence bits. */
export const ORDINARY_OBJECT_READ_ENCODING = Object.freeze({ accessor: 0x08, tombstone: 0x80, nullPrototype: 0x80 });
/** The public Get/Has join must resolve NeedsImplicitPrototype with its actual companion owner. */
export const ORDINARY_OBJECT_READ_STATUS = Object.freeze({ absent: 0, present: 1, needsImplicitPrototype: 2 });

export interface OrdinaryObjectLookupBindings {
  readonly objectTypeIdx: TypeHandle;
  readonly propEntryTypeIdx: TypeHandle;
  readonly findOwnIdx: FuncHandle;
}

/**
 * (ref Object, canonical PropertyKey) -> (status, nullable entry).
 * The key is already String or Symbol. This function does not perform ToPropertyKey.
 * Per-call locals preserve presence across reentrant getters in the separate Get body.
 */
export function buildOrdinaryObjectLookupDefinition(d: OrdinaryObjectLookupBindings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  return {
    locals: [
      { name: "cursor", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.propEntryTypeIdx } },
      { name: "next", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
    ],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.set", index: 2 },
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          { op: "local.get", index: 2 },
          { op: "object.non_null" },
          { op: "local.get", index: 1 },
          { op: "call", funcIdx: d.findOwnIdx },
          { op: "local.tee", index: 3 },
          { op: "object.is_null" },
          { op: "i32.eqz" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "i32.const", value: ORDINARY_OBJECT_READ_STATUS.present },
              { op: "local.get", index: 3 },
              { op: "return" },
            ],
          },
          { op: "local.get", index: 2 },
          { op: "object.non_null" },
          { op: "record.get", type: d.objectTypeIdx, field: 0 },
          { op: "local.tee", index: 4 },
          { op: "object.is_null" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              // Only the final actual prototype node decides whether its null
              // link represents explicit null or the omitted implicit terminal.
              { op: "local.get", index: 2 },
              { op: "object.non_null" },
              { op: "record.get", type: d.objectTypeIdx, field: 4 },
              { op: "i32.const", value: ORDINARY_OBJECT_READ_ENCODING.nullPrototype },
              { op: "i32.and" },
              {
                op: "if",
                blockType: { kind: "val", type: { kind: "i32" } },
                then: [{ op: "i32.const", value: ORDINARY_OBJECT_READ_STATUS.absent }],
                else: [{ op: "i32.const", value: ORDINARY_OBJECT_READ_STATUS.needsImplicitPrototype }],
              },
              { op: "object.null", type: d.propEntryTypeIdx },
              { op: "return" },
            ],
          },
          { op: "local.get", index: 4 },
          { op: "local.set", index: 2 },
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}

/** Has never reads the value slot and never invokes a getter. */
export function buildOrdinaryObjectHasDefinition(lookupIdx: FuncHandle): { locals: LocalDef[]; body: NeutralInstr[] } {
  return {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: lookupIdx },
      { op: "drop" }, // nullable entry; the status remains on the stack
    ],
  };
}
