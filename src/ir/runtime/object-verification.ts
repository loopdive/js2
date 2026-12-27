// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the operations on objects promise beside their rows: values that match the shape or the signature they carry. */
import { irBindingKey } from "../core/declared-types.js";
import { irFnctorShapeEquals, validateIrFnctorShape } from "../core/fnctor-abi.js";
import type { IrValueId } from "../core/nodes.js";
import type { IrInstrOf } from "../core/operations/operation.js";
import { asVal, type IrClassShape, type IrType, irTypeEquals, irVal } from "../core/types.js";
import { describeKind } from "./value-kinds.js";

type TypeOf = ReadonlyMap<IrValueId, IrType>;
type Agreement = (actual: IrType | undefined, declared: IrType) => boolean;

/** The same plain Wasm type. One that is not known or is no Wasm type agrees with any, but a support reference is exact. */
const hasCarrier: Agreement = (actual, declared) => {
  if (declared.kind === "support-ref" || actual?.kind === "support-ref")
    return actual !== undefined && irTypeEquals(actual, declared);
  const wanted = asVal(declared)?.kind;
  const given = actual && asVal(actual)?.kind;
  return !wanted || !given || given === wanted;
};
const isExact: Agreement = (actual, declared) => !actual || irTypeEquals(actual, declared);

/** The values in a field of an instruction against the types that its shape or its signature declares for them. */
function listProblems(
  name: string,
  values: readonly IrValueId[],
  declared: readonly IrType[],
  typeOf: TypeOf,
  agrees = hasCarrier,
): string[] {
  if (values.length !== declared.length) return [`${name} count must be ${declared.length}, got ${values.length}`];
  return values.flatMap((value, index) => {
    const actual = typeOf.get(value);
    if (agrees(actual, declared[index]!)) return [];
    const wanted = describeKind(declared[index]!);
    const given = actual ? describeKind(actual) : "none";
    return [`${name} ${index} must be ${wanted}, got ${given === wanted ? "another one" : given}`];
  });
}

export function aggregateProblems(
  instr: IrInstrOf<"object.new" | "closure.new" | "class.new" | "class.super_init">,
  typeOf: TypeOf,
): string[] {
  switch (instr.kind) {
    case "object.new": {
      const types = instr.shape.fields.map(({ type }) => type);
      return listProblems("object.new values", instr.values, types, typeOf);
    }
    case "closure.new":
      return listProblems("closure.new captures", instr.captures, instr.captureFieldTypes, typeOf);
    case "class.new":
    case "class.super_init": {
      const { className, constructorParams } = instr.kind === "class.new" ? instr.shape : instr.parentShape;
      return listProblems(`${instr.kind} ${className} args`, instr.args, constructorParams, typeOf);
    }
  }
}

/**
 * (#7000) The function that a call names is the one that the receiver's class has under that name: another class's would be
 * the wrong body. Where the receiver is no class, or has no such member, the lowering decides.
 */
export function classCallProblems(instr: IrInstrOf<"class.call">, typeOf: TypeOf): string[] {
  const receiver = typeOf.get(instr.receiver);
  if (!instr.target || receiver?.kind !== "class") return [];
  const memberIn = ({ methods }: IrClassShape) =>
    methods.find(({ name, memberKind }) => name === instr.methodName && (memberKind ?? "method") === instr.memberKind);
  let shape: IrClassShape | undefined = receiver.shape;
  while (shape && !memberIn(shape)) shape = shape.parent;
  const target = shape && memberIn(shape)?.target;
  const wanted = target ? irBindingKey(target.binding) : null;
  const given = irBindingKey(instr.target.binding);
  if (wanted === null || given === null || wanted === given) return [];
  return [`class.call ${instr.methodName} target ${given} is not ${receiver.shape.className}'s ${wanted}`];
}

/** (#3521) The nominal constructor and its instances are exact, or the lowering would call another constructor. */
export function fnctorProblems(instr: IrInstrOf<"fnctor.new" | "fnctor.get">, typeOf: TypeOf): string[] {
  const { kind, shape, resultType } = instr;
  const shapeProblem = validateIrFnctorShape(shape);
  const problems = shapeProblem ? [`${kind} invalid shape: ${shapeProblem}`] : [];
  const isInstance = (type: IrType | null | undefined): boolean =>
    type?.kind === "fnctor" && irFnctorShapeEquals(type.shape, shape);
  if (kind === "fnctor.get") {
    const field = shape.fields.find(({ name }) => name === instr.fieldName);
    const receiver = typeOf.get(instr.value);
    if (!field) problems.push(`fnctor.get unknown field '${instr.fieldName}'`);
    else if (!resultType || !irTypeEquals(resultType, field.type))
      problems.push(`fnctor.get resultType does not match field '${instr.fieldName}'`);
    if (receiver && !isInstance(receiver)) problems.push("fnctor.get receiver is not the exact nominal fnctor shape");
    return problems;
  }
  if (shape.hiddenIdentity !== (instr.constructorIdentity !== null))
    problems.push(`fnctor.new hidden identity ${shape.hiddenIdentity ? "must be present" : "must be absent"}`);
  if (!isInstance(resultType)) problems.push("fnctor.new resultType must be the exact nominal fnctor shape");
  // The flags of the captures that may not have a value yet follow after all the captures.
  const flags = shape.captures.filter(({ hasTdzFlag }) => hasTdzFlag).map(() => irVal({ kind: "i32" }));
  const captures = [...shape.captures.map(({ type }) => type), ...flags];
  return [
    ...problems,
    ...listProblems("fnctor.new captureArgs", instr.captureArgs, captures, typeOf, isExact),
    ...listProblems("fnctor.new args", instr.args, shape.userParamTypes, typeOf, isExact),
  ];
}
