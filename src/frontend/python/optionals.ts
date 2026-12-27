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
import { keyOf, OBJECT, ReferenceType, unique, type ValueType } from "./types.js";

/** What stands for the missing value: None, or the name of the one `object()` that a function has made for it. */
type Nothing = string;
export const NONE: Nothing = "None";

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

  override get inside(): readonly ValueType[] {
    return [this.element];
  }

  override get key(): string {
    return `${keyOf(this.element)} | ${this.nothing}`;
  }

  override toString(): string {
    const { nothing } = this;
    const inside = `${this.element}`;
    // Every `Any` can be None.
    return inside === "Any" && nothing === NONE ? inside : `${inside} | ${nothing}`;
  }
}

export type OptionalValue = PythonValue & { readonly type: OptionalType };
export const isOptional = (type: ValueType): type is OptionalType => type instanceof OptionalType;
export const isOptionalValue = (value: PythonValue): value is OptionalValue => isOptional(value.type);

/** What a value of `type` is that is not nothing. */
export const withoutNothing = (type: ValueType): ValueType => (isOptional(type) ? type.element : type);

/** The optional types of a program, each of which exists once. */
export class OptionalTypes {
  private readonly known = new Map<string, OptionalType>();

  constructor(private readonly boxOf: (element: ValueType) => TupleType) {}

  of(element: ValueType, nothing: Nothing = NONE): OptionalType {
    return unique(this.known, `${keyOf(element)} | ${nothing}`, () => new OptionalType(this.boxOf(element), nothing));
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
  isNot: [NONE, ...(inside.isNot ?? [])],
});

/** What is in `value`, which is surely there. */
export const unboxed = (body: PythonBody, { type, id }: OptionalValue): PythonValue =>
  elementsOf(body, { type: type.box, id })(0);

/**
 * `value` for an operation that None does not have: for that, the function `failure` of the prelude raises what Python
 * raises. A program without objects has to ask first, as type checkers want it.
 */
export function required(body: PythonBody, value: PythonValue, failure: string, ...about: string[]): PythonValue {
  if (!body.objects || !isOptionalValue(value) || value.type.nothing !== NONE) return value;
  body.failIf(isMissing(body, value), failure, ...about);
  return unboxed(body, value);
}

export const isMissing = ({ builder }: PythonBody, { id }: OptionalValue): IrValueId => builder.emitRefIsNull(id);

/** `lower` of what is in `value`, or `missing`. */
export const mapped = (
  body: PythonBody,
  value: OptionalValue,
  type: ValueType,
  lower: (inside: PythonValue) => IrValueId,
  missing: () => IrValueId,
): PythonValue => body.choose(type, isMissing(body, value), missing, () => lower(unboxed(body, value)));

/** Whether `value` is the nothing `other`; undefined for an instance or an object, which has None by itself. */
export function isNothing(body: PythonBody, value: PythonValue, other: Nothing): IrValueId | undefined {
  if (isOptionalValue(value) && value.type.nothing === other) return isMissing(body, value);
  return value.type === OBJECT || (isInstance(value.type) && other === NONE)
    ? undefined
    : truthConstant(body, false).id;
}
