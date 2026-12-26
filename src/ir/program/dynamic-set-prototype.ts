// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { orThrow } from "./dynamic-define-property.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { tagSourceIds } from "./dynamic-object-tag.js";
import { objectRoot, realmCall, typeErrorAnswer, TO_OBJECT } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { whereSourceClosure } from "./dynamic-function-operations.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
import { withProxies } from "./proxy-dispatch.js";
import { mayBeProxy } from "./proxy-target-checks.js";

/** The TypeError of a new prototype that is neither an object nor null. */
export const NOT_A_PROTOTYPE = "Object prototype may only be an Object or null";

/**
 * Validate the new prototype before dispatch, including on a proxy and for primitive Object targets: `invalid` for one
 * that is neither an object nor null, by default the TypeError.
 */
export function withPrototype(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proto: IrValueId,
  valid: Arm,
  invalid: Arm = (s) => typeErrorAnswer(b, instr, NOT_A_PROTOTYPE, s),
): Arm {
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      proto,
      (k) => IS_OBJECT[k] || k === "null",
      valid,
      () => invalid,
      r,
      CARRIER,
    );
}

/**
 * `change` of the link of `target`, but the abort for a realm object a tag is read off by identity (`tagSourceIds`).
 * A program that can name `Symbol` reads each tag through the links.
 */
function unlessTagSource(b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId, change: Arm): Arm {
  const ids = b.admitted.includes("symbol") ? [] : tagSourceIds(b.program);
  if (ids.length === 0) return change;
  const source = identityTest(b, instr, ids, target, (r) =>
    b.abortAs(instr, "a prototype change of a built-in object whose @@toStringTag is taken to be its own", r, BOOLEAN),
  );
  return (r) => [...source.instrs, b.branch(source.cond, source.answer, change, r, BOOLEAN)];
}

/** The abort of a change the realm cannot store. */
export const unsupportedChange =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) =>
    b.abortAs(instr, "a prototype change of or to an object that is no ordinary one", r, BOOLEAN);

/** How the realm changes the [[Prototype]] of one kind of target. */
export interface PrototypeLink {
  /** Whether a new prototype inherits from the target, which would close a cycle. */
  readonly inherits: "js.object.inherits" | "js.object.function-inherits";
  readonly store: "js.object.set-prototype-link" | "js.object.link-constructor-heritage";
  /** Whether the link can hold a function. */
  readonly holdsFunction: boolean;
}
export const OBJECT_LINK: PrototypeLink = {
  inherits: "js.object.inherits",
  store: "js.object.set-prototype-link",
  holdsFunction: false,
};
/** (#9020) A source function's link: the bag that a derived class's constructor keeps its heritage in. */
export const FUNCTION_LINK: PrototypeLink = {
  inherits: "js.object.function-inherits",
  store: "js.object.link-constructor-heritage",
  holdsFunction: true,
};

/** §10.1.2.1. Only a link the realm can hold may reach its writer: an ordinary object, (#9401) a proxy or null, and
 * (#9020) for a source function a function. The current link wins even on a non-extensible object. Every check precedes
 * the single mutation. */
