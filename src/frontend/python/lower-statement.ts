// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements as IR. */
import type { IrInstr, IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { type Bound, meet, type PythonBody, type PythonValue } from "./body.js";
import { LIBRARY } from "./builtins.js";
import { elementAt, indexed, joined, storeElement, truth, withinLength } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { isOwnName, lowerAs, lowerCall, lowerExpression, operated } from "./lower-expression.js";
import { floatConstant, intConstant, MAX_INT, rangeOf } from "./numbers.js";
import { writeText } from "./runtime-calls.js";
import type { Expression, ExpressionOf, Statement, StatementOf } from "./syntax.js";
import { annotatedType, F64, I32 } from "./types.js";

/** The exceptions whose message is the text they are raised with. */
const EXCEPTIONS: ReadonlySet<string> = new Set(
  "ArithmeticError AssertionError Exception IndexError NotImplementedError OverflowError RuntimeError TypeError ValueError ZeroDivisionError".split(
    " ",
  ),
);
/**
 * Stands in the program's output in front of the text of what was raised. Nothing can catch an exception yet, so each
 * one ends the program, and its text is the last thing the host reads.
 */
export const RAISED_MARK = "\0";

/** `nested`: the statement stands inside another one, and what it assigns may not reach what follows. */
type Lower<K extends Statement["kind"]> = (body: PythonBody, statement: StatementOf<K>, nested: boolean) => void;

const LOWER: { readonly [K in Statement["kind"]]: Lower<K> } = {
  function: (body, at, nested) => {
    if (body.owner || nested) refuse("a function inside of another statement is not supported", at);
    body.bind(at.name);
  },
  import: (body, at, nested) => {
    if (body.owner || nested) refuse("an import inside of another statement is not supported", at);
    if (!Object.hasOwn(LIBRARY, at.module)) refuse(`the module '${at.module}' is not supported`, at);
    body.bind(at.module);
  },
  global: (body, at) => {
    if (!body.owner) refuse("'global' outside of a function has no effect and is not supported", at);
  },
  pass: () => {},
  expression: (body, { value }) => {
    if (value.kind === "call") lowerCall(body, value);
    else lowerExpression(body, value);
  },
  assign: (body, { target, annotation, value }, nested) => {
    const known = annotation
      ? annotatedType(annotation)
      : target.kind === "name"
        ? body.typeOf(target.name)
        : undefined;
    const lowered = known ? lowerAs(body, value, known, "the value") : lowerExpression(body, value);
    if (target.kind === "name") return body.assign(target.name, lowered, target, !nested);
    const { object, index } = elementTarget(target);
    storeElement(body, lowerExpression(body, object), lowerExpression(body, index), lowered, target);
  },
  augmented: (body, { target, operator, value }) => {
    if (target.kind === "name") {
      const result = operated(body, operator, body.read(target.name, target), lowerExpression(body, value), target);
      return body.assign(target.name, result, target, false);
    }
    const parts = elementTarget(target);
    const object = lowerExpression(body, parts.object);
    const index = lowerExpression(body, parts.index);
    const old = indexed(body, object, index, target);
    storeElement(body, object, index, operated(body, operator, old, lowerExpression(body, value), target), target);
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
  while: (body, { condition, body: statements }) => {
    const { builder } = body;
    let condValue!: IrValueId;
    const cond = builder.collectBodyInstrs(() => {
      condValue = truth(body, lowerExpression(body, condition));
    });
    const endless = condition.kind === "bool" && condition.value;
    loop(body, endless ? undefined : body.bound, (loopLabel) => {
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
    if (values.type !== "str" && !values.type.startsWith("list"))
      refuse(`a loop over ${values.type} is not supported`, iterable);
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
    if (returns === "None") {
      if (at.value && at.value.kind !== "none")
        refuse(`${owner.definition.name}() has to declare the type of what it returns: def f() -> int`, at);
      builder.emitEarlyReturn(null);
    } else if (!at.value) refuse(`${owner.definition.name}() has to return a value of type ${returns}`, at);
    else builder.emitEarlyReturn(lowerAs(body, at.value, returns, "the returned value").id);
    body.bound = undefined;
  },
  raise: (body, { error }) => {
    const { builder } = body;
    const text = raisedText(body, error);
    writeText(body, joined(body, [builder.emitStringConst(RAISED_MARK), text]).id);
    builder.emitThrow(builder.emitCoerceToExternref(text));
    body.bound = undefined;
  },
  break: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'break' outside loop", at);
    innermost.breaks.push(body.bound);
    body.builder.emitBrLabel(innermost.label, "break");
    body.bound = undefined;
  },
  continue: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'continue' not properly in loop", at);
    body.builder.emitBrLabel(innermost.label, "continue");
    body.bound = undefined;
  },
};

/** Translate `statements` up to the first that control does not get to. */
export function lowerStatements(body: PythonBody, statements: readonly Statement[], nested: boolean): void {
  for (const statement of statements) {
    if (!body.bound) return;
    (LOWER[statement.kind] as Lower<Statement["kind"]>)(body, statement, nested);
  }
}

const lowerBlock = (body: PythonBody, statements: readonly Statement[]): IrInstr[] =>
  body.builder.collectBodyInstrs(() => lowerStatements(body, statements, true));

function elementTarget(target: Expression): ExpressionOf<"index"> {
  return target.kind === "index" ? target : refuse("only a name or an element can be assigned", target);
}

/** Emit a loop, behind which `after` is bound besides what every `break` had bound. */
function loop(
  body: PythonBody,
  after: Bound,
  emit: (label: ReturnType<PythonBody["builder"]["freshLoopLabel"]>) => void,
): void {
  const label = body.builder.freshLoopLabel();
  const breaks: Bound[] = [];
  body.loops.push({ label, breaks });
  emit(label);
  body.loops.pop();
  body.bound = breaks.reduce(meet, after);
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
  { target, body: statements, position }: StatementOf<"for">,
  counting: Counting,
): void {
  const { builder } = body;
  const slot = builder.declareSlot(`${target}$count`, { kind: counting.kind });
  builder.emitSlotWrite(slot, counting.start);
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = counting.goesOn(builder.emitSlotRead(slot));
  });
  loop(body, body.bound, (loopLabel) => {
    const code = builder.collectBodyInstrs(() => {
      body.assign(target, counting.value(builder.emitSlotRead(slot)), { position }, true);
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

/** `ValueError: what is wrong`, as Python's own report ends. */
function raisedText(body: PythonBody, error: Expression): IrValueId {
  const call = error.kind === "call" ? error : undefined;
  const kind = call ? call.callee : error;
  if (
    kind.kind !== "name" ||
    !EXCEPTIONS.has(kind.name) ||
    isOwnName(body, kind.name) ||
    call?.keywords.length ||
    (call && call.args.length > 1)
  )
    return refuse("only a built-in exception with one text can be raised", error);
  const { builder } = body;
  const text = call?.args[0];
  if (!text) return builder.emitStringConst(kind.name);
  return joined(body, [
    builder.emitStringConst(`${kind.name}: `),
    lowerAs(body, text, "str", "the text of an exception").id,
  ]).id;
}
