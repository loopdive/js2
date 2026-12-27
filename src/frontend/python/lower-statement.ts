// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements as IR. */
import type { IrInstr, IrLabelId, IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { RAISED_MARK } from "../../shared/contracts/native-output.js";
import { requireBound, requireMembers, requireSignature } from "./annotations.js";
import { type Bound, meet, type PythonBody, type PythonValue } from "./body.js";
import { LIBRARY } from "./builtins.js";
import { methodName } from "./classes.js";
import { elementAt, joined, lengthOf, truth, withinLength } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { EXCEPTIONS } from "./exceptions.js";
import { isOwnName, lowerAs, lowerCall, lowerExpression, operated } from "./lower-expression.js";
import { floatConstant, intConstant, MAX_INT, rangeOf } from "./numbers.js";
import { writeText } from "./runtime-calls.js";
import type { ClassDefinition, Expression, ExpressionOf, Node, Statement, StatementOf } from "./syntax.js";
import { isForeignField, targetOf, targetType } from "./targets.js";
import { textOf } from "./texts.js";
import { nameOf } from "./typed-subset.js";
import { F64, I32, isList } from "./types.js";

const NESTED_IMPORT = "an import inside of another statement is not supported";

/** `nested`: the statement stands inside another one, and what it assigns may not reach what follows. */
type Lower<K extends Statement["kind"]> = (body: PythonBody, statement: StatementOf<K>, nested: boolean) => void;

const unsupported =
  (what: string) =>
  (_: PythonBody, at: Node): never =>
    refuse(`${what} is not supported`, at);

const LOWER: { readonly [K in Statement["kind"]]: Lower<K> } = {
  assert: unsupported("'assert'"),
  with: unsupported("'with'"),
  try: unsupported("'try'"),
  delete: unsupported("'del'"),
  declaration: unsupported("a declaration without a value"),
  function: (body, at, nested) => {
    if (body.owner || nested) refuse("a function inside of another statement is not supported", at);
    requireSignature(body, at);
    body.bind(at.name);
  },
  class: (body, at, nested) => {
    if (body.owner || nested) refuse("a class inside of another statement is not supported", at);
    requireMembers(body, at);
    bindClass(body, at);
  },
  from: (body, at, nested) => {
    if (body.owner || nested) refuse(NESTED_IMPORT, at);
    for (const { local } of at.names) {
      const definition = body.module.definition(local)!;
      if (definition.kind === "class") bindClass(body, definition);
      else body.bind(local);
    }
  },
  import: (body, at, nested) => {
    if (body.owner || nested) refuse(NESTED_IMPORT, at);
    if (!Object.hasOwn(LIBRARY, at.module)) refuse(`the module '${at.module}' is not supported`, at);
    if (at.local) refuse("'as' behind the name of a module is not supported", at);
    body.bind(at.module);
  },
  global: (body, at) => {
    if (!body.owner) refuse("'global' outside of a function has no effect and is not supported", at);
  },
  pass: () => {},
  future: () => {},
  expression: (body, { value }) => {
    if (value.kind === "call") lowerCall(body, value);
    else lowerExpression(body, value);
  },
  assign: (body, { target, annotation, value, also }, nested) => {
    if (also) refuse("an assignment to several targets is not supported", target);
    const known = annotation ? body.typeNamed(annotation) : targetType(body, target);
    const lowered = known
      ? lowerAs(body, value, known, "the value", isForeignField(body, target))
      : lowerExpression(body, value);
    targetOf(body, target, !nested).write(lowered);
    // In a function Python does not evaluate it.
    if (annotation && !body.owner) requireBound(body, annotation);
  },
  augmented: (body, { target, operator, value }) => {
    const written = targetOf(body, target, false);
    const old = written.read();
    if (isList(old.type)) refuse(`'${operator}=' on a list, which changes it in place, is not supported`, target);
    written.write(operated(body, operator, old, lowerExpression(body, value), target));
  },
  if: (body, { condition, then, otherwise }) => {
    const cond = truth(body, lowerExpression(body, condition));
    const before = body.bound;
    const thenCode = lowerBlock(body, then);
    const afterThen = body.bound;
    body.bound = before;
    const elseCode = lowerBlock(body, otherwise);
    body.bound = meet(afterThen, body.bound);
    body.builder.emitIfStmt({ cond, then: thenCode, else: elseCode });
  },
  while: (body, { condition, body: statements, otherwise }) => {
    const { builder } = body;
    let condValue!: IrValueId;
    const cond = builder.collectBodyInstrs(() => {
      condValue = truth(body, lowerExpression(body, condition));
    });
    const endless = condition.kind === "bool" && condition.value;
    loop(body, otherwise, endless ? undefined : body.bound, (loopLabel) => {
      builder.emitWhileLoop({
        cond,
        condValue,
        body: lowerBlock(body, statements),
        loopLabel,
      });
    });
  },
  for: (body, statement) => {
    const { iterable } = statement;
    const callee = iterable.kind === "call" && iterable.callee.kind === "name" ? iterable.callee.name : undefined;
    if (iterable.kind === "call" && callee === "range" && !isOwnName(body, callee))
      return forRange(body, statement, iterable);
    const values = lowerExpression(body, iterable);
    if (values.type !== "str" && !isList(values.type)) refuse(`a loop over ${values.type} is not supported`, iterable);
    const { builder } = body;
    counted(body, statement, {
      kind: "i32",
      start: builder.emitConst({ kind: "i32", value: 0 }, I32),
      goesOn: (place) => withinLength(body, values, place),
      next: (place) => builder.emitBinary("i32.add", place, builder.emitConst({ kind: "i32", value: 1 }, I32), I32),
      value: (place) => elementAt(body, values, place),
    });
  },
  return: (body, at) => {
    const { returns, owner, builder } = body;
    if (!owner) return refuse("'return' outside of a function", at);
    if (returns !== "None") {
      const value = at.value ?? { kind: "none", position: at.position };
      builder.emitEarlyReturn(lowerAs(body, value, returns, "the returned value").id);
    } else if (at.value && at.value.kind !== "none")
      refuse(`${owner.name}() has to declare the type of what it returns: def f() -> int`, at);
    else {
      body.initialization?.share(body.bound, at);
      builder.emitEarlyReturn(null);
    }
    body.bound = undefined;
  },
  raise: (body, { error, isWhole, ...at }) => {
    if (!error) return refuse("'raise' without an exception is not supported", at);
    const { builder } = body;
    const raised = raisedError(body, error, isWhole);
    const { raise } = body.module;
    if (raise) raise(builder, raised.name, raised.message.id);
    const thrown = raise ? raised.message : reported(body, raised, error);
    builder.emitThrow(builder.emitCoerceToExternref(thrown.id));
    body.bound = undefined;
  },
  break: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'break' outside loop", at);
    innermost.breaks.push(body.bound);
    body.builder.emitBrLabel(innermost.breakLabel, "break");
    body.bound = undefined;
  },
  continue: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'continue' not properly in loop", at);
    body.builder.emitBrLabel(innermost.continueLabel, "continue");
    body.bound = undefined;
  },
};