export function ordinarySetPrototype(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  proto: IrValueId,
): Arm {
  const answer =
    (value: boolean): Arm =>
    (r) => [booleanConst(value, r)];
  const denied = answer(false);
  const unsupported = unsupportedChange(b, instr);
  const guard =
    (
      condition:
        | "js.object.same-value"
        | "js.object.is-extensible"
        | "js.object.is-ordinary-carrier"
        | "js.object.closes-cycle"
        | "js.object.link-proxy"
        | PrototypeLink["inherits"],
      args: IrValueId[],
      yes: Arm,
      no: Arm,
    ): Arm =>
    (r) => {
      const test = b.fresh();
      return [realmCall(condition, args, test), b.branch(test, yes, no, r, BOOLEAN)];
    };
  const whereKind =
    (value: IrValueId, wanted: CarrierKind, yes: Arm, no: Arm): Arm =>
    (r) =>
      b.splitKinds(
        instr,
        value,
        (kind) => kind === wanted,
        yes,
        () => no,
        r,
        BOOLEAN,
      );
  const link = ({ inherits, store, holdsFunction }: PrototypeLink): Arm => {
    const write: Arm = (r) => [realmCall(store, [target, proto]), booleanConst(true, r)];
    const acyclic = guard(
      "js.object.same-value",
      [target, proto],
      denied,
      guard(inherits, [proto, target], denied, write),
    );
    const object = guard("js.object.is-ordinary-carrier", [proto], acyclic, unsupported);
    if (holdsFunction) return whereKind(proto, "null", write, whereKind(proto, "function", acyclic, object));
    // (#9401) An object whose prototypes end at a proxy is a record that the link holds, or none (`link-proxy`).
    const proxied = guard(
      "js.object.closes-cycle",
      [target, proto],
      denied,
      guard(
        "js.object.is-ordinary-carrier",
        [proto],
        write,
        guard("js.object.link-proxy", [target, proto], answer(true), unsupported),
      ),
    );
    return withProxies(
      b,
      instr,
      proto,
      () => proxied,
      () => whereKind(proto, "null", write, object),
      BOOLEAN,
    );
  };
  const unlessCurrent =
    (change: Arm): Arm =>
    (r) => {
      const current = b.fresh();
      return [
        realmCall("js.object.get-prototype-of", [target], current),
        ...guard("js.object.same-value", [current, proto], answer(true), change)(r),
      ];
    };
  const whereExtensible = (change: Arm): Arm => guard("js.object.is-extensible", [target], change, denied);
  const unlessRoot =
    (change: Arm): Arm =>
    (r) => {
      const root = b.fresh();
      return [...objectRoot(b, root), ...guard("js.object.same-value", [target, root], denied, change)(r)];
    };
  const ofObject = unlessCurrent(unlessRoot(whereExtensible(unlessTagSource(b, instr, target, link(OBJECT_LINK)))));
  const ofFunction = whereSourceClosure(
    b,
    target,
    unlessCurrent(whereExtensible(link(FUNCTION_LINK))),
    unsupported,
    BOOLEAN,
  );
  return guard(
    "js.object.is-ordinary-carrier",
    [target],
    ofObject,
    whereKind(target, "function", ofFunction, unsupported),
  );
}

/**
 * (#8211) `proxied` where the target of a prototype change is a proxy, else `ordinary` with the target. (#9748) An object with
 * a proxy among its prototypes is a value of the proxy kind, but a record that holds its link itself: `ordinary` too.
 */
export function byPrototypeHolder(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  proxied: (proxies: ProxyArms, proxy: IrValueId) => Arm,
  ordinary: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const other = withProxies(b, instr, target, proxied, ordinary, resultType);
  if (!mayBeProxy(b, target)) return other;
  return (r) => {
    const [isRecord, record] = [b.fresh(), b.fresh()];
    b.kinds.learn(record, ["object"]);
    return [
      realmCall("js.object.is-ordinary-carrier", [target], isRecord),
      b.branch(isRecord, (s) => [carried(target, record), ...ordinary(record)(s)], other, r, resultType),
    ];
  };
}

/** §20.1.2.22. RequireObjectCoercible precedes the prototype check. */
export function objectSetPrototype(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  proto: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const answer: Arm = (r) => [carried(target, r)];
  const set = orThrow(b, instr, "Cannot change prototype", target, ordinarySetPrototype(b, instr, target, proto));
  const valid: Arm = (r) =>
    b.splitKinds(
      instr,
      target,
      (k) => IS_OBJECT[k],
      set,
      () => answer,
      r,
      CARRIER,
    );
  return b.splitKinds(
    instr,
    target,
    (k) => k === "null" || k === "undefined",
    (r) => typeErrorAnswer(b, instr, TO_OBJECT, r),
    () => withPrototype(b, instr, proto, valid),
    result,
    CARRIER,
  );
}
