// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  DESCRIPTOR_WORD,
  FULL_DATA_DESCRIPTOR,
  NON_ENUMERABLE_DATA_DESCRIPTOR,
} from "../../../shared/contracts/descriptor-word.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../../contracts/well-known-symbols.js";
import {
  argumentVectorEach,
  argumentVectorElement,
  argumentVectorLength,
  type ArgumentVectorTypes,
} from "./argument-vector-bodies.js";
import { markObjectFlag } from "./ordinary-object-descriptor-common.js";
import {
  sourceObjectCreate,
  type SourceObjectCreateOperands,
  type SourceObjectDefinition,
} from "./source-object-bodies.js";

interface Operands extends SourceObjectCreateOperands, ArgumentVectorTypes {
  readonly defineData: FuncHandle;
  readonly defineAccessor: FuncHandle;
  readonly boxNumber: FuncHandle;
  readonly indexKey: FuncHandle;
  readonly symbol: FuncHandle;
  readonly throwTypeError: FuncHandle;
  readonly arrayValues: FuncHandle;
  readonly lengthKey: readonly NeutralInstr[];
  readonly calleeKey: readonly NeutralInstr[];
}

const ACCESSOR =
  DESCRIPTOR_WORD.enumerableSpecified |
  DESCRIPTOR_WORD.configurableSpecified |
  DESCRIPTOR_WORD.getterSpecified |
  DESCRIPTOR_WORD.setterSpecified;
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });

/** CreateUnmappedArgumentsObject, or CreateMappedArgumentsObject with no mapped formals. */
export function buildArgumentsObjectDefinition(d: Operands): SourceObjectDefinition {
  const [argv, callee, strict, object, count, index, poison] = [0, 1, 2, 3, 4, 5, 6];
  const empty = { kind: "empty" } as const;
  const data = (
    key: readonly NeutralInstr[],
    value: readonly NeutralInstr[],
    word = NON_ENUMERABLE_DATA_DESCRIPTOR,
  ): NeutralInstr[] => [
    get(object),
    ...key,
    ...value,
    { op: "f64.const", value: word },
    call(d.defineData),
    { op: "drop" },
  ];
  return {
    locals: [
      { name: "arguments", type: { kind: "externref" } },
      { name: "argument-count", type: { kind: "i32" } },
      { name: "index", type: { kind: "i32" } },
      { name: "restricted-callee", type: { kind: "externref" } },
    ],
    body: [
      ...sourceObjectCreate(d),
      { op: "local.set", index: object },
      ...markObjectFlag(d.objectTypeIdx, [get(object)], REALM_BRAND.arguments),
      get(argv),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: empty,
        then: [
          ...argumentVectorLength(d, [get(argv)]),
          { op: "local.set", index: count },
          ...argumentVectorEach(
            d,
            [get(argv)],
            index,
            1,
            data(
              [get(index), call(d.indexKey)],
              argumentVectorElement(d, [get(argv)], [get(index)]),
              FULL_DATA_DESCRIPTOR,
            ),
          ),
        ],
      },
      ...data(d.lengthKey, [get(count), { op: "f64.convert_i32_u" }, call(d.boxNumber)]),
      ...data([{ op: "i32.const", value: WELL_KNOWN_SYMBOL_IDS.iterator }, call(d.symbol)], [call(d.arrayValues)]),
      get(strict),
      {
        op: "if",
        blockType: empty,
        then: [
          call(d.throwTypeError),
          { op: "local.set", index: poison },
          get(object),
          ...d.calleeKey,
          get(poison),
          get(poison),
          { op: "f64.const", value: ACCESSOR },
          call(d.defineAccessor),
          { op: "drop" },
        ],
        else: data(d.calleeKey, [get(callee)]),
      },
      get(object),
    ],
  };
}
