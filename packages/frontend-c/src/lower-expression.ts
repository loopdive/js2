// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates the expressions of C. */
import type { IrInstr, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import { NOTHING } from "./builtins.js";
import { type Code, type CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import { lowerCall } from "./lower-call.js";
import type { FunctionBody } from "./lower-function.js";
import { addressOf, type AddressedPlace, type Place, read, write } from "./places.js";
import type { BinaryOperator, ComparisonOperator, Expression, Node } from "./syntax.js";
import {
  commonType,
  type CType,
  describe,
  INT,
  isArithmetic,
  isScalar,
  kindOf,
  memberOf,
  pointerTo,
  promoted,
  SIZE,
  sizeOf,
  TEXT,
} from "./types.js";
import { nextArgument } from "./variable-arguments.js";

type Of<Kind extends Expression["kind"]> = Extract<Expression, { kind: Kind }>;
const I32 = irTypeOf("i32");

export function lowerExpression(body: FunctionBody, expression: Expression): CValue {
  const { code } = body;
  switch (expression.kind) {
    case "number":
      return code.number(expression.value, expression.type);
    case "text":
      return { type: TEXT, id: code.word(body.module.data.text(expression.bytes)) };
    case "name":
    case "index":
    case "member":
      return read(code, placeOf(body, expression), expression);
    case "unary":
      return lowerUnary(body, expression);
    case "binary":
      return lowerBinary(body, expression);
    case "step": {
      const place = placeOf(body, expression.target);
      const old = read(code, place, expression);
      const next = calculated(code, expression.operator, old, code.number(1, INT), expression);
      const kept = write(code, place, next, expression);
      return expression.before ? old : kept;
    }
    case "assign": {
      const { operator, target, value } = expression;
      // C leaves the order open. Clang calculates the value before the place.
      const given = lowerExpression(body, value);
      const place = placeOf(body, target);
      const result = operator ? calculated(code, operator, read(code, place, expression), given, expression) : given;
      return write(code, place, result, expression);
    }
    case "conditional":
      return lowerConditional(body, expression);
    case "call":
      return lowerCall(
        body,
        expression,
        expression.arguments.map((argument) => lowerExpression(body, argument)),
        () => lowerExpression(body, expression.callee),
      );
    case "cast":
      return code.converted(lowerExpression(body, expression.value), expression.type, expression);
    case "size": {
      const type = "position" in expression.of ? typeOf(body, expression.of) : expression.of;
      const size = sizeOf(type);
      if (size === undefined) refuse(`the size of ${describe(type)} is not known`, expression);
      return code.number(size, SIZE);
    }
    case "next-argument":
      return nextArgument(body, placeOf(body, expression.list), expression.type, expression);
  }
}

/** Whether the expression is not zero. */
export function conditionOf(body: FunctionBody, expression: Expression): IrValueId {
  if (expression.kind === "unary" && expression.operator === "!")
    return body.code.unary("i32.eqz", conditionOf(body, expression.value), "i32");
  const value = lowerExpression(body, expression);
  return isTruth(expression) ? value.id : body.code.truth(value, expression);
}

/** Whether the operator only answers zero and one. */
const isTruth = (expression: Expression): boolean =>
  expression.kind === "binary" &&
  (isComparison(expression.operator) || expression.operator === "&&" || expression.operator === "||");

export function placeOf(body: FunctionBody, expression: Expression): Place {
  const { code } = body;
  switch (expression.kind) {
    case "name":
      return body.find(expression);
    case "unary":
      if (expression.operator === "*") return pointedTo(body, expression.value, expression);
      break;
    case "index": {
      const { type, address, shared } = pointedTo(body, expression.base, expression);
      const index = lowerExpression(body, expression.index);
      const size = sizeOf(type);
      if (size === undefined) refuse(`the size of ${describe(type)} is not known`, expression);
      return { type, address: code.moved(address, index, size, "+", expression), offset: 0, shared };
    }
    case "call":
    case "conditional": {
      const value = lowerExpression(body, expression);
      if (value.type.kind === "struct") return { type: value.type, address: value.id, offset: 0 };
      break;
    }
    case "member": {
      const { name, arrow } = expression;
      const base = arrow ? pointedTo(body, expression.base, expression) : placeOf(body, expression.base);
      const member = base.type.kind === "struct" ? memberOf(base.type, name) : undefined;
      if (!member) refuse(`${describe(base.type)} has no member ${name}`, expression);
      if (!("address" in base)) break;
      const { address, offset, shared } = base;
      return { type: member.type, address, offset: offset + member.offset, shared: shared || member.shared };
    }
  }
  return refuse("this is no place that has an address or can be assigned", expression);
}

function pointedTo(body: FunctionBody, base: Expression, at: Node): AddressedPlace {
  const place = isPlace(base) ? placeOf(body, base) : undefined;
  const { type, id } = place ? read(body.code, place, base) : lowerExpression(body, base);
  if (type.kind !== "pointer") refuse(`${describe(type)} is not an address`, at);
  // The elements of an array lie where the array does.
  const shared = place !== undefined && "address" in place && place.type.kind === "array" && place.shared;
  return { type: type.to, address: id, offset: 0, shared };
}

const isPlace = (expression: Expression): boolean =>
  /^(?:name|index|member)$/.test(expression.kind) || (expression.kind === "unary" && expression.operator === "*");

/** The expression is translated for its type only. */
function typeOf(body: FunctionBody, expression: Expression): CType {
  let type!: CType;
  body.code.inside(() => {
    ({ type } = isPlace(expression) ? placeOf(body, expression) : lowerExpression(body, expression));
  });
  return type;
}

function lowerUnary(body: FunctionBody, expression: Of<"unary">): CValue {
  const { code } = body;
  const { operator } = expression;
  if (operator === "*") return read(code, placeOf(body, expression), expression);
  if (operator === "&") {
    const place = placeOf(body, expression.value);
    return { type: pointerTo(place.type), id: addressOf(code, place, expression) };
  }
  if (operator === "!") return { type: INT, id: conditionOf(body, expression) };
  const value = lowerExpression(body, expression.value);
  if (operator === "-") return code.negative(value, expression);
  if (operator === "~") return code.arithmetic("^", value, code.number(-1, INT), expression);
  if (!isArithmetic(value.type)) refuse(`+ does not work on ${describe(value.type)}`, expression);
  return code.converted(value, promoted(value.type), expression);
}

function lowerBinary(body: FunctionBody, expression: Of<"binary">): CValue {
  const { code } = body;
  const { operator, left, right } = expression;
  if (operator === "&&" || operator === "||") return lowerLogical(body, expression, operator === "&&");
  const first = lowerExpression(body, left);
  const second = lowerExpression(body, right);
  if (operator === ",") return second;
  return calculated(code, operator, first, second, expression);
}

const isComparison = (operator: BinaryOperator): operator is ComparisonOperator => /^(?:[=!<>]=|[<>])$/.test(operator);

function calculated(
  code: Code,
  operator: Exclude<BinaryOperator, "&&" | "||" | ",">,
  left: CValue,
  right: CValue,
  at: Node,
): CValue {
  if (isComparison(operator)) return code.comparison(operator, left, right, at);
  const [from, to] = [left.type, right.type];
  if (from.kind !== "pointer" && to.kind !== "pointer") return code.arithmetic(operator, left, right, at);
  // Addresses count in elements.
  if (from.kind === "pointer" && to.kind === "pointer" && operator === "-") {
    const bytes = code.words("i32.sub", left.id, right.id);
    return code.arithmetic("/", { type: INT, id: bytes }, code.number(elementSize(from.to), INT), at);
  }
  if (from.kind !== "pointer" && operator === "+") return calculated(code, operator, right, left, at);
  if (from.kind !== "pointer" || to.kind !== "integer" || (operator !== "+" && operator !== "-"))
    refuse(`${operator} does not work on ${describe(from)} and ${describe(to)}`, at);
  return { type: from, id: code.moved(left.id, right, elementSize(from.to), operator, at) };
}

/** GCC and Clang count a `void*` in bytes. */
const elementSize = (type: CType): number => sizeOf(type) ?? 1;

function lowerLogical(body: FunctionBody, { left, right }: Of<"binary">, isAnd: boolean): CValue {
  const { code } = body;
  const other = (): IrValueId => conditionOf(body, right);
  const known = (): IrValueId => code.word(isAnd ? 0 : 1);
  const [then, orElse] = isAnd ? [other, known] : [known, other];
  return { type: INT, id: code.builder.emitIfElseValue(conditionOf(body, left), then, orElse, I32) };
}

/** It costs nothing to have both of two such values and to choose one, and a loop without branches can be made faster. */
const isAtHand = (body: FunctionBody, value: Expression): boolean =>
  value.kind === "number" || (value.kind === "name" && value.local !== undefined && !("address" in body.find(value)));

function lowerConditional(body: FunctionBody, expression: Of<"conditional">): CValue {
  const { code } = body;
  const cond = conditionOf(body, expression.condition);
  if (isAtHand(body, expression.then) && isAtHand(body, expression.else)) {
    const [then, orElse] = [lowerExpression(body, expression.then), lowerExpression(body, expression.else)];
    const type = typeOfEither(then.type, orElse.type, expression);
    if (isScalar(type)) {
      const [a, b] = [then, orElse].map((value) => code.converted(value, type, expression).id) as [
        IrValueId,
        IrValueId,
      ];
      return { type, id: code.builder.emitSelect(cond, a, b, irTypeOf(kindOf(type))) };
    }
  }
  const arm = (value: Expression): { value: CValue; instrs: IrInstr[] } => {
    let result!: CValue;
    const instrs = code.inside(() => {
      result = lowerExpression(body, value);
    });
    return { value: result, instrs };
  };
  const [then, orElse] = [arm(expression.then), arm(expression.else)];
  const type = typeOfEither(then.value.type, orElse.value.type, expression);
  if (type.kind === "void") {
    code.builder.emitIfStmt({ cond, then: then.instrs, else: orElse.instrs });
    return { type, id: NOTHING };
  }
  // The type is only known now, so the conversions follow behind.
  const finished = ({ value, instrs }: ReturnType<typeof arm>): [IrInstr[], IrValueId] => {
    let id = value.id;
    const conversion = code.inside(() => {
      ({ id } = code.converted(value, type, expression));
    });
    return [[...instrs, ...conversion], id];
  };
  const [[thenBody, thenValue], [elseBody, elseValue]] = [finished(then), finished(orElse)];
  const resultType = isScalar(type) ? irTypeOf(kindOf(type)) : I32;
  return {
    type,
    id: code.builder.emitIfElse({ cond, then: thenBody, thenValue, else: elseBody, elseValue, resultType }),
  };
}

function typeOfEither(one: CType, other: CType, at: Node): CType {
  if (isArithmetic(one) && isArithmetic(other)) return commonType(one, other);
  if (one.kind === "void" || other.kind === "void") return one.kind === "void" ? one : other;
  if (one.kind === "struct" && other.kind === "struct") return one;
  // `NULL` is a zero or a `void*`, and has the type of the other one.
  const [first, second] = one.kind === "pointer" && one.to.kind !== "void" ? [one, other] : [other, one];
  if (first.kind === "pointer") return first;
  return second.kind === "pointer" ? second : refuse(`${describe(one)} and ${describe(other)} have no common type`, at);
}
