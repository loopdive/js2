// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Copies of statements with other places and operands in them. */
import {
  type Block,
  type End,
  isCall,
  isIntrinsic,
  type Operand,
  type Place,
  type Rvalue,
  type Statement,
} from "./mir.js";

/** `written`: the statement gives the place its value. `address`: it takes the address of the place. */
export type PlaceRole = "read" | "written" | "address";

export interface Rewrite {
  place(place: Place, role: PlaceRole): Place;
  /** Instead of the parts of the operand being rewritten. */
  operand?(operand: Operand): Operand | undefined;
}

export function rewrittenOperand(operand: Operand, by: Rewrite): Operand {
  const other = by.operand?.(operand);
  if (other !== undefined) return other;
  if (typeof operand === "string" || "constant" in operand) return operand;
  if ("copy" in operand) return { ...operand, copy: by.place(operand.copy, "read") };
  if ("addressOf" in operand) return { ...operand, addressOf: by.place(operand.addressOf, "address") };
  if ("load" in operand) return { ...operand, load: rewrittenOperand(operand.load, by) };
  return { ...operand, part: rewrittenOperand(operand.part, by) };
}

export function rewrittenValue(value: Rvalue, by: Rewrite): Rvalue {
  const operand = (given: Operand): Operand => rewrittenOperand(given, by);
  if ("use" in value) return { use: operand(value.use) };
  if ("parts" in value)
    return { ...value, parts: value.parts.map(([offset, part]) => [offset, operand(part)] as const) };
  if ("addressOf" in value) return { addressOf: by.place(value.addressOf, "address") };
  if ("binary" in value) return { ...value, left: operand(value.left), right: operand(value.right) };
  if ("unary" in value) return { ...value, operand: operand(value.operand) };
  if ("cast" in value) return { ...value, cast: operand(value.cast) };
  if ("transmute" in value) return { transmute: operand(value.transmute) };
  if ("repeat" in value) return { ...value, repeat: operand(value.repeat) };
  return { ...value, tag: by.place(value.tag, "read") };
}

export function rewrittenStatement(statement: Statement, by: Rewrite): Statement {
  const operand = (given: Operand): Operand => rewrittenOperand(given, by);
  const written = (to: Place) => by.place(to, "written");
  if ("value" in statement) return { value: rewrittenValue(statement.value, by), to: written(statement.to) };
  if (isCall(statement) || isIntrinsic(statement)) {
    return {
      ...statement,
      arguments: statement.arguments.map(operand),
      ...("callPointer" in statement && { callPointer: operand(statement.callPointer) }),
      ...(statement.to && { to: written(statement.to) }),
    };
  }
  if ("assert" in statement) {
    const { panic } = statement;
    return {
      ...statement,
      assert: operand(statement.assert),
      panic: { ...panic, arguments: panic.arguments.map(operand) },
    };
  }
  if ("dropDyn" in statement) return { dropDyn: { addressOf: by.place(statement.dropDyn.addressOf, "address") } };
  return statement;
}

export const rewrittenEnd = (end: End, by: Rewrite): End =>
  typeof end === "object" && "switch" in end ? { ...end, switch: rewrittenOperand(end.switch, by) } : end;

export const rewrittenBlock = ({ code, end }: Block, by: Rewrite): Block => ({
  code: code.map((statement) => rewrittenStatement(statement, by)),
  end: rewrittenEnd(end, by),
});
