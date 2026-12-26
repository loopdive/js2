// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Values that can be None: `int | None`. An instance has the null reference for that (`instances.ts`); any other value is
 * boxed in a tuple of its own, which is null for None. Where the code has asked, the value is used without a check.
 */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { IrType } from "../../ir/core/types.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { truthConstant } from "./constants.js";
import type { Expression } from "./syntax.js";
import { elementsOf, newTuple, type TupleType } from "./tuples.js";
import { ReferenceType, type ValueType } from "./types.js";

/** What stands for the missing value: None, or the name of the one `object()` that a function has made for it. */
type Nothing = string;
const NONE: Nothing = "None";

export class OptionalType extends ReferenceType {
  constructor(
    readonly box: TupleType,
    readonly nothing: Nothing,
  ) {
    super();
  }

  get element(): ValueType {
    return this.box.elements[0]!;
  }

  get irType(): IrType {
    return this.box.irType;
  }

  override get key(): string {
    return `${this.box.key} | ${this.nothing}`;
  }

  override toString(): string {
    return `${this.element} | ${this.nothing}`;
  }
}

export type OptionalValue = PythonValue & { readonly type: OptionalType };
export const isOptional = (type: ValueType): type is OptionalType => type instanceof OptionalType;
export const isOptionalValue = (value: PythonValue): value is OptionalValue => isOptional(value.type);

/** The optional types of a program, each of which exists once. */
export class OptionalTypes {
  private readonly known = new Map<string, OptionalType>();

  constructor(private readonly boxOf: (element: ValueType) => TupleType) {}

  of(element: ValueType, nothing: Nothing = NONE): OptionalType {
    const type = new OptionalType(this.boxOf(element), nothing);
    const found = this.known.get(type.key) ?? type;
    this.known.set(type.key, found);
    return found;
  }
}

/** The kind of nothing that `expression` surely is, by its text. */
export function nothingOf(body: PythonBody, expression: Expression): Nothing | undefined {
  if (expression.kind === "none") return NONE;
  const constant = expression.kind === "name" ? body.constants.get(expression.name) : undefined;
  if (constant?.kind === "sentinel") return constant.name;
  return constant?.kind === "none" ? NONE : undefined;
}

export const nothing = ({ builder }: PythonBody, type: OptionalType): OptionalValue => ({
  type,
  id: builder.emitConst({ kind: "null", ty: type.irType }, type.irType),
});

export const boxed = (body: PythonBody, type: OptionalType, inside: PythonValue): PythonValue => ({
  type,
  id: body.builder.emitFrameHeld(newTuple(body, [inside]).id, type.irType),
  isPresent: true,
});

/** What is in `value`, which is surely there. */
export const unboxed = (body: PythonBody, { type, id }: OptionalValue): PythonValue =>
  elementsOf(body, { type: type.box, id })(0);

export const isMissing = ({ builder }: PythonBody, { id }: OptionalValue): IrValueId => builder.emitRefIsNull(id);

/** `lower` of what is in `value`, or `missing`. */
export const mapped = (
  body: PythonBody,
  value: OptionalValue,
  type: ValueType,
  lower: (inside: PythonValue) => IrValueId,
  missing: () => IrValueId,
): PythonValue => body.choose(type, isMissing(body, value), missing, () => lower(unboxed(body, value)));

/** Whether `value` is the nothing `other`; undefined for an instance, which has None by itself. */
export function isNothing(body: PythonBody, value: PythonValue, other: Nothing): IrValueId | undefined {
  if (isOptionalValue(value) && value.type.nothing === other) return isMissing(body, value);
  return isInstance(value.type) && other === NONE ? undefined : truthConstant(body, false).id;
}

/** The variables that surely have a value other than None where `condition` is `outcome`. */
export function presentWhere(body: PythonBody, condition: Expression, outcome: boolean): readonly string[] {
  switch (condition.kind) {
    case "not":
      return presentWhere(body, condition.operand, !outcome);
    case "and":
    case "or":
      // Both parts have this outcome, or it is not known which one.
      return (condition.kind === "and") === outcome
        ? [condition.left, condition.right].flatMap((each) => presentWhere(body, each, outcome))
        : [];
    case "name":
      return outcome ? optionalNamed(body, condition) : [];
    case "comparison": {
      const [left, right, ...more] = condition.operands;
      const [operator] = condition.operators;
      const isEqual = operator === "is" || operator === "==";
      if (more.length || (!isEqual && operator !== "is not" && operator !== "!=") || isEqual === outcome) return [];
      const missing = nothingOf(body, right!);
      return missing === undefined ? [] : optionalNamed(body, left!, missing);
    }
    default:
      return [];
  }
}

/** The name in `expression`, if it is a variable that no other code changes and that can be `missing`. */
function optionalNamed(body: PythonBody, expression: Expression, missing?: Nothing): readonly string[] {
  if (expression.kind !== "name" || !body.changesOnlyHere(expression.name)) return [];
  const type = body.typeOf(expression.name);
  return type && isOptional(type) && (missing === undefined || type.nothing === missing) ? [expression.name] : [];
}
