// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `try` with `except`, `else` and `finally`. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { PythonBody } from "./body.js";
import { truthConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { asked, caught } from "./exception-values.js";
import { handledBy } from "./exceptions.js";
import { failureOf } from "./generic.js";
import { type Bound, type Known, meet } from "./known.js";
import { isOwnCode } from "./library.js";
import { assignedNames, deletedNames } from "./names.js";
import { throwAgain } from "./raising.js";
import type { Handler, Statement, StatementOf } from "./syntax.js";
import { I32, irTypeOf } from "./types.js";

/** Emit statements that stand inside of another one. */
type LowerNested = (statements: readonly Statement[]) => void;

export function guarded(body: PythonBody, statement: StatementOf<"try">, lower: LowerNested): void {
  const { last, handlers, otherwise } = statement;
  if (handlers[0]?.star) refuse("'except*' requires evaluated Python", statement);
  body.forget(assignedNames([statement]).locals);
  if (settled(body, statement, lower)) return;
  if (!body.module.canHandle && isOwnCode(body.module.name) && !statement.handlers.length) {
    // Nobody sees what is left where an exception ends the program; TypeScript gets copies.
    lower(statement.body);
    lower(last);
    return;
  }
  if (!body.module.canHandle)
    refuse(
      `'try' in a ${body.module.raise ? "file that imports from another one" : "module of the library"} is not supported`,
      statement,
    );
  if (body.suspension?.isIn(last.length ? [statement] : [...handlers.flatMap((each) => each.body), ...otherwise]))
    refuse("'yield' in an 'except', an 'else' or with a 'finally' is not supported", statement);
  body.guards++;
  if (last.length) finished(body, statement, lower);
  else handled(body, statement, lower);
  body.guards--;
}

/** A `try` with a `finally`. */
function finished(body: PythonBody, statement: StatementOf<"try">, lower: LowerNested): void {
  const { last } = statement;
  const { builder, bound: before } = body;
  const deleted = deletedNames(last);
  const changed = new Set(assignedNames(last).locals);
  let after: Bound;
  const code = builder.collectBodyInstrs(() =>
    leaving(
      body,
      (known) => known.followedBy(changed).without(deleted),
      () => {
        body.ownership.beforeFinally(() => handled(body, statement, lower));
        after = body.bound?.without(deleted);
      },
    ),
  );
  // It also runs after an exception from any place of the code.
  body.bound = before;
  body.handled.push(undefined);
  const finallyBody = builder.collectBodyInstrs(() => body.ownership.inFinally(() => lower(last)));
  body.handled.pop();
  body.bound = body.bound && after?.followedBy(changed, body.bound);
  builder.emitTry({ body: code, finallyBody });
}

/** Emit a `try` that is known to go one way, which needs no handler; false for any other. */
function settled(body: PythonBody, statement: StatementOf<"try">, lower: LowerNested): boolean {
  const { body: statements, last, handlers, otherwise } = statement;
  const failure = last.length ? undefined : failureOf(body, statements);
  if (failure === undefined) return false;
  if (!failure) {
    [statements, otherwise].forEach(lower);
    return true;
  }
  const handler = handlers.find(({ type }) => handledBy(body, type)?.includes(failure) ?? true);
  if (!handler || handler.name !== undefined) return false;
  lower(handler.body);
  return true;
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
function handleBy(body: PythonBody, [handler, ...others]: readonly Handler[], slot: number, lower: LowerNested): void {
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

function takes(body: PythonBody, handler: Handler, slot: number): IrValueId {
  const { type } = handler;
  const { builder } = body;
  const taken = handledBy(body, type);
  const isNamed = (other: string): IrValueId => builder.emitStringEq(name, builder.emitStringConst(other), false);
  if (!taken?.length) return truthConstant(body, !taken).id;
  const name = asked(body, caught(body, slot), "_get_name", handler).id;
  return taken
    .map((each) => isNamed(each))
    .reduce((left, right) => builder.emitBinary("i32.or", left, right, irTypeOf("bool")));
}

function handle(body: PythonBody, handler: Handler, slot: number, lower: LowerNested): void {
  const { name, body: statements } = handler;
  if (name !== undefined) {
    if (body.bound!.has(name) || body.isGlobal(name))
      refuse(
        `'${name}' has a value before this 'except', which takes it away at its end, and that is not supported`,
        handler,
      );
    body.assign(name, caught(body, slot), handler, false);
  }
  const withoutName = (known: Known): Known => known.without(new Set(name === undefined ? [] : [name]));
  leaving(body, withoutName, () => {
    body.handled.push(slot);
    lower(statements);
    body.handled.pop();
  });
  body.bound = body.bound && withoutName(body.bound);
}

/** Run `lower` for code on whose every way out, also at a `break`, other code runs that leaves `known` as `after` says. */
function leaving(body: PythonBody, after: (known: Known) => Known, lower: () => void): void {
  const breaks = body.loops.at(-1)?.breaks ?? [];
  const known = breaks.length;
  lower();
  breaks.splice(known, breaks.length, ...breaks.slice(known).map((bound) => bound && after(bound)));
}
