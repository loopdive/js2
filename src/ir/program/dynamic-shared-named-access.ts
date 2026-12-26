// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9600) The functions a program's sites share per property name: a method's call whose name a built-in has too
 * (`list.slice(from, to)`, one function per argument count), and a named member's read and write off a receiver that is
 * no ordinary object. A site holds every kind its receiver may have, and a call each built-in's algorithm, which was
 * most of a large bundle's code. Only the names a program uses often have such functions (`objects/names-used-often.ts`).
 */
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall, realmConstructorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER } from "./dynamic-value-types.js";
import { madeObjectKinds } from "./dynamic-value-kinds.js";
import { sharedCall, type SharedFunction } from "./shared-function-family.js";

/** The parameters of each access's functions, before a call's arguments. */
const PARAMETERS = {
  call: ["receiver", "callee"],
  read: ["receiver"],
  write_throw: ["receiver", "value"],
  write_ignore: ["receiver", "value"],
} as const;

/** What a shared function does: the access, its property name and a call's argument count. */
export interface NamedAccess {
  readonly access: keyof typeof PARAMETERS;
  readonly name: string;
  readonly arity?: number;
}

const HELPER = /^__ir_named_(call|read|write_throw|write_ignore):(\d+):(.*)$/s;

/** The call at the site `instr` of the shared function of `access` on `args`, into `result`. */
export const sharedNamedCall = (
  instr: Pick<IrInstr, "site">,
  { access, name, arity = 0 }: NamedAccess,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstrCall => sharedCall(instr, `__ir_named_${access}:${arity}:${name}`, args, result, CARRIER);

/** The access whose shared function the helper `symbol` names, if it names one. */
export function namedAccessOfHelper(symbol: string): Required<NamedAccess> | undefined {
  const [, access, arity, name] = HELPER.exec(symbol) ?? [];
  return access === undefined
    ? undefined
    : { access: access as NamedAccess["access"], name: name!, arity: Number(arity) };
}

/** The shared function a helper symbol names, if it is one of these. */
export function sharedNamedAccess(symbol: string): SharedFunction | undefined {
  const named = namedAccessOfHelper(symbol);
  if (named === undefined) return undefined;
  const args = Array.from({ length: named.arity }, (_, index) => `argument${index}`);
  return { name: symbol.replace("__ir_named", "_"), parameters: [...PARAMETERS[named.access], ...args] };
}

/**
 * (#9600) Whether a site leaves the receivers of an access by `name` that are no ordinary object to a shared function:
 * where one may be a proxy, the read base and the [[Set]] that keep a site short elsewhere do not apply. What the site
 * knows of a built-in constructor is shorter still.
 */
export const sharesNamed = (b: MemberAccessBuilders, recv: IrValueId, name: string): boolean => {
  if (!b.propertyReadBase || !b.sharedNames?.has(name) || realmConstructorOf(recv, b.definitions)) return false;
  const kinds = b.kindsOf(recv);
  return kinds.includes("object") && kinds.includes("proxy");
};

/**
 * `ordinary` where the receiver is an ordinary object, else the shared function of `access` on `args`. An object made
 * ordinary and linked to a proxy is of the proxy kind and keeps the ordinary carrier, so that kind is asked first
 * ({@link madeObjectKinds}).
 */
export function ordinaryOrShared(
  b: MemberAccessBuilders,
  instr: Pick<IrInstr, "site"> & { readonly recv: IrValueId },
  access: NamedAccess,
  args: readonly IrValueId[],
  result: IrValueId,
  ordinary: Arm,
): IrInstr[] {
  const shared: Arm = (r) => [sharedNamedCall(instr, access, args, r)];
  const where = (test: "is-ordinary-carrier" | "is-proxy", then: Arm, otherwise: Arm): Arm => {
    const holds = b.fresh();
    return (r) => [realmCall(`js.object.${test}`, [instr.recv], holds), b.branch(holds, then, otherwise, r, b.carrier)];
  };
  const byCarrier = where("is-ordinary-carrier", ordinary, shared);
  return (madeObjectKinds(b).includes("proxy") ? where("is-proxy", shared, byCarrier) : byCarrier)(result);
}
