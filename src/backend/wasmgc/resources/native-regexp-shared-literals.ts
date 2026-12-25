// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9231) One RegExp object per literal for the questions js2 asks by itself, made on first use. */
import { createVectorBackingArrayType } from "../../../runtime/wasmgc/values/vector-grow-store.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";

/**
 * `create` makes the RegExp object, a `carrier`, of the literal with a number below `count`. As that numbering is the
 * program's, so are the objects made: a program on a library keeps its own beside the library's.
 */
export function reserveSharedRegExpLiterals(
  tx: PhysicalModuleReservations,
  key: string,
  { carrier, create }: { readonly carrier: TypeReservation; readonly create: FunctionReservation },
  count: number,
) {
  const regexp = { kind: "ref_null", typeIdx: carrier.typeIndex } as const;
  const array = tx.reserveType(key + ":array", createVectorBackingArrayType("__shared_regexps", regexp), "program");
  const objects = { kind: "ref_null", typeIdx: array.typeIndex } as const;
  const made = tx.reserveGlobal(`${key}:made:${create.key}`, "__shared_regexps", objects, true, "program");
  const signature = { params: [{ kind: "i32" }], results: [{ kind: "externref" }] } as const;
  const shared = tx.reserveFunction(`${key}:get:${create.key}`, "__realm_regexp_shared", signature, "program");

  function fill(): void {
    const index = tx.physicalIndex(made);
    const [literal, found] = [0, 1];
    const all: NeutralInstr[] = [{ op: "global.get", index }, { op: "object.non_null" }];
    const unless = (then: NeutralInstr[]): NeutralInstr[] => [
      { op: "object.is_null" },
      { op: "if", blockType: { kind: "empty" }, then },
    ];
    tx.fillGlobal(made, [{ op: "object.null", type: array.typeIndex }]);
    tx.fillFunction(shared, {
      locals: [{ name: "found", type: regexp }],
      body: [
        { op: "global.get", index },
        ...unless([
          { op: "i32.const", value: count },
          { op: "sequence.new_default", type: array.typeIndex },
          { op: "global.set", index },
        ]),
        ...all,
        { op: "local.get", index: literal },
        { op: "sequence.get", type: array.typeIndex },
        { op: "local.tee", index: found },
        ...unless([
          ...all,
          { op: "local.get", index: literal },
          { op: "local.get", index: literal },
          { op: "call", funcIdx: create.handle },
          { op: "value.to_object" },
          { op: "object.as", type: carrier.typeIndex },
          { op: "local.tee", index: found },
          { op: "sequence.set", type: array.typeIndex },
        ]),
        { op: "local.get", index: found },
        { op: "value.from_object" },
      ],
    });
  }
  return Object.freeze({ array, made, shared, fill });
}
