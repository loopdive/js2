// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9190) Which reads by a computed key the option `guardKeys` keeps from finding what the language put there. */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { hasSourceClosureLayout } from "./builtin-function-bodies.js";
import { entryField, testEachKey } from "./builtin-function-property-bodies.js";
import {
  type BuiltinFunctionPrototypeOperands,
  buildBuiltinFunctionParentStep,
} from "./builtin-function-prototype-bodies.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, isBrandedObject } from "./ordinary-object-descriptor-common.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

/** The properties by which the language links a function and its prototype object. */
export const LINK_KEYS = ["constructor", "prototype"] as const;

type LinkKeys = Readonly<Record<(typeof LINK_KEYS)[number], readonly NeutralInstr[]>>;
type FindsBuiltInOperands = BuiltinFunctionPrototypeOperands & {
  readonly findOwn: FuncHandle;
  readonly arrayIndex: FuncHandle;
};

/** Whether the object in `local` is one that the realm made: a function by its entry, any other by its brand. */
const isBuiltIn = (d: BuiltinFunctionPrototypeOperands, local: number): NeutralInstr[] => [
  { op: "local.get", index: local },
  { op: "call", funcIdx: d.match },
  {
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then: [{ op: "local.get", index: local }, ...hasSourceClosureLayout(d), { op: "i32.eqz" }],
    else: isBrandedObject(d.objectTypeIdx, [{ op: "local.get", index: local }], REALM_BRAND.builtIn),
  },
];

/**
 * Whether the non-enumerable property of the key in `key`, held by the object in `object` as `entry`, links a function
 * and its prototype object: a function's `prototype`, or a `constructor` that has a `prototype` itself.
 */
function isLink(
  d: FindsBuiltInOperands,
  { object, key, entry, value }: { object: number; key: number; entry: number; value: number },
  linkKeys: LinkKeys,
): NeutralInstr[] {
  const isFunction = (local: number): NeutralInstr[] => [
    { op: "local.get", index: local },
    { op: "call", funcIdx: d.match },
  ];
  const either = (then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then,
    else: otherwise,
  });
  const no: NeutralInstr = { op: "i32.const", value: 0 };
  return [
    ...testEachKey(d.sameValue, key, [linkKeys.prototype], []),
    either(
      [...isFunction(object), no, { op: "i32.ne" }],
      [
        ...testEachKey(d.sameValue, key, [linkKeys.constructor], []),
        either(
          [
            ...entryField(d, entry, PROP_ENTRY_FIELD.value),
            { op: "value.from_object" },
            { op: "local.tee", index: value },
            { op: "call", funcIdx: d.match },
            either(
              [
                { op: "local.get", index: value },
                ...structuredClone(linkKeys.prototype),
                { op: "call", funcIdx: d.findOwn },
                { op: "object.is_null" },
                { op: "i32.eqz" },
              ],
              [no],
            ),
          ],
          [no],
        ),
      ],
    ),
  ];
}

/**
 * `js.object.finds-built-in(object, key) -> i32`: whether [[Get]] of the string `key` on `object`, which is no proxy,
 * reaches an object that the realm made, or a link of a function and its prototype object ({@link isLink}), before a property of
 * the program's. It then answers what the program did not store. An array index names nothing of the language.
 */
export function buildFindsBuiltInDefinition(d: FindsBuiltInOperands, linkKeys: LinkKeys): SourceObjectDefinition {
  const [object, key, next, entry, value] = [0, 1, 2, 3, 4];
  const answer = (found: number): NeutralInstr[] => [{ op: "i32.const", value: found }, { op: "return" }];
  return {
    locals: [
      { name: "next", type: { kind: "externref" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "value", type: { kind: "externref" } },
    ],
    body: [
      { op: "local.get", index: key },
      { op: "call", funcIdx: d.arrayIndex },
      { op: "i64.const", value: 0n },
      { op: "i64.ge_s" },
      { op: "if", blockType: { kind: "empty" }, then: answer(0) },
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          ...isBuiltIn(d, object),
          { op: "if", blockType: { kind: "empty" }, then: answer(1) },
          { op: "local.get", index: object },
          { op: "local.get", index: key },
          { op: "call", funcIdx: d.findOwn },
          { op: "local.tee", index: entry },
          { op: "object.is_null" },
          { op: "i32.eqz" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              ...entryField(d, entry, PROP_ENTRY_FIELD.flags),
              { op: "i32.const", value: flags.enumerable },
              { op: "i32.and" },
              { op: "if", blockType: { kind: "empty" }, then: answer(0) },
              ...isLink(d, { object, key, entry, value }, linkKeys),
              { op: "return" },
            ],
          },
          ...buildBuiltinFunctionParentStep(d, object, next, answer(1), answer(1)),
          { op: "local.get", index: next },
          { op: "object.is_null" },
          { op: "if", blockType: { kind: "empty" }, then: answer(0) },
          { op: "local.get", index: next },
          { op: "local.set", index: object },
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}
