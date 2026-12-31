// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10737) The calls `x.m(…)` of a method of a keyed collection in a program whose objects have no `m` of their own but those
 * the realm made (`LegalizationProgram.memberIsRealms`). A Map then always finds `Map.prototype.m`, so its callee is
 * that function without a search through its own properties and its prototype's. The call itself stays as it is.
 */
import { KEYED_COLLECTIONS, nativeCollectionMembers } from "../../shared/contracts/keyed-collections.js";
import { REALM_BRAND, type RealmBrand } from "../../shared/contracts/realm-brands.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { brandOfKinds } from "./builtin-method-algorithms.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import type { DirectMethodCalls } from "./direct-method-calls.js";
import { inCarrierForm } from "./dynamic-carrier-types.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

type MemberGet = Extract<IrInstr, { kind: "dyn.member_get" }>;

/** Whether a collection keeps the prototype that its constructor gives it, and that prototype its methods. */
const keepsPrototypes = ({ objects, makesRealms }: LegalizationProgram): boolean =>
  !objects.setsPrototypeOf && !objects.deletes && !objects.realmFamilies.has("reflect") && !makesRealms;

/** The function that the collections with a realm brand find under a name. */
export interface CollectionFunction {
  readonly brand: RealmBrand;
  readonly id: string;
}

/** The functions of the collections that have a method `name`, where no object can have another one under it. */
export function collectionMethodsNamed(program: LegalizationProgram, name: string): readonly CollectionFunction[] {
  if (!holdsFamily(program, "collection")) return [];
  const found = KEYED_COLLECTIONS.flatMap((collection) =>
    nativeCollectionMembers(collection)
      .filter(([member]) => member === name)
      .map(([, method]) => ({
        brand: REALM_BRAND[collection.name],
        id: realmMethodId(`${collection.name}.prototype`, method),
      })),
  );
  return found.length > 0 && keepsPrototypes(program) && program.memberIsRealms?.(name) ? found : [];
}

/** The callee that `read` finds: the function of the first collection of `methods` that the receiver is, else `other`. */
function collectionCallee(
  b: ObjectStaticBuilders,
  read: MemberGet,
  methods: readonly CollectionFunction[],
  other: DirectMethodCalls["expand"],
): readonly IrInstr[] {
  const kinds = b.kinds.kindsOf(read.recv);
  const general: Arm = (r) => other({ ...read, result: r }).map(inCarrierForm);
  const callee = methods.reduceRight<Arm>(
    (otherwise, { brand, id }) =>
      (r: IrValueId) => {
        const isOne = b.fresh();
        return [
          ...brandOfKinds(b, read.recv, kinds, brand)(isOne),
          b.branch(isOne, (found) => b.realmIntrinsic(id, found), otherwise, r, CARRIER),
        ];
      },
    general,
  );
  return callee(read.result!);
}

/** `calls` with the reads of `callees`, each the callee of one call, answered by {@link collectionCallee}. */
export const withCollectionCallees = (
  b: ObjectStaticBuilders,
  callees: ReadonlyMap<IrValueId, readonly CollectionFunction[]>,
  expand: DirectMethodCalls["expand"],
  calls: DirectMethodCalls,
): DirectMethodCalls => ({
  ...calls,
  isCallee: (value) => callees.has(value) || calls.isCallee(value),
  expand: (instr) => {
    const methods = instr.kind === "dyn.member_get" ? callees.get(instr.result!) : undefined;
    return methods ? collectionCallee(b, instr as MemberGet, methods, expand) : calls.expand(instr);
  },
});
