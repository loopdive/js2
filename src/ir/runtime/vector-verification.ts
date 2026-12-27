// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The rules of `vec.*` and `buffer.*`: what an index, a length and an element are. (#9480) And those of an instance whose
 * class shape has `elements`: it is a sequence of them and no struct, `vec.new_fixed` makes it, and nothing changes it.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BUFFER_LAYOUTS, isUnpackedElement, typedArrayType } from "../core/number-buffers.js";
import { type IrClassShape, type IrType, irTypeEquals, irVal } from "../core/types.js";
import { describeKind, valKindOf } from "./value-kinds.js";

type InstrOf<Kind extends IrInstr["kind"]> = Extract<IrInstr, { kind: Kind }>;
type ElementAccess = InstrOf<"vec.get" | "vec.set" | "buffer.get" | "buffer.set">;
type VectorInstr =
  | ElementAccess
  | InstrOf<"vec.set_length" | "vec.new_fixed" | `buffer.${"fill" | "copy" | "matches" | "value"}`>;
type TypeOf = ReadonlyMap<IrValueId, IrType>;

/** The shape of a type whose instances are sequences. */
const sequenceShape = (type: IrType | null | undefined): IrClassShape | undefined =>
  type?.kind === "class" && type.shape.elements ? type.shape : undefined;

const elementsOf = (type: IrType | null | undefined): IrType | undefined =>
  type?.kind === "vec" ? type.elementType : sequenceShape(type)?.elements;

/** (#8495) Two numbers of an array side by side. */
const areLanes = (instr: ElementAccess, accessed: IrType, element: IrType): boolean =>
  "vec" in instr && irTypeEquals(accessed, irVal({ kind: "v128" })) && irTypeEquals(element, irVal({ kind: "f64" }));

/** The index is an i32, and the element read or stored has the type the array has them in. */
function accessProblems(instr: ElementAccess, typeOf: TypeOf): string[] {
  const problems: string[] = [];
  const indexKind = valKindOf(typeOf, instr.index);
  if (indexKind !== null && indexKind !== "i32") problems.push(`${instr.kind} index must be i32, got ${indexKind}`);
  const elementType =
    "buffer" in instr ? irVal({ kind: BUFFER_LAYOUTS[instr.buffer.element].value }) : elementsOf(typeOf.get(instr.vec));
  const [role, accessed] =
    "newValue" in instr ? ["value", typeOf.get(instr.newValue)] : ["result", instr.resultType ?? undefined];
  if (
    elementType &&
    accessed &&
    !irTypeEquals(accessed, elementType) &&
    !isUnpackedElement(accessed, elementType) &&
    !areLanes(instr, accessed, elementType)
  )
    problems.push(
      `${instr.kind} ${role} type ${describeKind(accessed)} does not match element type ${describeKind(elementType)}`,
    );
  return problems;
}

function searchProblems({ buffer, index, value }: InstrOf<"buffer.matches">, typeOf: TypeOf): string[] {
  const kinds = [index, value].map((operand) => valKindOf(typeOf, operand));
  const isInt32 = BUFFER_LAYOUTS[buffer.element].storage === "i32" && kinds.every((kind) => !kind || kind === "i32");
  return isInt32 ? [] : ["buffer.matches compares i32 elements"];
}

/** (#10016) The places are i32, a value has the type of `buffer.set`, and a copy converts nothing. */
function bulkProblems(instr: InstrOf<"buffer.fill" | "buffer.copy">, typeOf: TypeOf): string[] {
  const { storage, value } = BUFFER_LAYOUTS[instr.buffer.element];
  const isCopy = instr.kind === "buffer.copy";
  const places = isCopy ? [instr.index, instr.count, instr.sourceIndex] : [instr.index, instr.count];
  const isKind = (operand: IrValueId, kind: string): boolean => (valKindOf(typeOf, operand) ?? kind) === kind;
  const problems = places.every((place) => isKind(place, "i32")) ? [] : [`${instr.kind} places must be i32`];
  if (isCopy ? BUFFER_LAYOUTS[instr.source.element].storage !== storage : !isKind(instr.value, value))
    problems.push(`${instr.kind} stores what is no ${instr.buffer.element} element`);
  return problems;
}

