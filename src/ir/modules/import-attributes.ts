// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) The options of `import(specifier, options)` (§13.3.10.2 EvaluateImportCall, steps 9 and 10): an object whose
 * `with` lists the import attributes. A program holds JavaScript modules only, which support no attribute, so an entry
 * is a TypeError whatever its value is.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { objectStaticHelper } from "../program/dynamic-object-statics.js";
import { IS_OBJECT_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

const DYNAMIC = irDynamic();

/** Throw the TypeError of `options` that is no object or of its attributes; `undefined` has none. */
export function emitImportAttributesCheck(builder: IrFunctionBuilder, options: IrValueId): void {
  const get = (object: IrValueId, name: string): IrValueId =>
    builder.emitDynMemberGet(object, builder.emitBox(builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String)));
  ifObject(builder, options, "The second argument of import() must be an object", () => {
    const attributes = get(options, "with");
    ifObject(builder, attributes, "The 'with' option of import() must be an object", () => {
      // EnumerableOwnProperties(attributes, key+value) reads each value, as `Object.values` does.
      const values = builder.emitCall(irRuntimeFuncRef(objectStaticHelper("values")), [attributes], DYNAMIC);
      const present = builder.emitDynTruthy(get(values, "length"));
      emitThrowTypeErrorIf(builder, present, "Import attribute is not supported", REALM_TYPE_ERROR);
    });
  });
}

/** `then` where `value` is an object, nothing where it is `undefined`, else a TypeError with `message`. */
function ifObject(builder: IrFunctionBuilder, value: IrValueId, message: string, then: () => void): void {
  const given = builder.collectBodyInstrs(() => {
    const object = builder.emitCall(irRuntimeFuncRef(IS_OBJECT_HELPER), [value], irBool());
    const other = builder.emitUnary("i32.eqz", object, irVal({ kind: "i32" }));
    emitThrowTypeErrorIf(builder, other, message, REALM_TYPE_ERROR);
    then();
  });
  builder.emitIfStmt({ cond: builder.emitTagTest(value, JS_TAG_IDS.Undefined), then: [], else: given });
}
