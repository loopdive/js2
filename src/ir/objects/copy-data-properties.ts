// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// CopyDataProperties (§7.3.26) on the Prepared path: the one operation an object spread (`{...source}`, §13.2.5.5)
// and an object rest element (`{a, ...rest} = source`, §14.3.3.2 and §13.15.5.4) run. Each step is the realm's own
// operation over the dynamic source, in the specification's order: [[OwnPropertyKeys]] once, then per key
// [[GetOwnProperty]], [[Get]] and CreateDataProperty. A source the realm cannot list (a proxy's `ownKeys` trap, a
// string's indices) is that operation's run-time abort.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../../shared/contracts/dynamic-for-of-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { dynamicIndexRead, dynamicNamedPropertyRead } from "../dynamic/dynamic-member-keys.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { objectStaticHelper } from "../program/dynamic-object-statics.js";
import { COPY_SOURCE_KEYS_HELPER } from "../program/dynamic-realm-calls.js";
import { ts } from "../../ts-api.js";
import { emitDefineDataProperty } from "./define-data-property.js";

const F64 = irVal({ kind: "f64" });
/** Two property keys are the same key where they are strictly equal: both are strings or Symbols. */
const STRICT = { loose: false, negate: false } as const;

/** Whether `node` runs CopyDataProperties: a spread in an object literal or pattern, or an object pattern's rest. */
export const copiesDataProperties = (node: ts.Node): boolean =>
  ts.isSpreadAssignment(node) ||
  (ts.isBindingElement(node) && node.dotDotDotToken !== undefined && ts.isObjectBindingPattern(node.parent));

/**
 * Copy the own enumerable properties of the dynamic `source` onto the realm object `target` (an external reference),
 * skipping the property keys `excluded` (dynamic values ToPropertyKey answered: the keys an object pattern read before
 * its rest element).
 */
export function emitCopyDataProperties(
  builder: IrFunctionBuilder,
  target: IrValueId,
  source: IrValueId,
  excluded: readonly IrValueId[] = [],
): void {
  const keys = builder.emitCall(irRuntimeFuncRef(COPY_SOURCE_KEYS_HELPER), [source], irDynamic())!;
  const length = builder.emitCall(irRuntimeFuncRef(IR_DYN_LENGTH_OF_ARRAY_LIKE), [keys], F64)!;
  const index = builder.declareSlot("__copy_index", { kind: "f64" });
  builder.emitSlotWrite(index, builder.emitConst({ kind: "f64", value: 0 }, F64));
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = builder.emitBinary("f64.lt", builder.emitSlotRead(index), length, irBool());
  });
  const body = builder.collectBodyInstrs(() => {
    const key = dynamicIndexRead(builder, keys, builder.emitSlotRead(index));
    const isExcluded = excluded.reduce(
      (hit, name) => builder.emitBinary("i32.or", hit, builder.emitDynEq(key, name, STRICT), irBool()),
      builder.emitConst({ kind: "bool", value: false }, irBool()),
    );
    emitUnless(builder, isExcluded, () => copyIfEnumerable(builder, target, source, key));
  });
  const update = builder.collectBodyInstrs(() => {
    const one = builder.emitConst({ kind: "f64", value: 1 }, F64);
    builder.emitSlotWrite(index, builder.emitBinary("f64.add", builder.emitSlotRead(index), one, F64));
  });
  builder.emitForLoop({ cond, condValue, body, update, loopLabel: builder.freshLoopLabel() });
}

/** Steps 4.c.i-ii of one key: its own descriptor, then its value where that descriptor is enumerable. */
function copyIfEnumerable(builder: IrFunctionBuilder, target: IrValueId, source: IrValueId, key: IrValueId): void {
  const describe = irRuntimeFuncRef(objectStaticHelper("getOwnPropertyDescriptor"));
  const descriptor = builder.emitCall(describe, [source, key], irDynamic())!;
  // A key a proxy lists without owning it, or one a getter deleted, has no descriptor.
  emitUnless(builder, builder.emitTagTest(descriptor, JS_TAG_IDS.Undefined), () => {
    const enumerable = builder.emitDynTruthy(dynamicNamedPropertyRead(descriptor, "enumerable", { builder }));
    builder.emitIfStmt({
      cond: enumerable,
      then: builder.collectBodyInstrs(() =>
        emitDefineDataProperty(
          builder,
          target,
          builder.emitCoerceToExternref(key),
          builder.emitCoerceToExternref(builder.emitDynMemberGet(source, key)),
          FULL_DATA_DESCRIPTOR,
        ),
      ),
      else: [],
    });
  });
}

function emitUnless(builder: IrFunctionBuilder, cond: IrValueId, otherwise: () => void): void {
  builder.emitIfStmt({ cond, then: [], else: builder.collectBodyInstrs(otherwise) });
}
