// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A strict delete has already failed. Formatting its receiver must never invoke user code. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { objectPrototypeMethodId } from "./builtin-prototype-keys.js";
import { constantOperandOf } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders as Builders } from "./dynamic-object-statics.js";
import { builtinTag, tagOr } from "./dynamic-object-tag.js";
import { namedKey, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, STRING } from "./dynamic-value-types.js";

/** With Object.prototype.toString, V8 uses the name of the constructor if it is an ordinary function. */
function constructorName(b: Builders, site: IrInstr, object: IrValueId, result: IrValueId): IrInstr[] {
  const [method, standard, same, ctor, fn] = Array.from({ length: 5 }, b.fresh);
  const read = (holder: IrValueId, key: string, r: IrValueId) => {
    const field = namedKey(b, key);
    return [...field.instrs, realmCall("js.object.data-property", [holder, field.key], r)];
  };
  const missing: Arm = (r) => [b.intrinsic(site, "js.value.undefined", [], r)];
  const name: Arm = (r) => read(ctor, "name", r);
  const inspect: Arm = (r) => [
    ...read(object, "constructor", ctor),
    ...b.anyKind(site, ["function"], ctor, fn),
    b.branch(fn, name, missing, r, CARRIER),
  ];
  return [
    ...read(object, "toString", method),
    ...b.realmIntrinsic(objectPrototypeMethodId("toString"), standard),
    realmCall("js.object.same-value", [method, standard], same),
    b.branch(same, inspect, missing, result, CARRIER),
  ];
}

/** A plain literal needs no realm lookup if the program cannot change its prototype or either name. */
function hasDefaultName({ definitions, program }: Builders, object: IrValueId): boolean {
  const creation = constantOperandOf(definitions, object);
  return (
    creation?.kind === "call" &&
    creation.target.binding.kind === "intrinsic" &&
    creation.target.binding.symbol === "js.object.create-default" &&
    !program.objects.setsPrototypeOf &&
    !program.objects.createsFromPrototype &&
    ["toString", "constructor", "name"].every((key) => program.memberIsRealms?.(key))
  );
}

/** The fallback tag also uses only data properties, including for Symbol.toStringTag. */
export function describeReceiver(b: Builders, site: IrInstr, object: IrValueId): Arm {
  return (result) => {
    if (hasDefaultName(b, object)) return [b.text("#<Object>", result)];
    const builtin: Arm = (r) => builtinTag(b, b.program, site, object, r);
    const tag: Arm = b.admitted.includes("symbol")
      ? (r) => tagOr(b, site, (key, s) => [realmCall("js.object.data-property", [object, key], s)], builtin, r)
      : builtin;
    const [name, string, text, nonempty, usable] = Array.from({ length: 5 }, b.fresh);
    const label: Arm = (r) => [b.intrinsic(site, "js.value.as_string", [name], text), ...b.framed("#<", text, ">", r)];
    return [
      ...constructorName(b, site, object, name),
      ...b.anyKind(site, ["string"], name, string),
      b.intrinsic(site, "js.value.to_boolean", [name], nonempty),
      { kind: "binary", op: "i32.and", lhs: string, rhs: nonempty, result: usable, resultType: BOOLEAN },
      b.branch(usable, label, tag, result, STRING),
    ];
  };
}
