// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates the statements of C. */
import type { IrInstr, IrValueId } from "../../ir/core/nodes.js";
import { NOTHING } from "./builtins.js";
import { refuse } from "./diagnostics.js";
import { initializerOf } from "./initializers.js";
import type { FunctionBody } from "./lower-function.js";
import { conditionOf, lowerExpression } from "./lower-expression.js";
import { addressOf, type AddressedPlace, write } from "./places.js";
import type { Expression, Statement, SwitchClause, Variable } from "./syntax.js";
import { type CType, INT, isScalar, sizeOf } from "./types.js";

/** Answers whether control goes on behind the statement. */
export function lowerStatement(body: FunctionBody, statement: Statement): boolean {
  const { builder, inside } = body.code;
  switch (statement.kind) {
    case "block": {
      if (!statement.exit) return lowerStatements(body, statement.statements);
      const label = builder.freshLoopLabel();
      body.exits.set(statement.exit, label);
      const parts = inside(() => lowerStatements(body, statement.statements));
      body.exits.delete(statement.exit);
      builder.emitLabeledBlock({ label, body: parts });
      return true;
    }
    case "goto":
      builder.emitBrLabel(body.exits.get(statement.label)!, "break");
      return false;
    case "declaration":
      for (const variable of statement.variables) declare(body, variable);
      return true;
    case "expression":
      lowerExpression(body, statement.value);
      return true;
    case "if": {
      const condition = conditionOf(body, statement.condition);
      let continues = false;
      const arm = (branch: Statement | undefined): IrInstr[] =>
        inside(() => {
          continues = !branch || lowerStatement(body, branch) || continues;
        });
      const [then, otherwise] = [arm(statement.then), arm(statement.else)];
      builder.emitIfStmt({ cond: condition, then, else: otherwise });
      return continues;
    }
    case "while":
    case "do":
    case "for":
      return lowerLoop(body, statement);
    case "switch":
      return lowerSwitch(body, statement.value, statement.clauses);
    case "return":
      builder.emitEarlyReturn(returnedValue(body, statement));
      return false;
    case "break": {
      const target = body.targets.at(-1);
      if (!target) refuse("break stands outside of a loop", statement);
      builder.emitBrLabel(target.break, "break");
      return false;
    }
    case "continue": {
      const target = body.targets.filter((loop) => loop.continue !== undefined).at(-1);
      if (!target) refuse("continue stands outside of a loop", statement);
      builder.emitBrLabel(target.continue!, "continue");
      return false;
    }
  }
}

/** What stands behind a statement that leaves is never run, and is left out. */
export function lowerStatements(body: FunctionBody, statements: readonly Statement[]): boolean {
  return statements.every((statement) => lowerStatement(body, statement));
}

type ReturnStatement = Extract<Statement, { kind: "return" }>;
type Loop = Extract<Statement, { kind: "while" | "do" | "for" }>;

function lowerLoop(body: FunctionBody, loop: Loop): boolean {
  const { code } = body;
  const { builder, inside } = code;
  if (loop.kind === "for" && loop.first) lowerStatement(body, loop.first);
  const loopLabel = builder.freshLoopLabel();
  let condValue = NOTHING;
  const cond = inside(() => {
    condValue = loop.condition ? conditionOf(body, loop.condition) : code.word(1);
  });
  body.targets.push({ break: loopLabel, continue: loopLabel });
  const inner = inside(() => lowerStatement(body, loop.body));
  body.targets.pop();
  if (loop.kind === "for") {
    const { step } = loop;
    const update = step ? inside(() => lowerExpression(body, step)) : [];
    builder.emitForLoop({ cond, condValue, body: inner, update, loopLabel });
  } else builder.emitWhileLoop({ cond, condValue, body: inner, loopLabel, postCond: loop.kind === "do" });
  return true;
}

function lowerSwitch(body: FunctionBody, value: Expression, clauses: readonly SwitchClause[]): boolean {
  const { code } = body;
  const given = lowerExpression(body, value);
  if (sizeOf(given.type) === 8) refuse("a switch over a number of 64 bits is not supported", value);
  const disc = code.converted(given, INT, value).id;
  const breakLabel = code.builder.freshLoopLabel();
  const discSlot = code.builder.declareSlot("switch", { kind: "i32" });
  body.targets.push({ break: breakLabel });
  const bodies = clauses.map((clause) => code.inside(() => lowerStatements(body, clause.body)));
  body.targets.pop();
  const tests = clauses.map(({ test }) => (test === undefined ? null : test | 0));
  code.builder.emitSwitch({ disc, discSlot, tests, bodies, breakLabel });
  return true;
}

/** What `return` hands to the caller, with the frame already given back. */
export function returnedValue(body: FunctionBody, { value, ...at }: ReturnStatement): IrValueId | null {
  const { code, returns } = body;
  const given = value && lowerExpression(body, value);
  if (returns.kind !== "void" && !given) refuse("the function has to return a value", at);
  const result = given && isScalar(returns) ? code.converted(given, returns, at).id : null;
  body.leave();
  return result;
}

function declare(body: FunctionBody, variable: Variable): void {
  const { initializer, storage } = variable;
  if (body.isSettled(variable)) {
    const value = lowerExpression(body, onlyValue(variable));
    body.settle(variable, value);
    return;
  }
  const place = body.declare(variable);
  if (!initializer || storage === "static") return;
  if ("slot" in place) {
    write(body.code, place, lowerExpression(body, onlyValue(variable)), variable);
  } else if ("address" in place) fill(body, place, initializerOf(place.type, initializer).parts, variable);
}

/** The value that a scalar begins with, which can be written in braces. */
function onlyValue(variable: Variable): Expression {
  const [part] = initializerOf(variable.type, variable.initializer!).parts;
  if (!part) refuse(`${variable.name} needs a value`, variable);
  return part.value;
}

function fill(
  body: FunctionBody,
  place: AddressedPlace,
  parts: ReturnType<typeof initializerOf>["parts"],
  at: Variable,
): void {
  const { code, module } = body;
  const size = sizeOf(place.type)!;
  const given = parts.reduce((sum, { type, value }) => sum + bytesOfPart(type, value), 0);
  // What an initializer leaves out is zero.
  if (given < size) code.builder.emitMemoryBulk("fill", addressOf(code, place, at), code.word(0), code.word(size));
  for (const { offset, type, value } of parts) {
    const target = { type, address: place.address, offset: place.offset + offset };
    if (type.kind === "array" && value.kind === "text") {
      const source = code.word(module.data.text(value.bytes));
      code.builder.emitMemoryBulk("copy", addressOf(code, target, at), source, code.word(bytesOfPart(type, value)));
    } else write(code, target, lowerExpression(body, value), value);
  }
}

const bytesOfPart = (type: CType, value: Expression): number =>
  type.kind === "array" && value.kind === "text"
    ? Math.min(value.bytes.length, sizeOf(type) ?? Infinity)
    : sizeOf(type)!;
