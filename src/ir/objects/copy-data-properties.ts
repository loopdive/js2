// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// CopyDataProperties (§7.3.26) on the Prepared path: the one operation an object spread (`{...source}`, §13.2.5.5)
// and an object rest element (`{a, ...rest} = source`, §14.3.3.2 and §13.15.5.4) run. Each step is the realm's own
// operation, in the specification's order: ToObject of the source, [[OwnPropertyKeys]] once, then per key
// [[GetOwnProperty]], [[Get]] and CreateDataProperty. A source the realm cannot list (a proxy's `ownKeys` trap, a
// string in a program without String objects) is that operation's run-time abort.
// Object.assign (§20.1.2.1) walks a source the same way and stores with [[Set]] instead: `emitObjectAssign`.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../../shared/contracts/dynamic-for-of-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { emitCountingLoop } from "../control-flow/counting-loop.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { dynamicIndexRead, dynamicNamedPropertyRead } from "../dynamic/dynamic-member-keys.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { objectStaticHelper } from "../program/dynamic-object-statics.js";
import { COPY_SOURCE_HELPER, COPY_SOURCE_KEYS_HELPER } from "../program/dynamic-realm-calls.js";
import { PREPARED_WITH_OBJECT } from "../../shared/contracts/in-operator-helper.js";
import { emitDefineDataProperty } from "./define-data-property.js";

const F64 = irVal({ kind: "f64" });
/** Two property keys are the same key where they are strictly equal: both are strings or Symbols. */
const STRICT = { loose: false, negate: false } as const;

/** What is done with one copied property: its key and the value [[Get]] answered. */
type Store = (key: IrValueId, value: IrValueId) => void;

/**
 * Copy the own enumerable properties of the dynamic `source` onto the realm object `target` (an external reference),
 * skipping the property keys `excluded` (dynamic values ToPropertyKey answered: the keys an object pattern read before
 * its rest element). Written in place at each site; one function per program is #8355.
 */
export function emitCopyDataProperties(
  builder: IrFunctionBuilder,
  target: IrValueId,
  source: IrValueId,
  excluded: readonly IrValueId[] = [],
): void {
  copyOwnEnumerable(builder, source, excluded, (key, value) =>
    emitDefineDataProperty(
      builder,
      target,
      builder.emitCoerceToExternref(key),
      builder.emitCoerceToExternref(value),
      FULL_DATA_DESCRIPTOR,
    ),
  );
}

/**
 * `Object.assign(target, ...sources)` over its evaluated arguments (§20.1.2.1): ToObject of the target, a TypeError
 * for `undefined` and `null`, then each source's own enumerable properties stored with a throwing [[Set]], so a setter
 * of the target runs and a refused write is a TypeError. Answers the target object.
 */
export function emitObjectAssign(
  builder: IrFunctionBuilder,
  target: IrValueId,
  sources: readonly IrValueId[],
): IrValueId {
  const to = builder.emitCall(irRuntimeFuncRef(PREPARED_WITH_OBJECT), [target], irDynamic())!;
  for (const source of sources)
    copyOwnEnumerable(builder, source, [], (key, value) => builder.emitDynMemberSet(to, key, value));
  return to;
}

/** The walk both share: the source's own keys once, in order, and `store` for each enumerable one not `excluded`. */
function copyOwnEnumerable(
  builder: IrFunctionBuilder,
  source: IrValueId,
  excluded: readonly IrValueId[],
  store: Store,
): void {
  const from = builder.emitCall(irRuntimeFuncRef(COPY_SOURCE_HELPER), [source], irDynamic())!;
  const keys = builder.emitCall(irRuntimeFuncRef(COPY_SOURCE_KEYS_HELPER), [from], irDynamic())!;
  const length = builder.emitCall(irRuntimeFuncRef(IR_DYN_LENGTH_OF_ARRAY_LIKE), [keys], F64)!;
  emitCountingLoop(
    builder,
    "__copy_index",
    (index) => builder.emitBinary("f64.lt", index(), length, irBool()),
    (index) => {
      const key = dynamicIndexRead(builder, keys, index());
      const isExcluded = excluded.reduce(
        (hit, name) => builder.emitBinary("i32.or", hit, builder.emitDynEq(key, name, STRICT), irBool()),
        builder.emitConst({ kind: "bool", value: false }, irBool()),
      );
      emitUnless(builder, isExcluded, () => storeIfEnumerable(builder, from, key, store));
    },
  );
}

/** Steps 4.c.i-ii of one key: its own descriptor, then its value where that descriptor is enumerable. */
function storeIfEnumerable(builder: IrFunctionBuilder, from: IrValueId, key: IrValueId, store: Store): void {
  const describe = irRuntimeFuncRef(objectStaticHelper("getOwnPropertyDescriptor"));
  const descriptor = builder.emitCall(describe, [from, key], irDynamic())!;
  // A key a proxy lists without owning it, or one a getter deleted, has no descriptor.
  emitUnless(builder, builder.emitTagTest(descriptor, JS_TAG_IDS.Undefined), () => {
    const enumerable = builder.emitDynTruthy(dynamicNamedPropertyRead(descriptor, "enumerable", { builder }));
    builder.emitIfStmt({
      cond: enumerable,
      then: builder.collectBodyInstrs(() => store(key, builder.emitDynMemberGet(from, key))),
      else: [],
    });
  });
}

function emitUnless(builder: IrFunctionBuilder, cond: IrValueId, otherwise: () => void): void {
  builder.emitIfStmt({ cond, then: [], else: builder.collectBodyInstrs(otherwise) });
}
