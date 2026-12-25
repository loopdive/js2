// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `try` with `except`, `else` and `finally`. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { type Bound, meet, type PythonBody } from "./body.js";
import { refuse } from "./diagnostics.js";
import { asked, caught } from "./exception-values.js";
import { handledBy } from "./exceptions.js";
import { isOwnName } from "./lower-expression.js";
import { throwAgain } from "./raising.js";
import type { ExceptionHandler, Statement, StatementOf } from "./syntax.js";
import { I32, irTypeOf } from "./types.js";

/** Emit statements that stand inside of another one. */
type LowerNested = (statements: readonly Statement[]) => void;

export function guarded(body: PythonBody, statement: StatementOf<"try">, lower: LowerNested): void {
  if (!body.module.canHandle) refuse("'try' in a file that TypeScript imports is not supported", statement);
  const { cleanup } = statement;
  if (!cleanup) {
    handled(body, statement, lower);
    return;
  }
  const { builder, bound: before } = body;
  const code = builder.collectBodyInstrs(() => handled(body, statement, lower));
  const after = body.bound;
  // It also runs after an exception from any place of the code.
  body.bound = before;
  body.handled.push(undefined);
  const finallyBody = builder.collectBodyInstrs(() => lower(cleanup));
  body.handled.pop();
  body.bound = after && body.bound && new Set([...after, ...body.bound]);
  builder.emitTry({ body: code, finallyBody });
}

/** All but the `finally`. */
function handled(body: PythonBody, statement: StatementOf<"try">, lower: LowerNested): void {
  const { body: statements, handlers, otherwise } = statement;
  if (!handlers.length) {
    lower(statements);
    return;
  }
  const { builder, bound: before } = body;
  const payloadSlot = builder.declareSlot("$error", { kind: "externref" });
  // The handlers do not take what the `else` raises, so it stands behind them.
  const ended = otherwise.length ? builder.declareSlot("$ended", { kind: "i32" }) : undefined;
  const note = (value: number): void => {
    if (ended !== undefined) builder.emitSlotWrite(ended, builder.emitConst({ kind: "i32", value }, I32));
  };
  note(0);
  const code = builder.collectBodyInstrs(() => {
    lower(statements);
    if (body.bound) note(1);
  });
  const afterCode = body.bound;
  body.bound = before;
  const handling = builder.collectBodyInstrs(() => handleBy(body, handlers, payloadSlot, lower));
  const afterHandling = body.bound;
  builder.emitTry({ body: code, catchClause: { payloadSlot, body: handling } });
  body.bound = afterCode;
  if (ended !== undefined && afterCode) {
    const then = builder.collectBodyInstrs(() => lower(otherwise));
    builder.emitIfStmt({ cond: builder.emitSlotRead(ended), then, else: [] });
  }
  body.bound = meet(body.bound, afterHandling);
}

/** The code of the first of `handlers` that takes the exception in `slot`, which else goes on. */
function handleBy(
  body: PythonBody,
  [handler, ...others]: readonly ExceptionHandler[],
  slot: number,
  lower: LowerNested,
): void {
  if (!handler) {
    throwAgain(body, slot);
    return;
  }
  const { builder, bound: before } = body;
  const cond = takes(body, handler, slot);
  const then = builder.collectBodyInstrs(() => handle(body, handler, slot, lower));
  const afterThen = body.bound;
  body.bound = before;
  const otherwise = builder.collectBodyInstrs(() => handleBy(body, others, slot, lower));
  builder.emitIfStmt({ cond, then, else: otherwise });
  body.bound = meet(afterThen, body.bound);
}

function takes(body: PythonBody, handler: ExceptionHandler, slot: number): IrValueId {
  const { type } = handler;
  const { builder } = body;
  const taken = handledBy(type, (name) => isOwnName(body, name));
  const name = asked(body, caught(body, slot), "_get_name", handler).id;
  const isNamed = (other: string, negate = false): IrValueId =>
    builder.emitStringEq(name, builder.emitStringConst(other), negate);
  if (!taken) return isNamed("", true);
  if (!taken.length) return builder.emitConst({ kind: "bool", value: false }, irTypeOf("bool"));
  return taken
    .map((each) => isNamed(each))
    .reduce((left, right) => builder.emitBinary("i32.or", left, right, irTypeOf("bool")));
}

function handle(body: PythonBody, handler: ExceptionHandler, slot: number, lower: LowerNested): void {
  const { name, body: statements } = handler;
  const breaks = body.loops.at(-1)?.breaks ?? [];
  const known = breaks.length;
  if (name !== undefined) {
    if (body.bound!.has(name) || body.isGlobal(name))
      refuse(
        `'${name}' has a value before this 'except', which takes it away at its end, and that is not supported`,
        handler,
      );
    body.assign(name, caught(body, slot), handler, false);
  }
  body.handled.push(slot);
  lower(statements);
  body.handled.pop();
  if (name === undefined) return;
  // Python deletes the variable, however control leaves the handler.
  const without = (bound: Bound): Bound => bound && new Set([...bound].filter((each) => each !== name));
  body.bound = without(body.bound);
  breaks.splice(known, breaks.length, ...breaks.slice(known).map(without));
}
