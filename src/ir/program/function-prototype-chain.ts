// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8685) An ordinary object whose [[Prototype]] is a function: its creation, and the accesses by a constant key that
 * its chain would answer wrong, because Function.prototype or a function on it has the property and the realm lacks it.
 * A program without such an object (`ProgramObjects.functionPrototypes`) gets neither test.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  FUNCTION_PROTOTYPE_ID,
  SLOPPY_FUNCTION_OWN_CALLER_KEY,
  functionPrototypeLacks,
} from "./builtin-prototype-keys.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { objectRead, unlessUnpinned, type Abort } from "./dynamic-member-reads.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import {
  isOrdinaryObject,
  type CarrierKind,
  type LegalizationProgram,
  type ProgramObjects,
} from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanConst, carried } from "./dynamic-value-types.js";

/**
 * OrdinaryObjectCreate of the object `prototype`, a value of `kind`; `undefined` where the realm links no object to a
 * value of that kind.
 */
export function createWithPrototype(
  objects: ProgramObjects,
  kind: CarrierKind,
  prototype: IrValueId,
  result: IrValueId,
): IrInstr | undefined {
  if (isOrdinaryObject(kind)) return realmCall("js.object.create-with-prototype", [prototype], result);
  return kind === "function" && objects.functionPrototypes
    ? realmCall("js.object.create-with-function-prototype", [prototype], result)
    : undefined;
}

/**
 * `read`, but `lacked` where the constant `key` (`name`) that Function.prototype has and the realm lacks would answer it
 * on `object`'s chain.
 */
export function unlessFunctionPrototypeLacks(
  b: MemberAccessBuilders,
  object: IrValueId,
  { name, key }: { readonly name: string; readonly key: IrValueId },
  read: Arm,
  lacked: Arm,
  result: IrValueId,
): IrInstr[] {
  return b.objects.functionPrototypes && functionPrototypeLacks(name, b.functionPrototype)
    ? unlessUnpinned(b, object, key, "read", read, lacked, result, b.carrier)
    : read(result);
}

/** `objectRead` of an object whose chain may hold a function. */
export function objectChainRead(
  b: MemberAccessBuilders,
  access: Parameters<typeof objectRead>[1] & { readonly name: string },
  result: IrValueId,
  abort: Abort,
): IrInstr[] {
  const { recv, name } = access;
  const read: Arm = (r) => accessObjectArguments(b, access, name, r, (s) => objectRead(b, access, s, abort), abort);
  const lacked: Arm = (r) => abort(`member read '${name}' of an object that inherits Function.prototype's`, r);
  return unlessFunctionPrototypeLacks(b, recv, access, read, lacked, result);
}

/**
 * `accessFunctionArguments` of an ordinary object: a sloppy function on its chain may expose the arguments object the
 * realm cannot supply, unless the object owns `arguments` itself.
 */
export function accessObjectArguments(
  b: MemberAccessBuilders,
  { recv, key }: { readonly recv: IrValueId; readonly key: IrValueId },
  name: string,
  result: IrValueId,
  ordinary: Arm,
  abort: Abort,
  resultType: IrType = b.carrier,
): IrInstr[] {
  if (name !== "arguments" || !b.objects.functionPrototypes) return ordinary(result);
  const [owns, text, caller, inherits] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const inherited: Arm = (r) => [
    b.text(SLOPPY_FUNCTION_OWN_CALLER_KEY, text),
    carried(text, caller),
    realmCall("js.object.has", [recv, caller], inherits),
    b.branch(inherits, (s) => abort("a function's own arguments object, inherited", s), ordinary, r, resultType),
  ];
  return [
    ...b.selectorCall("js.object.has-own", [recv, key], 0, owns),
    b.branch(owns, ordinary, inherited, result, resultType),
  ];
}

/**
 * The `instanceof` answer of the `target` that is not callable: an object below Function.prototype inherits its
 * @@hasInstance, whose OrdinaryHasInstance answers false (§7.3.21 step 1); any other is `notCallable`'s TypeError.
 */
export function instanceOfNonCallable(
  b: ChainBuilders & { readonly program: LegalizationProgram },
  instr: IrInstr,
  target: IrValueId,
  notCallable: Arm,
): Arm {
  if (!b.program.objects.functionPrototypes) return notCallable;
  const kinds = b.kinds.kindsOf(target).filter((kind) => kind !== "function");
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (!isOrdinaryObject(kind)) return notCallable(r);
    const [prototype, inherits] = [b.fresh(), b.fresh()];
    return [
      ...b.realmIntrinsic(FUNCTION_PROTOTYPE_ID, prototype),
      realmCall("js.object.inherits", [target, prototype], inherits),
      b.branch(inherits, (s) => [booleanConst(false, s)], notCallable, r, BOOLEAN),
    ];
  };
  return (r) => b.kindChain(instr, target, r, arm, kinds, BOOLEAN);
}