/** The value of a buffer is a vector of its elements. */
function valueProblems({ buffer, resultType }: InstrOf<"buffer.value">): string[] {
  const isVector = resultType && irTypeEquals(resultType, typedArrayType(buffer));
  return isVector ? [] : [`buffer.value of ${buffer.name} is no vector of ${buffer.element} elements`];
}

function changeProblems(instr: InstrOf<"vec.set" | "vec.set_length">, typeOf: TypeOf): string[] {
  const shape = sequenceShape(typeOf.get(instr.vec));
  return shape ? [`${instr.kind} changes an instance of ${shape.className}, which is fixed`] : [];
}

function literalProblems(instr: InstrOf<"vec.new_fixed">, typeOf: TypeOf): string[] {
  const { elements, elementType, resultType } = instr;
  const problems: string[] = [];
  const capacity = instr.capacity ?? elements.length;
  if (!Number.isSafeInteger(capacity) || capacity < elements.length)
    problems.push(`vec.new_fixed capacity ${capacity} is smaller than logical length ${elements.length}`);
  const held = elementsOf(resultType);
  if (held && !irTypeEquals(held, elementType))
    problems.push(
      `vec.new_fixed result element type ${describeKind(held)} does not match instruction element type ${describeKind(elementType)}`,
    );
  if (resultType?.kind === "class") problems.push(...sequenceProblems(resultType.shape, capacity > elements.length));
  for (const element of elements) {
    const type = typeOf.get(element);
    if (type && !irTypeEquals(type, elementType))
      problems.push(`vec.new_fixed element type ${describeKind(type)} does not match ${describeKind(elementType)}`);
  }
  return problems;
}

function sequenceProblems(shape: IrClassShape, hasRoom: boolean): string[] {
  const { className, elements, fields, constructorParams, parent } = shape;
  if (!elements) return [`vec.new_fixed makes an instance of ${className}, which is a struct`];
  const isStruct = fields.length > 0 || constructorParams.length > 0 || parent !== undefined;
  return [
    ...(isStruct ? [`${className} has elements, and fields or a parent beside them`] : []),
    ...(hasRoom ? [`vec.new_fixed leaves room in an instance of ${className}, which is fixed`] : []),
  ];
}

export function vectorProblems(instr: VectorInstr, typeOf: TypeOf): string[] {
  switch (instr.kind) {
    case "vec.new_fixed":
      return literalProblems(instr, typeOf);
    case "vec.set_length": {
      const kind = valKindOf(typeOf, instr.length);
      const isLength = kind === null || kind === "i32";
      return [
        ...(isLength ? [] : [`vec.set_length length must be i32, got ${kind}`]),
        ...changeProblems(instr, typeOf),
      ];
    }
    case "vec.set":
      return [...accessProblems(instr, typeOf), ...changeProblems(instr, typeOf)];
    case "buffer.fill":
    case "buffer.copy":
      return bulkProblems(instr, typeOf);
    case "buffer.matches":
      return searchProblems(instr, typeOf);
    case "buffer.value":
      return valueProblems(instr);
    default:
      return accessProblems(instr, typeOf);
  }
}

/** The use of an instance that is a sequence as a struct. */
export function sequenceAsStruct(instr: IrInstr, typeOf: TypeOf): string | undefined {
  const isAccess = instr.kind === "class.get" || instr.kind === "class.set";
  if (!isAccess && instr.kind !== "class.new") return undefined;
  const shape = isAccess ? sequenceShape(typeOf.get(instr.value)) : instr.shape.elements && instr.shape;
  return shape && `${instr.kind} takes an instance of ${shape.className} for a struct, and it is its elements alone`;
}