function bindClass(body: PythonBody, { name, methods }: ClassDefinition): void {
  for (const method of methods) body.bind(methodName(name, method.name));
  body.bind(name);
}

/** Translate `statements` up to the first that control does not get to. */
export function lowerStatements(body: PythonBody, statements: readonly Statement[], nested: boolean): void {
  for (const statement of statements) {
    if (!body.bound) return;
    (LOWER[statement.kind] as Lower<Statement["kind"]>)(body, statement, nested);
  }
}

const lowerBlock = (body: PythonBody, statements: readonly Statement[]): IrInstr[] =>
  body.builder.collectBodyInstrs(() => lowerStatements(body, statements, true));

/** Only exhaustion reaches else. A break skips it, and jumps within else belong to the enclosing loop. */
function loop(
  body: PythonBody,
  otherwise: readonly Statement[],
  exhausted: Bound,
  emit: (label: IrLabelId) => void,
): void {
  const { builder } = body;
  const continueLabel = builder.freshLoopLabel();
  const breakLabel = otherwise.length && exhausted ? builder.freshLoopLabel() : continueLabel;
  const breaks: Bound[] = [];
  const write = (): void => {
    body.loops.push({ continueLabel, breakLabel, breaks });
    emit(continueLabel);
    body.loops.pop();
    body.bound = exhausted;
    lowerStatements(body, otherwise, true);
  };
  if (breakLabel === continueLabel) write();
  else builder.emitLabeledBlock({ label: breakLabel, body: builder.collectBodyInstrs(write) });
  body.bound = breaks.reduce(meet, body.bound);
}

/** How a `for` counts, in a variable of its own that the loop's body cannot reach. */
interface Counting {
  readonly kind: "i32" | "f64";
  readonly start: IrValueId;
  goesOn(count: IrValueId): IrValueId;
  next(count: IrValueId): IrValueId;
  value(count: IrValueId): PythonValue;
}

