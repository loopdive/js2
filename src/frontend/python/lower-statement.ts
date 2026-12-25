// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements as IR. */
import type { IrInstr, IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { type Bound, meet, type PythonBody, type PythonValue } from "./body.js";
import { LIBRARY } from "./builtins.js";
import { methodName } from "./classes.js";
import { elementAt, joined, lengthOf, textOf, truth, withinLength } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { isOwnName, lowerAs, lowerCall, lowerExpression, operated } from "./lower-expression.js";
import { floatConstant, intConstant, MAX_INT, rangeOf } from "./numbers.js";
import { writeText } from "./runtime-calls.js";
import type { Expression, ExpressionOf, FunctionDefinition, Statement, StatementOf } from "./syntax.js";
import { targetOf, targetType } from "./targets.js";
import { F64, I32, isList } from "./types.js";

/** The exceptions whose message is the text they are raised with. */
const EXCEPTIONS: ReadonlySet<string> = new Set(
  "ArithmeticError AssertionError AttributeError Exception IndexError NotImplementedError OverflowError RuntimeError TypeError ValueError ZeroDivisionError".split(
    " ",
  ),
);
/**
 * Nothing can catch an exception yet, so each one ends the program, and the last thing in its output is the text of what
 * was raised, then this mark and the length of the text.
 */
export const RAISED_MARK = "\0";

/** `nested`: the statement stands inside another one, and what it assigns may not reach what follows. */
type Lower<K extends Statement["kind"]> = (body: PythonBody, statement: StatementOf<K>, nested: boolean) => void;

const LOWER: { readonly [K in Statement["kind"]]: Lower<K> } = {
  function: (body, at, nested) => {
    if (body.owner || nested) refuse("a function inside of another statement is not supported", at);
    evaluateSignature(body, at);
    body.bind(at.name);
  },
  class: (body, at, nested) => {
    if (body.owner || nested) refuse("a class inside of another statement is not supported", at);
    for (const { annotation } of at.fields) body.evaluate(annotation);
    for (const method of at.methods) {
      evaluateSignature(body, method);
      body.bind(methodName(at.name, method.name));
    }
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
  future: () => {},
  expression: (body, { value }) => {
    if (value.kind === "call") lowerCall(body, value);
    else lowerExpression(body, value);
  },
  assign: (body, { target, annotation, value }, nested) => {
    const known = annotation ? body.typeNamed(annotation) : targetType(body, target);
    const lowered = known ? lowerAs(body, value, known, "the value") : lowerExpression(body, value);
    targetOf(body, target, !nested).write(lowered);
    // In a function Python does not evaluate it.
    if (annotation && !body.owner) body.evaluate(annotation);
  },
  augmented: (body, { target, operator, value }) => {
    const place = targetOf(body, target, false);
    const old = place.read();
    if (isList(old.type)) refuse(`'${operator}=' on a list, which changes it in place, is not supported`, target);
    place.write(operated(body, operator, old, lowerExpression(body, value), target));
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
      body.shareInstance(at);
      builder.emitEarlyReturn(null);
    }
    body.bound = undefined;
  },
  raise: (body, { error }) => {
    const { builder } = body;
    const text = raisedText(body, error);
    const length = textOf(body, text.length ?? lengthOf(body, text, error), error);
    writeText(body, joined(body, [text.id, builder.emitStringConst(RAISED_MARK), length]).id);
    builder.emitThrow(builder.emitCoerceToExternref(text.id));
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

function evaluateSignature(body: PythonBody, { parameters, returns }: FunctionDefinition): void {
  for (const { annotation } of parameters) body.evaluate(annotation);
  if (returns) body.evaluate(returns);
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

/** `ValueError: what is wrong`, as Python's own report ends; without the colon if there is no text. */
function raisedText(body: PythonBody, error: Expression): PythonValue & { readonly length?: PythonValue } {
  const [callee, args, keywords] = error.kind === "call" ? [error.callee, error.args, error.keywords] : [error, [], []];
  if (callee.kind !== "name" || !EXCEPTIONS.has(callee.name) || isOwnName(body, callee.name))
    return refuse("only a built-in exception can be raised", error);
  if (args.length > 1 || keywords.length) refuse("an exception takes one text", error);
  const { builder } = body;
  const [given] = args;
  if (!given || given.kind === "str") {
    const text = given?.value ? `${callee.name}: ${given.value}` : callee.name;
    return {
      ...lowerExpression(body, { kind: "str", value: text, position: error.position }),
      length: intConstant(body, text.length),
    };
  }
  const text = lowerAs(body, given, "str", "the text of an exception");
  const full = (): IrValueId => joined(body, [builder.emitStringConst(`${callee.name}: `), text.id]).id;
  return body.choose("str", truth(body, text), full, () => builder.emitStringConst(callee.name));
}
