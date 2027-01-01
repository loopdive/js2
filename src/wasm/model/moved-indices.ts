// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10172) The indices that a neutral instruction names, for code that goes to another module.

import type { BlockType, TryTableCatch, ValType } from "./instructions.js";
import { replaceChildren } from "./instruction-walk.js";
import type { NeutralInstr, RecordFactory } from "./neutral-instructions.js";

export type IndexKind = "type" | "function" | "global" | "tag";
/** An index in the other module. A type below zero is none that a module declares: it has to stay. */
export type MoveNeutralIndex = (kind: IndexKind, index: number) => number;

type FieldsOf<I> = I extends unknown ? Exclude<keyof I & string, "op"> : never;

/** What each field of an instruction holds an index of. A new field has to be named here. */
const INDEX_OF: Readonly<Record<FieldsOf<NeutralInstr>, IndexKind | undefined>> = {
  type: "type",
  typeIdx: "type",
  to: "type",
  from: "type",
  funcIdx: "function",
  function: "function",
  tagIdx: "tag",
  // `movedInstruction` looks at these itself. An `index` is of a local, too.
  index: undefined,
  blockType: undefined,
  catches: undefined,
  sourceClosure: undefined,
  factory: undefined,
  methodTag: undefined,
  // Code of its own.
  body: undefined,
  then: undefined,
  else: undefined,
  align: undefined,
  bytes: undefined,
  callTargetProfile: undefined,
  defaultDepth: undefined,
  depth: undefined,
  direction: undefined,
  field: undefined,
  inBounds: undefined,
  maskedIndex: undefined,
  isTemporary: undefined,
  keptByArgument: undefined,
  lane: undefined,
  lanes: undefined,
  length: undefined,
  nativeInvocationResult: undefined,
  nullable: undefined,
  ofProgram: undefined,
  offset: undefined,
  properTail: undefined,
  prototypeMethod: undefined,
  proven: undefined,
  rare: undefined,
  readsBuiltin: undefined,
  relation: undefined,
  scan: undefined,
  sharedMethodArity: undefined,
  tableIdx: undefined,
  targets: undefined,
  truthProfile: undefined,
  value: undefined,
};
const INDEX_FIELDS = Object.entries(INDEX_OF).flatMap(([field, kind]) => (kind ? [[field, kind] as const] : []));

export const movedValueType = (type: ValType, move: MoveNeutralIndex): ValType =>
  type.kind === "ref" || type.kind === "ref_null" ? { ...type, typeIdx: move("type", type.typeIdx) } : type;

function movedBlockType(type: BlockType, move: MoveNeutralIndex): BlockType {
  if (type.kind === "val") return { kind: "val", type: movedValueType(type.type, move) };
  return type.kind === "type" ? { kind: "type", typeIdx: move("type", type.typeIdx) } : type;
}

const movedCatch = (clause: TryTableCatch, move: MoveNeutralIndex): TryTableCatch =>
  clause.tagIdx === undefined ? clause : { ...clause, tagIdx: move("tag", clause.tagIdx) };

const movedFactory = (factory: RecordFactory, move: MoveNeutralIndex): RecordFactory => ({
  state: move("global", factory.state),
  initialize: move("function", factory.initialize),
  object: move("type", factory.object),
  record: move("type", factory.record),
  createWithPrototype: move("function", factory.createWithPrototype),
  ...(factory.view !== undefined && { view: move("type", factory.view) }),
});

/** `instr` with its indices moved. The code in it stays as it is. */
export function movedInstruction(instr: NeutralInstr, move: MoveNeutralIndex): NeutralInstr {
  const moved: NeutralInstr = { ...instr };
  const fields = moved as unknown as Record<string, unknown>;
  for (const [field, kind] of INDEX_FIELDS)
    if (typeof fields[field] === "number") fields[field] = move(kind, fields[field]);
  if (moved.op === "global.get" || moved.op === "global.set") moved.index = move("global", moved.index);
  if ("blockType" in moved) moved.blockType = movedBlockType(moved.blockType, move);
  if (moved.op === "try_table") moved.catches = moved.catches.map((clause) => movedCatch(clause, move));
  if (moved.op === "record.new") {
    const { sourceClosure, factory, methodTag } = moved;
    if (sourceClosure) moved.sourceClosure = { ...sourceClosure, target: move("function", sourceClosure.target) };
    if (factory) moved.factory = movedFactory(factory, move);
    if (methodTag) moved.methodTag = { ...methodTag, type: move("type", methodTag.type) };
  }
  return moved;
}

/** `code` with the indices moved in all of it. */
export const movedInstructions = (code: readonly NeutralInstr[], move: MoveNeutralIndex): NeutralInstr[] =>
  code.map((instr) =>
    replaceChildren(movedInstruction(instr, move), (child) => movedInstructions(child as NeutralInstr[], move)),
  );
