// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The internal methods of an object that may be a proxy, by operation: the bodies of the shared object operations
 * (`dynamic-object-operations.ts`), and what the member access and the `Object` statics ask of a proxy.
 */
import type { ObjectTrap } from "../../shared/contracts/proxy.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ownDescriptor } from "./dynamic-descriptor-objects.js";
import type { MemberAccessBuilders, ObjectTrapOperands } from "./dynamic-member-access.js";
import {
  SHARED_OBJECT_OPERATION,
  objectOperation,
  objectOperationType,
  realmBodyOf,
  sharedObjectOperation,
  type ObjectOperands,
  type ObjectOperation,
  type RealmOperation,
} from "./dynamic-object-operations.js";
import { toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { ordinarySet } from "./dynamic-ordinary-set.js";
import {
  OBJECT_TRAP_METHODS,
  internalMethod,
  proxyDelete,
  forwardedGet,
  forwardedSet,
  proxyGet,
  proxyHas,
  proxyMemberAccess,
  proxySet,
} from "./dynamic-proxy.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, objectKinds, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { carried } from "./dynamic-value-types.js";
import { ownKeyList } from "./own-property-guards.js";
import { inheritsFrom, proxyInherits } from "./prototype-chain.js";
import { byProxy } from "./proxy-dispatch.js";
import { ordinaryForInKeys, ordinaryForInVisits, proxyForInKeys, proxyForInVisits } from "./proxy-for-in.js";

/** The internal method of each operation, for its operands (the object first). */
type InternalMethods = {
  readonly [O in ObjectOperation]: (b: ObjectStaticBuilders, instr: IrInstr, ...operands: ObjectOperands<O>) => Arm;
};

/** The operation that runs an `Object` trap's internal method, where an invariant check asks for it too. */
const TRAP_OPERATIONS = {
  getPrototypeOf: "get-prototype-of",
  isExtensible: "is-extensible",
  getOwnPropertyDescriptor: "own-descriptor",
  ownKeys: "own-keys",
} as const satisfies Partial<Record<ObjectTrap, ObjectOperation>>;
type OperationTrap = keyof typeof TRAP_OPERATIONS;
const isOperationTrap = (trap: ObjectTrap): trap is OperationTrap => trap in TRAP_OPERATIONS;

const objectTrap =
  <T extends OperationTrap>(trap: T) =>
  (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, ...operands: ObjectTrapOperands[T]): Arm =>
    internalMethod(b, instr, proxy, OBJECT_TRAP_METHODS[trap](b, instr, operands));

const PROXY_OPERATIONS: InternalMethods = {
  get: proxyGet,
  has: proxyHas,
  set: proxySet,
  delete: proxyDelete,
  "get-prototype-of": objectTrap("getPrototypeOf"),
  "is-extensible": objectTrap("isExtensible"),
  "own-descriptor": objectTrap("getOwnPropertyDescriptor"),
  "own-keys": objectTrap("ownKeys"),
  inherits: proxyInherits,
  "for-in-keys": proxyForInKeys,
  "for-in-visits": proxyForInVisits,
  "get-stored": (b, instr, ...operands) => proxyGet(b, instr, ...operands, true),
  "set-stored": (b, instr, ...operands) => proxySet(b, instr, ...operands, true),
};

const realmBody =
  <O extends RealmOperation>(operation: O) =>
  (_b: ObjectStaticBuilders, _instr: IrInstr, ...operands: ObjectOperands<O>): Arm =>
  (r) => [realmCall(realmBodyOf(operation), operands, r)];

/** `access` of the operand `object`, which the member access else asks whether it is a primitive. */
function onObject(b: ObjectStaticBuilders, object: IrValueId, access: (object: IrValueId) => Arm): Arm {
  b.kinds.learn(object, objectKinds(b.kinds.kindsOf(object)));
  return access(object);
}

/** An operation of an object that is no proxy: the realm's body, which answers a [[Set]] on its own Receiver alone. */
const ORDINARY_OPERATIONS: InternalMethods = {
  get: realmBody("get"),
  has: realmBody("has"),
  set: ordinarySet,
  delete: realmBody("delete"),
  "get-prototype-of": realmBody("get-prototype-of"),
  "is-extensible": realmBody("is-extensible"),
  "own-descriptor": (b, instr, object, key) =>
    ownDescriptor(b, instr, object, key, (descriptor) => (r) => [carried(descriptor, r)]),
  "own-keys": (b, instr, object) => ownKeyList(b, instr, b.program, object, "js.object.own-keys"),
  inherits: inheritsFrom,
  "for-in-keys": ordinaryForInKeys,
  "for-in-visits": ordinaryForInVisits,
  "get-stored": (b, instr, object, ...operands) => onObject(b, object, forwardedGet(b, instr, ...operands, true)),
  "set-stored": (b, instr, object, ...operands) => onObject(b, object, forwardedSet(b, instr, ...operands, true)),
};

/**
 * (#8541) The bodies of the shared object operations (`dynamic-object-operations.ts`), by helper symbol: a proxy's
 * internal method, else the realm's.
 */
export const OBJECT_OPERATION_ALGORITHMS = SHARED_OBJECT_OPERATION.members.map(
  <O extends ObjectOperation>(operation: O) =>
    [
      SHARED_OBJECT_OPERATION.helperOf(operation),
      (b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] => {
        const [object, ...others] = instr.args as readonly IrValueId[];
        const run =
          (methods: InternalMethods) =>
          (receiver: IrValueId): Arm =>
            methods[operation](b, instr, ...([receiver, ...others] as readonly IrValueId[] as ObjectOperands<O>));
        return byProxy(
          b,
          instr,
          object!,
          run(PROXY_OPERATIONS),
          run(ORDINARY_OPERATIONS),
          objectOperationType(operation),
        )(instr.result!);
      },
    ] as const,
);

/**
 * (#8039) What a proxy answers (`MemberAccessBuilders.proxies`), where the program holds proxies. `tag`: `proxyTag`,
 * whose module reads by this one.
 */
export const proxiesOf = (
  program: LegalizationProgram,
  statics: () => ObjectStaticBuilders,
  tag: (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, result: IrValueId) => IrInstr[],
): Pick<MemberAccessBuilders, "proxies"> =>
  holdsFamily(program, "proxy")
    ? {
        proxies: {
          access: (site, result, throwTypeError) => proxyMemberAccess(statics(), site, result, throwTypeError),
          tag: (instr, proxy, result) => tag(statics(), instr, proxy, result),
          has: (instr, proxy, operand, result) => {
            const b = statics();
            const key = b.fresh();
            return [...toPropertyKey(b, instr, operand, key), objectOperation(b, "has", [proxy, key], result)];
          },
          internal: (instr, trap, proxy, operands, result) => {
            const b = statics();
            // The operands are the trap's (`ObjectTrapOperands`), which TypeScript cannot relate to a union of traps.
            if (isOperationTrap(trap))
              return [sharedObjectOperation(TRAP_OPERATIONS[trap], [proxy, ...operands] as never, result)];
            return internalMethod(b, instr, proxy, OBJECT_TRAP_METHODS[trap](b, instr, operands))(result);
          },
        },
      }
    : {};
