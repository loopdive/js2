// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) The options of `import(specifier, options)` (§13.3.10.2 EvaluateImportCall, steps 9 and 10): an object whose
 * `with` lists the import attributes. (#9014) `type` is the one attribute modules have; another is a TypeError.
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

/** The module type `options` ask for, the empty string where they name none; a TypeError where they are malformed. */
export function emitRequestedModuleType(builder: IrFunctionBuilder, options: IrValueId): IrValueId {
  const get = (object: IrValueId, name: string): IrValueId =>
    builder.emitDynMemberGet(object, builder.emitBox(builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String)));
  const refuseUnless = (supported: IrValueId): void =>
    emitThrowTypeErrorIf(builder, not(builder, supported), "Import attribute is not supported", REALM_TYPE_ERROR);
  const requested = builder.declareSlot("__module_type", { kind: "externref" });
  builder.emitSlotWrite(requested, builder.emitBox(builder.emitStringConst(""), DYNAMIC));
  ifObject(builder, options, "The second argument of import() must be an object", () => {
    const attributes = get(options, "with");
    ifObject(builder, attributes, "The 'with' option of import() must be an object", () => {
      const entries = builder.emitCall(irRuntimeFuncRef(objectStaticHelper("entries")), [attributes], DYNAMIC)!;
      const some = builder.collectBodyInstrs(() => {
        const first = get(entries, "0");
        const type = get(first, "1");
        refuseUnless(not(builder, builder.emitDynTruthy(get(entries, "1"))));
        refuseUnless(isText(builder, builder.emitDynToString(get(first, "0")), "type"));
        refuseUnless(isText(builder, builder.emitDynTypeof(type), "string"));
        refuseUnless(builder.emitDynTruthy(type));
        builder.emitSlotWrite(requested, type);
      });
      builder.emitIfStmt({ cond: builder.emitDynTruthy(get(entries, "length")), then: some, else: [] });
    });
  });
  return builder.emitDynToString(builder.emitSlotReadAs(requested, DYNAMIC));
}

const not = (builder: IrFunctionBuilder, condition: IrValueId): IrValueId =>
  builder.emitUnary("i32.eqz", condition, irVal({ kind: "i32" }));

/** Whether the string `value` is `text`. */
export const isText = (builder: IrFunctionBuilder, value: IrValueId, text: string): IrValueId =>
  builder.emitStringEq(value, builder.emitStringConst(text), false);

/** `then` where `value` is an object, nothing where it is `undefined`, else a TypeError with `message`. */
function ifObject(builder: IrFunctionBuilder, value: IrValueId, message: string, then: () => void): void {
  const given = builder.collectBodyInstrs(() => {
    const object = builder.emitCall(irRuntimeFuncRef(IS_OBJECT_HELPER), [value], irBool());
    emitThrowTypeErrorIf(builder, not(builder, object), message, REALM_TYPE_ERROR);
    then();
  });
  builder.emitIfStmt({ cond: builder.emitTagTest(value, JS_TAG_IDS.Undefined), then: [], else: given });
}
