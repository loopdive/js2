// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8948) The units that the structs and bodies of a program belong to, and the class that all of its structs share. */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { ts } from "../../ts-api.js";
import type { IrClassShape } from "../core/types.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import { codeOf } from "./sealed-callables.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import type { SealedFacts } from "./sealed-facts.js";
import { arrayShapes, headerShape } from "./sealed-shapes.js";

export type SealedIdentity = Pick<
  IrPlanningIdentityContext,
  "unitIdByDeclaration" | "classInitializersByDeclaration" | "moduleInitUnitIdBySourceFile" | "inventory"
>;

/**
 * The unit that the code belongs to: (#9530) that of a class's instance fields is one of its own, (#10754) or that of
 * the code around a class expression.
 */
export const unitOfCode = (code: ts.Node, identity: SealedIdentity): IrUnitId =>
  ts.isClassLike(code)
    ? (identity.classInitializersByDeclaration.get(code)?.instance ?? unitAround(code.parent, identity))
    : identity.unitIdByDeclaration.get(code)!;

/** The unit of the constructor, or the one around the literal. */
export const unitOfMaker =
  (identity: SealedIdentity) =>
  ({ isLiteral, layout: { declaration } }: Pick<SealedConstructor, "isLiteral" | "layout">): IrUnitId => {
    const own = isLiteral ? undefined : codeOf(declaration);
    return own ? unitOfCode(own, identity) : unitAround(declaration, identity);
  };

/** A unit, and a number that tells apart what belongs to it. */
export interface UnitPlace {
  readonly unitId: IrUnitId;
  readonly ordinal: number;
}

/** The unit of each, and which one there it is. (#10754) The classes of several expressions can belong to one unit. */
export function placesInUnits<T>(all: Iterable<T>, unitOf: (each: T) => IrUnitId): ReadonlyMap<T, UnitPlace> {
  const counts = new Map<IrUnitId, number>();
  const placeOf = (each: T): UnitPlace => {
    const unitId = unitOf(each);
    const ordinal = counts.get(unitId) ?? 0;
    counts.set(unitId, ordinal + 1);
    return { unitId, ordinal };
  };
  return new Map([...all].map((each) => [each, placeOf(each)]));
}

/** The unit of the innermost code that has `node` in it. */
export function unitAround(node: ts.Node, identity: SealedIdentity): IrUnitId {
  const unit = ts.findAncestor(node, (each) => identity.unitIdByDeclaration.has(each));
  return unit ? unitOfCode(unit, identity) : identity.moduleInitUnitIdBySourceFile.get(node.getSourceFile())!;
}

/** The unit that the classes derive from which belong to no constructor. */
export const unitOfShared = ({ inventory }: Pick<SealedIdentity, "inventory">): IrUnitId => inventory.allUnits[0]!.id;

/** (#10199) `LegalizationProgram.convertedStructs`: the header that `sealedShapes` gives every struct. */
export const convertedStructs = (
  { convertsStructs }: Pick<SealedFacts, "convertsStructs">,
  identity: SealedIdentity,
): IrClassShape | undefined => (convertsStructs ? headerShape(unitOfShared(identity)) : undefined);

/** Structs share a header, while a fixed array has only its elements. */
export function objectCarriers(
  facts: SealedFacts | undefined,
  identity: SealedIdentity,
): () => readonly IrClassShape[] {
  let shapes: IrClassShape[] | undefined;
  return () => {
    if (shapes) return shapes;
    if (!facts) return (shapes = []);
    const { header, arrayOf } = arrayShapes(unitOfShared(identity));
    shapes = [header];
    for (const elements of facts.fixedElements()) shapes.push(arrayOf({ form: "fixed", elements }).shape);
    return shapes;
  };
}
