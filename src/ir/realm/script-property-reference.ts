// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A bare name that is a property of the current realm's global object (`script-var-properties.ts`): (#7949) an
 * observed Script `var`, (#7372 slice 3) a name only an assignment writes, whose property exists once a sloppy write
 * creates it, or (#9307) an unbound name, a built-in's too, where code may create, replace or delete the property.
 */
import { isTypeofOperand, namesGlobalProperty } from "../bindings/identifier-read.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFromAstResolver } from "../from-ast.js";
import { lowerUnresolvableRead } from "../functions/function-object-lowering.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { CarrierReference } from "../lowering/reference-forms.js";
import { heldValue } from "../modules/site-homes.js";
import { emitPreparedHasProperty } from "../objects/native-in.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { ts } from "../../ts-api.js";

export interface ScriptPropertyHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: Pick<
    IrFromAstResolver,
    "readsScriptVarProperty" | "scriptPropertyMayBeAbsent" | "siteHome" | "unboundGlobalName"
  >;
  readonly functionCodeStrict?: boolean;
}

/** The reference of a property on the current realm's global object. */
export function scriptProperty(name: string, cx: ScriptPropertyHost) {
  const target = cx.builder.emitDynGlobalObject();
  const key = cx.builder.emitBox(cx.builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String));
  return { target, key, sloppy: cx.functionCodeStrict === false };
}

/**
 * The reference `id` names, for GetValue: a property that may be absent is checked first (§9.1.1.2.1 HasBinding of
 * the global object), and while it is the reference is unresolvable (§6.2.5.5 step 3: a ReferenceError).
 */
function scriptPropertyReference(id: ts.Identifier, cx: ScriptPropertyHost) {
  const reference = scriptProperty(id.text, cx);
  throwIfUnresolvable(id, reference, cx);
  return reference;
}

/** (#7106) The value of the property `id` names: `dyn.member_get(dyn.global_object, "<id>")`, or (#11014) its home's. */
export function lowerAmbientIntrinsicValue(id: ts.Identifier, cx: ScriptPropertyHost): IrValueId {
  const read = (): IrValueId => {
    const { target, key } = isTypeofOperand(id) ? scriptProperty(id.text, cx) : scriptPropertyReference(id, cx);
    return cx.builder.emitDynMemberGet(target, key);
  };
  const home = cx.resolver?.siteHome?.(id);
  return home ? heldValue(cx.builder, home, read) : read();
}

/**
 * PutValue of `value` in the property `id` names. In strict code an absent one is unresolvable (§6.2.5.6 step 3.a, and
 * §9.1.1.2.5 step 3 where it vanished since the read); sloppy code creates it.
 */
function putScriptProperty(
  id: ts.Identifier,
  reference: ReturnType<typeof scriptProperty>,
  value: IrValueId,
  cx: ScriptPropertyHost,
): void {
  if (!reference.sloppy) throwIfUnresolvable(id, reference, cx);
  cx.builder.emitDynMemberSet(reference.target, reference.key, value, reference.sloppy);
}

/**
 * (#9735) Resolves the property `id` names for a write whose value is evaluated next, and answers its PutValue: in strict
 * code the ReferenceError too where the reference was unresolvable and the value's code made the property since. Browsers
 * and Node ask only then.
 */
export function resolveForWrite(id: ts.Identifier, cx: ScriptPropertyHost): (value: IrValueId) => void {
  const reference = scriptProperty(id.text, cx);
  const present =
    reference.sloppy || !mayBeUnresolvable(id, cx)
      ? undefined
      : emitPreparedHasProperty(cx.builder, reference.target, reference.key);
  return (value) => {
    if (present !== undefined) throwUnless(present, id, cx);
    putScriptProperty(id, reference, value, cx);
  };
}

/** The storage a compound assignment or an update of `id` works on, where that is a property of the global object. */
export function globalPropertyStorage(
  id: ts.Identifier,
  cx: ScriptPropertyHost & { readonly scope: ReadonlyMap<string, unknown> },
): CarrierReference | undefined {
  if (cx.scope.has(id.text) || !namesGlobalProperty(id, cx.resolver)) return undefined;
  const reference = scriptPropertyReference(id, cx);
  return {
    read: () => cx.builder.emitDynMemberGet(reference.target, reference.key),
    write: (value) => putScriptProperty(id, reference, value, cx),
  };
}

/** The ReferenceError of `id` where no binding answers it: the global object lacks the property. */
function throwIfUnresolvable(
  id: ts.Identifier,
  reference: { readonly target: IrValueId; readonly key: IrValueId },
  cx: ScriptPropertyHost,
): void {
  if (mayBeUnresolvable(id, cx))
    throwUnless(emitPreparedHasProperty(cx.builder, reference.target, reference.key), id, cx);
}

const mayBeUnresolvable = (id: ts.Identifier, { resolver }: ScriptPropertyHost): boolean =>
  resolver?.scriptPropertyMayBeAbsent?.(id) === true || resolver?.unboundGlobalName?.(id) === "global-object";

function throwUnless(present: IrValueId, id: ts.Identifier, cx: ScriptPropertyHost): void {
  const unresolvable = cx.builder.collectBodyInstrs(() => lowerUnresolvableRead(id.text, cx.builder));
  cx.builder.emitIfStmt({ cond: present, then: [], else: unresolvable });
}
