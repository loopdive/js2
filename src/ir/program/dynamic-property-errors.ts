// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8853) The TypeErrors of a property access, in V8's words: one sentence per access and receiver kind, around the
 * property's name. A site that kept its finished sentence made one literal per name, sentence and kind, which was a
 * quarter of a large module. It passes the name instead, and the program's one shared function per sentence
 * (`src/ir/objects/shared-functions.ts`) puts the message together once an access has failed.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { typeErrorValue, type RealmErrorBuilders } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { sharedConversionCall, type SharedFunction } from "./to-primitive-variants.js";

/** What failed: the read, write or delete of a property, a write to a read-only one, or one's creation. */
type FailedAccess = "read" | "set" | "assign" | "delete" | "create";

/** A sentence: the access that failed, and the kind of its receiver. */
interface PropertySentence {
  readonly access: FailedAccess;
  readonly kind: CarrierKind;
}

/** An access's TypeError. `name` is the property's: a constant, or a carrier that holds a string. */
export interface PropertyError extends PropertySentence {
  readonly name: string | IrValueId;
}

/** The sentence before and after the property's name. */
const SENTENCES: Readonly<Record<FailedAccess, (kind: CarrierKind) => readonly [before: string, after: string]>> = {
  read: (kind) => [`Cannot read properties of ${kind} (reading '`, "')"],
  set: (kind) => [`Cannot set properties of ${kind} (setting '`, "')"],
  assign: (kind) => ["Cannot assign to read only property '", `' of ${kind}`],
  delete: (kind) => ["Cannot delete property '", `' of ${kind}`],
  create: (kind) => ["Cannot create property '", `' on ${kind}`],
};

/** (#8577) An access of `kind` whose key is an object or a function: V8 names it by a rendering the realm lacks. */
export const unnamedAccessError = (verb: "read" | "set", kind: CarrierKind) => `Cannot ${verb} properties of ${kind}`;

/** The helper symbol of the shared function that answers a sentence's TypeError for a property's name. */
const PROPERTY_ERROR_HELPER = "__ir_property_error:";

/** The sentence a helper symbol names, if it names one. */
export function propertyErrorOfHelper(symbol: string): PropertySentence | undefined {
  if (!symbol.startsWith(PROPERTY_ERROR_HELPER)) return undefined;
  const [access, kind] = symbol.slice(PROPERTY_ERROR_HELPER.length).split(":");
  return { access: access as FailedAccess, kind: kind as CarrierKind };
}

/** The shared function a helper symbol of this module names, if it names one. */
export function sharedPropertyError(symbol: string): SharedFunction | undefined {
  const sentence = propertyErrorOfHelper(symbol);
  return sentence && { name: `__property_error:${sentence.access}:${sentence.kind}`, parameters: ["name"] };
}

type PropertyErrorBuilders = RealmErrorBuilders & Pick<ChainBuilders, "framed" | "intrinsic">;

/**
 * The constant `name` as a carrier. A site names it anew instead of using the access's own key: a second use
 * would keep the key in a local, and the program passes know a read by its constant key (`receiver-layout.ts`).
 */
export function constantName(
  b: Pick<RealmErrorBuilders, "fresh" | "text">,
  name: string,
): { readonly instrs: IrInstr[]; readonly value: IrValueId } {
  const [text, value] = [b.fresh(), b.fresh()];
  return { instrs: [b.text(name, text), carried(text, value)], value };
}

/** The TypeError of a sentence around `name`, a carrier, put together into `result`: the shared function's body. */
export function propertyErrorValue(
  b: PropertyErrorBuilders,
  instr: IrInstr,
  { access, kind }: PropertySentence,
  name: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [text, message] = [b.fresh(), b.fresh()];
  const [before, after] = SENTENCES[access](kind);
  return [
    b.intrinsic(instr, "js.value.as_string", [name], text),
    ...b.framed(before, text, after, message),
    ...typeErrorValue(b, message, result),
  ];
}

/** Throws the TypeError `error`, which the shared function makes where the program holds shared functions (`shared`). */
export function throwPropertyError(
  b: PropertyErrorBuilders,
  instr: IrInstr,
  error: PropertyError,
  shared: boolean,
): IrInstr[] {
  const value = b.fresh();
  const name = typeof error.name === "string" ? constantName(b, error.name) : { instrs: [], value: error.name };
  const helper = `${PROPERTY_ERROR_HELPER}${error.access}:${error.kind}`;
  return [
    ...name.instrs,
    ...(shared
      ? [sharedConversionCall(instr, helper, [name.value], value, CARRIER)]
      : propertyErrorValue(b, instr, error, name.value, value)),
    { kind: "throw", value, result: null, resultType: null },
  ];
}
