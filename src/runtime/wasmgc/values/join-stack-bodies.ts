// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9141) The stack of the joins that are running, which keeps an array that contains itself from being joined without
 * end: engines answer the empty string for an object whose join already runs, which ECMA-262 does not describe (V8:
 * `CycleProtectedArrayJoin`). The stack is a linked list of frames in one global, the innermost join first, and null
 * while nothing joins. `enter` pushes, `leave` pops; the caller also leaves where the join throws. A Wasm trap runs no
 * handler, so the frames of the joins it cuts off stay.
 */
import type { GlobalHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { SelfReferentialStructDefinition } from "../../../wasm/physical/module-reservations.js";
import { i32Const, ifEmpty, localGet, localSet, whileLoopInstrs } from "./emit-idioms.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

const OBJECT_FIELD = 0;
const OUTER_FIELD = 1;
/** A running join: the object it joins, and the join it runs in. */
export const JOIN_FRAME: SelfReferentialStructDefinition = {
  name: "$JoinFrame",
  fields: [
    { name: "object", type: { kind: "eqref" }, mutable: false },
    { name: "outer", type: { kind: "ref_null", self: true }, mutable: false },
  ],
};

export interface JoinStack {
  readonly frame: TypeHandle;
  readonly head: GlobalHandle;
}

/** `(externref) -> i32`: 0 where the object param 0 is being joined, else 1 with its frame pushed. */
export function buildJoinEnterDefinition({ frame, head }: JoinStack): Definition {
  const OBJECT = 1;
  const CURSOR = 2;
  const running: NeutralInstr[] = [
    localGet(CURSOR),
    { op: "object.is_null" },
    { op: "br_if", depth: 1 },
    localGet(CURSOR),
    { op: "record.get", type: frame, field: OBJECT_FIELD },
    localGet(OBJECT),
    { op: "object.same" },
    ifEmpty([i32Const(0), { op: "return" }]),
    localGet(CURSOR),
    { op: "record.get", type: frame, field: OUTER_FIELD },
    localSet(CURSOR),
  ];
  return {
    locals: [
      { name: "object", type: { kind: "eqref" } },
      { name: "cursor", type: { kind: "ref_null", typeIdx: frame } },
    ],
    body: [
      localGet(0),
      { op: "value.to_object" },
      { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
      localSet(OBJECT),
      { op: "global.get", index: head },
      localSet(CURSOR),
      ...whileLoopInstrs(running),
      localGet(OBJECT),
      { op: "global.get", index: head },
      { op: "record.new", type: frame },
      { op: "global.set", index: head },
      i32Const(1),
    ],
  };
}

/** `() -> ()`: the innermost join is over. */
export function buildJoinLeaveDefinition({ frame, head }: JoinStack): Definition {
  return {
    locals: [],
    body: [
      { op: "global.get", index: head },
      { op: "record.get", type: frame, field: OUTER_FIELD },
      { op: "global.set", index: head },
    ],
  };
}
