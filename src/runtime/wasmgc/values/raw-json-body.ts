// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { DESCRIPTOR_WORD, FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  markBrand,
  markObjectFlag,
} from "./ordinary-object-descriptor-common.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

interface Operands {
  readonly objectTypeIdx: TypeHandle;
  readonly createNull: FuncHandle;
  readonly defineData: FuncHandle;
  readonly rawJsonKey: readonly NeutralInstr[];
}

const FROZEN_DATA = FULL_DATA_DESCRIPTOR & ~(DESCRIPTOR_WORD.writable | DESCRIPTOR_WORD.configurable);
const FROZEN = flags.nonExtensible | flags.sealed | flags.frozen;

/**
 * (#8360) `js.object.create-raw-json(text) -> object`: JSON.rawJSON's object, frozen, without a prototype, with an
 * [[IsRawJSON]] and the one property `rawJSON`, the string `text`.
 */
export function buildRawJsonDefinition(d: Operands): SourceObjectDefinition {
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const [text, object] = [0, 1];
  return {
    locals: [{ name: "raw-json", type: { kind: "externref" } }],
    body: [
      { op: "call", funcIdx: d.createNull },
      { op: "local.tee", index: object },
      ...d.rawJsonKey,
      get(text),
      { op: "f64.const", value: FROZEN_DATA },
      { op: "call", funcIdx: d.defineData },
      ...markObjectFlag(d.objectTypeIdx, [get(object)], FROZEN),
      ...markBrand(d.objectTypeIdx, [get(object)], REALM_BRAND.rawJson),
      get(object),
    ],
  };
}
