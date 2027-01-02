// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8853) The TypeErrors of a property access, in V8's words: one sentence per access and receiver kind, around the
 * property's name. A site that kept its finished sentence made one literal per name, sentence and kind, which was a
 * quarter of a large module. It passes the name instead, and the program's one shared function per sentence
 * (`src/ir/objects/shared-functions.ts`) puts the message together once an access has failed.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { namedKey, typeErrorValue, type RealmErrorBuilders } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { sharedCall, type SharedFunction } from "./shared-function-family.js";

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
  readonly receiver?: { readonly value: IrValueId; readonly describe: Arm };
}

/** The sentence before and after the property's name. */
const SENTENCES: Readonly<Record<FailedAccess, (kind: CarrierKind) => readonly [before: string, after: string]>> = {
  read: (kind) => [`Cannot read properties of ${kind} (reading '`, "')"],
  set: (kind) => [`Cannot set properties of ${kind} (setting '`, "')"],
  assign: (kind) => ["Cannot assign to read only property '", `' of ${kind}`],
  delete: (kind) => ["Cannot delete property '", kind === "object" ? "' of " : `' of ${kind}`],
  create: (kind) => ["Cannot create property '", `' on ${kind}`],
};

/** The sentence for the property `name`. */
export const propertyErrorText = ({ access, kind }: PropertySentence, name: string): string =>
  SENTENCES[access](kind).join(name);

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
  if (!sentence) return undefined;
  const { access, kind } = sentence;
  const parameters = access === "delete" && kind === "object" ? ["name", "receiver"] : ["name"];
  return { name: `__property_error:${access}:${kind}`, parameters };
}

export interface PropertyErrorBuilders
  extends RealmErrorBuilders, Pick<ChainBuilders, "concat" | "framed" | "intrinsic"> {
  /** Whether the program's shared functions make these TypeErrors; else each site does. */
  readonly sharedPropertyErrors: boolean;
}

/** The TypeError of a sentence around `name`, a carrier, put together into `result`: the shared function's body. */
export function propertyErrorValue(
  b: PropertyErrorBuilders,
  instr: IrInstr,
  { access, kind }: PropertySentence,
  name: IrValueId,
  result: IrValueId,
  describe?: Arm,
): IrInstr[] {
  const [text, message] = [b.fresh(), b.fresh()];
  const [before, after] = SENTENCES[access](kind);
  const prefix = describe ? b.fresh() : message;
  const suffix = describe ? b.fresh() : message;
  return [
    b.intrinsic(instr, "js.value.as_string", [name], text),
    ...b.framed(before, text, after, prefix),
    ...(describe ? [...describe(suffix), b.concat(prefix, suffix, message)] : []),
    ...typeErrorValue(b, message, result),
  ];
}

/**
 * Throws the TypeError `error`. A constant name is loaded anew instead of taken from the access's own key: a second use
 * would keep the key in a local, and the program passes know a read by its constant key (`receiver-layout.ts`).
 */
export function throwPropertyError(b: PropertyErrorBuilders, instr: IrInstr, error: PropertyError): IrInstr[] {
  const value = b.fresh();
  const name = typeof error.name === "string" ? namedKey(b, error.name) : { instrs: [], key: error.name };
  const helper = `${PROPERTY_ERROR_HELPER}${error.access}:${error.kind}`;
  return [
    ...name.instrs,
    ...(b.sharedPropertyErrors
      ? [sharedCall(instr, helper, error.receiver ? [name.key, error.receiver.value] : [name.key], value, CARRIER)]
      : propertyErrorValue(b, instr, error, name.key, value, error.receiver?.describe)),
    { kind: "throw", value, result: null, resultType: null },
  ];
}
