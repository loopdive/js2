// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9204) Whether a RegExp's methods and flags are the realm's, for the bodies that then answer without reading them. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { BUILTIN_GUARDED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import {
  globalGet,
  i32Const as n,
  localGet as get,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
} from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";

export interface OwnProtocolOperands {
  readonly state: number;
  readonly objectTypeIdx: number;
  readonly regexpType: number;
  readonly regexpPrototype: number;
}

const operand: readonly NeutralInstr[] = [get(0), { op: "value.to_object" }];
const eqz: NeutralInstr = { op: "i32.eqz" };
/** Leaves the innermost block. */
const miss: NeutralInstr = { op: "br_if", depth: 0 };

export const protocolLocals = (d: OwnProtocolOperands) => ({
  regexp: { name: "regexp", type: nullableRef(d.regexpType) },
  prototype: { name: "prototype", type: nullableRef(d.objectTypeIdx) },
});

/**
 * Leaves the innermost block unless the first operand is a RegExp whose methods and flags are the realm's: only a fully
 * seeded, unchanged same-realm prototype and a branded receiver with no extra own property prove that. No user code
 * runs.
 */
export const ownProtocol = (d: OwnProtocolOperands, at: { regexp: number; prototype: number }): NeutralInstr[] => [
  globalGet(d.state),
  n(BUILTIN_REALM_INITIALIZED),
  { op: "i32.ne" },
  miss,
  ...operand,
  objectIs(d.regexpType),
  eqz,
  miss,
  ...operand,
  objectAs(d.regexpType),
  tee(at.regexp),
  recordGet(d.objectTypeIdx, OBJECT_FIELD.flags),
  n(BUILTIN_IDENTITY_ONLY_FLAG),
  { op: "i32.and" },
  miss,
  get(at.regexp),
  recordGet(d.objectTypeIdx, OBJECT_FIELD.proto),
  tee(at.prototype),
  { op: "object.is_null" },
  miss,
  get(at.prototype),
  globalGet(d.regexpPrototype),
  { op: "value.to_object" },
  objectAs(d.objectTypeIdx),
  { op: "object.same" },
  eqz,
  miss,
  get(at.prototype),
  recordGet(d.objectTypeIdx, OBJECT_FIELD.flags),
  n(BUILTIN_GUARDED_FLAG),
  { op: "i32.and" },
  eqz,
  miss,
  get(at.regexp),
  recordGet(d.objectTypeIdx, OBJECT_FIELD.count),
  n(1),
  { op: "i32.ne" },
  miss,
];
