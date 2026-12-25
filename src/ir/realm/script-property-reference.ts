// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A bare name that is a property of the current realm's global object (`script-var-properties.ts`): (#7949) an
 * observed Script `var`, or (#7372 slice 3) a name only an assignment writes, whose property exists once a sloppy
 * write creates it.
 */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFromAstResolver } from "../from-ast.js";
import { lowerUnresolvableRead } from "../functions/function-object-lowering.js";
import { memberReference } from "../dynamic/dynamic-member-keys.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { CarrierReference } from "../lowering/reference-forms.js";
import { emitPreparedHasProperty } from "../objects/native-in.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { ts } from "../../ts-api.js";

export interface ScriptPropertyHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: Pick<IrFromAstResolver, "scriptPropertyMayBeAbsent">;
  readonly functionCodeStrict?: boolean;
}

/** The reference of a property on the current realm's global object. */
export function scriptProperty(name: string, cx: ScriptPropertyHost) {
  const target = cx.builder.emitDynGlobalObject();
  const key = cx.builder.emitBox(cx.builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String));
  return { target, key, sloppy: cx.functionCodeStrict === false };
}

/**
 * The reference `id` names, for GetValue: a property only a write creates is checked first (§9.1.1.2.1 HasBinding of
 * the global object), and while it is absent the reference is unresolvable (§6.2.5.5 step 3: a ReferenceError).
 */
export function scriptPropertyReference(id: ts.Identifier, cx: ScriptPropertyHost) {
  const reference = scriptProperty(id.text, cx);
  throwIfUnresolvable(id, reference, cx);
  return reference;
}

/** The reference `id` names, for a compound assignment or an update: a strict PutValue finds the property or throws. */
export function updatedScriptProperty(id: ts.Identifier, cx: ScriptPropertyHost): CarrierReference {
  const reference = scriptPropertyReference(id, cx);
  const { read, write } = memberReference(cx.builder, reference);
  return {
    read,
    write: (value) => {
      if (!reference.sloppy) throwIfUnresolvable(id, reference, cx);
      write(value);
    },
  };
}

/** The ReferenceError of `id` where no binding answers it: the global object lacks the property only a write creates. */
export function throwIfUnresolvable(
  id: ts.Identifier,
  reference: { readonly target: IrValueId; readonly key: IrValueId },
  cx: ScriptPropertyHost,
): void {
  if (!cx.resolver?.scriptPropertyMayBeAbsent?.(id)) return;
  const present = emitPreparedHasProperty(cx.builder, reference.target, reference.key);
  const unresolvable = cx.builder.collectBodyInstrs(() => lowerUnresolvableRead(id.text, cx.builder));
  cx.builder.emitIfStmt({ cond: present, then: [], else: unresolvable });
}
