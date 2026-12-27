// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10030) What an instruction says before a backend is chosen, beyond `instruction-operands.ts` and beyond the object
// operations with one GC form (`neutral-to-gc.ts`): the operands of the other object operations, and for all operations
// what the program knows about them. Encoded code needs none of the latter.

import type { InstrOf } from "./instructions.js";
import type { ObjectOperation, PlainInstr } from "./neutral-instructions.js";

type Listed = PlainInstr | Exclude<ObjectOperation, { op: "sequence.scan" }>;
type FieldIn<Op> = Exclude<keyof InstrOf<Op, Listed> & string, "op">;
type OptionalIn<Op> = {
  [Name in FieldIn<Op>]: undefined extends InstrOf<Op, Listed>[Name & keyof InstrOf<Op, Listed>] ? Name : never;
}[FieldIn<Op>];

interface NeutralOperands<Field extends string = string> {
  /** Numbers. */
  readonly fields?: readonly Field[];
  /** Fields that are true or missing. */
  readonly marks?: readonly Field[];
  /** Fields that are something else. Most can be missing, and most often are. */
  readonly apart?: readonly Field[];
}

const ofElement = { marks: ["inBounds"] } as const;

/** The object operations without a GC form, or whose operands decide which one it is. */
const VARIED = {
  "sequence.get_lanes": { fields: ["type"] },
  "sequence.set_lanes": { fields: ["type"] },
  "sequence.matches": { fields: ["type"], apart: ["relation", "direction"] },
  "object.null": { fields: ["type"] },
  "object.temporary": {},
  "object.is": { fields: ["type"], marks: ["nullable"] },
  "object.as": { fields: ["type"], marks: ["nullable", "proven"] },
} as const satisfies { readonly [Op in Listed["op"]]?: NeutralOperands<FieldIn<Op>> };

const KNOWLEDGE = {
  "record.new": { marks: ["isTemporary"], apart: ["sourceClosure", "factory", "methodTag"] },
  "record.set": { apart: ["writtenKey"] },
  "sequence.get": ofElement,
  "sequence.get_unsigned": ofElement,
  "sequence.set": ofElement,
  "local.get": { apart: ["ownerGuard"] },
  "local.set": { marks: ["nativeInvocationResult"] },
  return: { marks: ["properTail"] },
  call: {
    marks: ["keptByArgument", "readsBuiltin"],
    apart: ["prototypeMethod", "sharedMethodArity", "truthProfile", "callTargetProfile"],
  },
} as const satisfies { readonly [Op in Listed["op"]]?: NeutralOperands<FieldIn<Op>> };

const OPERANDS = { ...VARIED, ...KNOWLEDGE };
type Entry<Op> = Op extends keyof typeof OPERANDS ? (typeof OPERANDS)[Op] : NeutralOperands<never>;
type Named<Op> = {
  [Part in keyof Entry<Op>]: Entry<Op>[Part] extends readonly (infer Name)[] ? Name : never;
}[keyof Entry<Op>];
/** The fields that an entry above leaves out: none, or this does not compile. */
type Forgotten = {
  [Op in Listed["op"]]: Exclude<Op extends keyof typeof VARIED ? FieldIn<Op> : OptionalIn<Op>, Named<Op>>;
}[Listed["op"]];
true satisfies [Forgotten] extends [never] ? true : Forgotten;

const operands = new Map<string, NeutralOperands>(Object.entries(OPERANDS));
export const neutralOperandsOf = (op: string): NeutralOperands | undefined => operands.get(op);
/** Whether `op` is an object operation whose GC form, if any, depends on its operands. */
export const isVaried = (op: string): boolean => op in VARIED;
