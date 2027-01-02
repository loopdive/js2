// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O3) The write of a value to a constant key. A site writes the [[Set]] of an ordinary object, which nearly every
 * write has for a receiver, and (#9768) leaves every other receiver to a function the program's writes share.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { PropertyName } from "./dynamic-index-operations.js";
import {
  computedMemberAccess,
  constantKey,
  constantProperty,
  memberAccess,
  primitiveSet,
  putValue,
  type Access,
  type MemberAccessBuilders,
  type MemberSite,
  type ThrowTypeError,
} from "./dynamic-member-access.js";
import { primitiveBase } from "./dynamic-member-reads.js";
import type { PropertyError } from "./dynamic-property-errors.js";
import { accessFunctionArguments, namedKey } from "./dynamic-realm-calls.js";
import { SHARED_NAMED_WRITE } from "./dynamic-shared-member-access.js";
import { ordinaryOr } from "./dynamic-shared-named-access.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { sharedCall } from "./shared-function-family.js";
import { isStringOwnKey, whereStringOwnsIndex } from "./string-own-properties.js";

type MemberSet = Extract<IrInstr, { kind: "dyn.member_set" }>;
type Call = Extract<IrInstr, { kind: "call" }>;

/** A write whose `false` answer sloppy code ignores and strict code throws for: PutValue's. */
type WriteSite = MemberSite & {
  readonly mode: { readonly kind: "write"; readonly value: IrValueId; readonly failure: "ignore" | "throw" };
};

const notOrdinary = (kinds: readonly CarrierKind[]): readonly CarrierKind[] =>
  kinds.filter((kind) => kind !== "object");

/**
 * The write of the instruction's value to its key on its once-evaluated receiver, its OrdinarySet answer
 * into a value no code reads. A primitive's wrapper answers `false` for every key but an accessor's: the pristine
 * prototypes' other properties are data properties, read only or set on the receiver, which is no object. PutValue
 * ignores that failure in sloppy code and throws a TypeError in strict code. (#7354 M1, C6) An accessor key
 * (`__proto__`) calls its setter instead, which answers `undefined` for a primitive `this` in strict code too
 * (§10.1.9.2, §B.2.2.1.2).
 */
export function dynamicMemberWrite(b: MemberAccessBuilders, member: MemberSet): IrInstr[] {
  const { recv, key, value, sloppy } = member;
  const mode = { kind: "write", value, failure: sloppy === true ? "ignore" : "throw" } as const;
  const site: WriteSite = { instr: member, recv, key, mode };
  const constant = constantKey(b, site);
  const result = b.fresh();
  if (constant === undefined) return computedMemberAccess(b, { ...site, guarded: b.guardsKeys }, result);
  const { property, instrs } = constantProperty(b, constant);
  const access = writeAccess(b, site, constant.name, property);
  const kinds = b.kindsOf(site.recv);
  const written =
    (receivers: readonly CarrierKind[]): Arm =>
    (r) =>
      memberAccess(b, site, access, r, receivers);
  // Only the native realm has the read base and the ordinary-carrier test. Two kinds are as short in place.
  if (!b.propertyReadBase || kinds.length < 3 || !kinds.includes("object"))
    return [...instrs, ...written(kinds)(result)];
  // A native read base alone does not give a typed entry an owner for shared access functions.
  const shared = b.sharesComputedAccess ? sharedWrite(site, constant.name, property) : undefined;
  const other = shared ?? written(notOrdinary(kinds));
  return [...instrs, ...ordinaryOr(b, member, written(["object"]), other, result)];
}

/**
 * The call of the shared write off a receiver that is no ordinary object; none for a property that a string or a function
 * has of its own (`length`, an index, `arguments`), which only the site knows by its name.
 */
function sharedWrite({ instr, recv, mode }: WriteSite, name: string, property: PropertyName): Arm | undefined {
  if ("index" in property || name === "arguments" || name === "length") return undefined;
  const helper = SHARED_NAMED_WRITE.helperOf(mode.failure);
  return (r) => [sharedCall(instr, helper, [recv, property.key, mode.value], r, CARRIER)];
}

/** (#9768) The bodies of the shared writes, by helper symbol. */
export const NAMED_WRITE_ALGORITHMS = SHARED_NAMED_WRITE.members.map(
  (failure) =>
    [
      SHARED_NAMED_WRITE.helperOf(failure),
      ({ memberAccess: b }: { readonly memberAccess: MemberAccessBuilders }, instr: Call): IrInstr[] => {
        const [recv, key, value] = instr.args as [IrValueId, IrValueId, IrValueId];
        const site: WriteSite = { instr, recv, key, mode: { kind: "write", value, failure } };
        const access = writeAccess(b, site, key, { key, known: undefined });
        return memberAccess(b, site, access, instr.result!, notOrdinary(b.kindsOf(recv)));
      },
    ] as const,
);

/**
 * What the receivers of a write of `property` answer. `name` is its name, or where only the run time knows it, the key:
 * then it is no name that a string or a function has a property of its own by.
 */
function writeAccess(
  b: MemberAccessBuilders,
  site: WriteSite,
  name: PropertyError["name"],
  property: PropertyName,
): Access {
  const { instr, recv, mode } = site;
  const spelled = typeof name === "string" ? name : "";
  const unread = (r: IrValueId): IrInstr => b.intrinsic(instr, "js.value.undefined", [], r);
  const readOnly = (kind: CarrierKind): PropertyError => ({ access: "assign", kind, name });
  const put = (kind: "object" | "function", r: IrValueId, throwTypeError: ThrowTypeError): IrInstr[] =>
    putValue(b, site, property, readOnly(kind), r, throwTypeError);
  return {
    operation: `member write '${spelled}'`,
    resultType: b.carrier,
    // (#7354 F1, D4) A data key of Object.prototype is writable, so OrdinarySet creates an own property on the receiver
    // (§10.1.9.2 step 2), as for an absent key; its accessor's setter runs. (#7489) A function's `caller` is the realm's:
    // a sloppy function's own read-only one, else Function.prototype's %ThrowTypeError% setter.
    missing: () => undefined,
    nullish: (kind, r, throwTypeError) => throwTypeError({ access: "set", kind, name }, r),
    unread,
    object: (r, _abort, throwTypeError) => put("object", r, throwTypeError),
    function: (r, throwTypeError, abort) =>
      accessFunctionArguments(b, recv, spelled, r, (s) => put("function", s, throwTypeError), abort),
    primitive: (kind, r, throwTypeError) => {
      const refused =
        (error: PropertyError): Arm =>
        (s) =>
          mode.failure === "ignore" ? [unread(s)] : throwTypeError(error, s);
      const absent = refused({ access: "create", kind, name });
      // (#7693) A string's own keys are read only and shadow String.prototype's: its `length`, and an index below it.
      const readOnlyOfString = refused(readOnly("string"));
      if (kind === "string" && spelled === "length") return readOnlyOfString(r);
      const prototype = primitiveBase(b, kind);
      if (prototype === undefined) return absent(r);
      // A primitive's own keys and its prototype's setter go by the text of an index.
      const { key, instrs } = "key" in property ? { key: property.key, instrs: [] } : namedKey(b, spelled);
      const inherited: Arm = (s) => {
        const base = b.fresh();
        return [
          ...b.realmIntrinsic(prototype, base),
          ...primitiveSet(b, site, kind, base, key, absent, throwTypeError, s),
        ];
      };
      const write = isStringOwnKey(kind, spelled)
        ? whereStringOwnsIndex(b, instr, recv, key, readOnlyOfString, inherited, r, b.carrier)
        : inherited(r);
      return [...instrs, ...write];
    },
  };
}
