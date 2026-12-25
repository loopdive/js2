// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's abstract constructors in the dynamic-value legalization, (#8397) %Iterator% (§27.1.3.1) and (#9311)
 * %TypedArray% (§23.2.1.1): a call and `new` of either are the TypeError. Where the program holds one as a value it is
 * told by identity. The [[Construct]] of %Iterator% for another new.target makes an object, among the other built-ins'
 * (`dynamic-builtin-construction.ts`); that of %TypedArray% throws there too.
 */
import { ITERATOR_ID } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { TYPED_ARRAY_ID } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, reachesIteratorConstructor, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

const ABSTRACT_IDS = { Iterator: ITERATOR_ID, TypedArray: TYPED_ARRAY_ID } as const;
type AbstractConstructor = keyof typeof ABSTRACT_IDS;

/** The TypeError of a call or a construction of `name`. */
export const abstractConstruction =
  (b: ObjectStaticBuilders, instr: IrInstr, name: AbstractConstructor): Arm =>
  (r) =>
    typeErrorAnswer(b, instr, `Abstract class ${name} not directly constructable`, r);

/** Whether `callee` is the abstract constructor `name`, answering its TypeError. */
export const abstractConstructorTest = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: AbstractConstructor,
  callee: IrValueId,
): BuiltinMethodTest => identityTest(b, instr, ABSTRACT_IDS[name], callee, abstractConstruction(b, instr, name));

/**
 * Whether a value of the program may be %TypedArray%: a read of a prototype or of an inherited `constructor` answers it.
 * A program without the root that deletes `Int8Array.prototype["constructor"]` first keeps the named stop.
 */
export const reachesTypedArrayConstructor = (program: LegalizationProgram): boolean =>
  holdsFamily(program, "typedArray") && holdsFamily(program, "object");

/** The abstract constructors a value of `program` may be. */
const reachedAbstractConstructors = (program: LegalizationProgram): AbstractConstructor[] => [
  ...(reachesIteratorConstructor(program) ? (["Iterator"] as const) : []),
  ...(reachesTypedArrayConstructor(program) ? (["TypedArray"] as const) : []),
];

/** `otherwise`, unless `callee` is an abstract constructor: then its [[Construct]]'s TypeError. */
export const unlessAbstract = (b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId, otherwise: Arm): Arm =>
  builtinMethodChain(
    b,
    reachedAbstractConstructors(b.program).map((name) => () => abstractConstructorTest(b, instr, name, callee)),
    otherwise,
    CARRIER,
  );

/** The rungs of their [[Call]], which only the realm's caller reaches. */
export const abstractConstructorRungs = (program: LegalizationProgram): BuiltinRung[] =>
  reachedAbstractConstructors(program).map((name) => ({
    constructible: true,
    ids: [ABSTRACT_IDS[name]],
    test: (b, { instr, callee }) => abstractConstructorTest(b, instr, name, callee),
  }));