function counted(
  body: PythonBody,
  { target, body: statements, otherwise, position }: StatementOf<"for">,
  counting: Counting,
): void {
  const name = nameOf(target);
  const { builder } = body;
  const slot = builder.declareSlot(`${name}$count`, { kind: counting.kind });
  builder.emitSlotWrite(slot, counting.start);
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = counting.goesOn(builder.emitSlotRead(slot));
  });
  loop(body, otherwise, body.bound, (loopLabel) => {
    const code = builder.collectBodyInstrs(() => {
      // When else returns, the loop variable can escape along a break.
      body.assign(name, counting.value(builder.emitSlotRead(slot)), { position }, !otherwise.length);
      lowerStatements(body, statements, true);
    });
    const update = builder.collectBodyInstrs(() =>
      builder.emitSlotWrite(slot, counting.next(builder.emitSlotRead(slot))),
    );
    builder.emitForLoop({ cond, condValue, body: code, update, loopLabel });
  });
}

function forRange(body: PythonBody, statement: StatementOf<"for">, call: ExpressionOf<"call">): void {
  const { builder } = body;
  if (call.args.length < 1 || call.args.length > 3 || call.keywords.length)
    refuse("range takes one to three arguments", call);
  const args = call.args.map((arg) => lowerAs(body, arg, "int", "an argument of range()"));
  const [start, stop] = args.length === 1 ? [intConstant(body, 0), args[0]!] : [args[0]!, args[1]!];
  const step = args[2] ?? intConstant(body, 1);
  const [first, last, by] = [rangeOf(start), rangeOf(stop), rangeOf(step)];
  const [mayRise, mayFall] = [by.max > 0, by.min < 0];
  const zero = floatConstant(body, 0);
  if (by.min <= 0 && by.max >= 0)
    body.failIf(builder.emitBinary("f64.eq", step.id, zero, irBool()), "_range_step_error");
  const rises = (count: IrValueId): IrValueId => builder.emitBinary("f64.lt", count, stop.id, irBool());
  const falls = (count: IrValueId): IrValueId => builder.emitBinary("f64.gt", count, stop.id, irBool());
  const range = {
    min: Math.max(-MAX_INT, mayFall ? Math.min(first.min, last.min + 1) : first.min),
    max: Math.min(MAX_INT, mayRise ? Math.max(first.max, last.max - 1) : first.max),
  };
  counted(body, statement, {
    kind: "f64",
    start: start.id,
    goesOn: (count) => {
      if (!mayFall) return rises(count);
      if (!mayRise) return falls(count);
      const up = builder.emitBinary("f64.gt", step.id, zero, irBool());
      return body.choose(
        "bool",
        up,
        () => rises(count),
        () => falls(count),
      ).id;
    },
    // A sum beyond the exact integers is beyond `stop` too, however it is rounded.
    next: (count) => builder.emitBinary("f64.add", count, step.id, F64),
    value: (id) => ({ type: "int", id, range }),
  });
}

interface RaisedError {
  readonly name: string;
  readonly message: PythonValue;
  /** The message, if it is a constant. */
  readonly constant?: string;
}

function raisedError(body: PythonBody, error: Expression, isWhole = false): RaisedError {
  const [callee, args, keywords] = error.kind === "call" ? [error.callee, error.args, error.keywords] : [error, [], []];
  if (callee.kind !== "name" || !(isWhole || EXCEPTIONS.has(callee.name)) || isOwnName(body, callee.name))
    return refuse("only a built-in exception can be raised", error);
  if (args.length > 1 || keywords.length) refuse("an exception takes one text", error);
  const { name } = callee;
  const given = args[0] ?? { kind: "str", value: "", position: error.position };
  const message = lowerAs(body, given, "str", "the text of an exception");
  return given.kind === "str" ? { name, message, constant: given.value } : { name, message };
}

/**
 * Write what tells the host that an exception ends the program, and answer its text: `ValueError: what is wrong`, as
 * Python's own report ends, without the colon if there is no message.
 */
function reported(body: PythonBody, { name, message, constant }: RaisedError, at: Node): PythonValue {
  const { builder } = body;
  const alone = (): IrValueId => builder.emitStringConst(name);
  const full = (): IrValueId => joined(body, [builder.emitStringConst(`${name}: `), message.id]).id;
  const known = constant === undefined ? undefined : constant ? `${name}: ${constant}` : name;
  const text: PythonValue =
    known === undefined
      ? body.choose("str", truth(body, message), full, alone)
      : { type: "str", id: builder.emitStringConst(known) };
  const length = known === undefined ? lengthOf(body, text, at) : intConstant(body, known.length);
  writeText(body, joined(body, [text.id, builder.emitStringConst(RAISED_MARK), textOf(body, length, at)]).id);
  return text;
}
