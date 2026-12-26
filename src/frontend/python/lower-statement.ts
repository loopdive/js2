// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements as IR. */
import type { IrInstr, IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { requireBound, requireMembers, requireSignature } from "./annotations.js";
import { type Bound, meet, type PythonBody, type PythonValue } from "./body.js";
import { LIBRARY } from "./builtins.js";
import { methodName } from "./classes.js";
import { elementAt, unpacked, withinLength } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { decided } from "./generic.js";
import { guarded } from "./handlers.js";
import { isOwnName, lowerAs, lowerCall, lowerCondition, lowerExpression, operated } from "./lower-expression.js";
import { floatConstant, intConstant, MAX_INT, rangeOf } from "./numbers.js";
import { raise } from "./raising.js";
import type { ClassDefinition, Expression, ExpressionOf, Node, Statement, StatementOf } from "./syntax.js";
import { isForeignField, targetOf, targetType } from "./targets.js";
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
      const definition = body.module.definition(local);
      if (definition?.kind === "class") bindClass(body, definition);
      else body.bind(local);
    }
  },
  import: (body, at, nested) => {
    if (body.owner || nested) refuse(NESTED_IMPORT, at);
    if (!Object.hasOwn(LIBRARY, at.module) && !body.module.library(at.module))
      refuse(`the module '${at.module}' is not supported`, at);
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
    if (isPattern(target)) {
      assignEach(body, target, value, !nested);
      return;
    }
    const lowered = annotation
      ? lowerAs(body, value, body.typeNamed(annotation), "the value", isForeignField(body, target))
      : valueFor(body, target, value);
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
  if: (body, { condition, then, otherwise }, nested) => {
    const known = decided(body, condition);
    if (known !== undefined) {
      lowerStatements(body, known ? then : otherwise, nested);
      return;
    }
    const cond = lowerCondition(body, condition);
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
      condValue = lowerCondition(body, condition);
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
    const range = callOf(body, iterable, "range");
    if (range) return forRange(body, statement, range, false);
    const [turned] = callOf(body, iterable, "reversed")?.args ?? [];
    const falling = turned && callOf(body, turned, "range");
    if (falling) return forRange(body, statement, falling, true);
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
    const { returns, owner, builder, inferred } = body;
    if (!owner) return refuse("'return' outside of a function", at);
    if (inferred) {
      inferred.add(at.value && at.value.kind !== "none" ? lowerExpression(body, at.value).type : "None", at);
      builder.emitEarlyReturn(null);
    } else if (returns !== "None") {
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
  raise: (body, statement) => raise(body, statement),
  try: (body, statement) => guarded(body, statement, (nested) => lowerStatements(body, nested, true)),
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

const isPattern = (target: Expression): target is ExpressionOf<"tuple" | "list"> =>
  target.kind === "tuple" || target.kind === "list";

/** `a, b = value`: all values first, then the targets from left to right. */
function assignEach(
  body: PythonBody,
  { elements, position }: ExpressionOf<"tuple" | "list">,
  value: Expression,
  once: boolean,
): void {
  // Two literals of the same length need no tuple between them.
  if (value.kind === "tuple" && value.elements.length === elements.length) {
    const values = value.elements.map((each, index) => valueFor(body, elements[index]!, each));
    elements.forEach((each, index) => store(body, each, values[index]!, once));
  } else store(body, { kind: "tuple", elements, position }, lowerExpression(body, value), once);
}

/** The value of `value`, which is assigned to `target`. */
function valueFor(body: PythonBody, target: Expression, value: Expression): PythonValue {
  const known = targetType(body, target);
  return known ? lowerAs(body, value, known, "the value", isForeignField(body, target)) : lowerExpression(body, value);
}

/** Assign `value` to `target`, which can have parts that take its elements. */
function store(body: PythonBody, target: Expression, value: PythonValue, once: boolean): void {
  if (!isPattern(target)) {
    targetOf(body, target, once).write(value);
    return;
  }
  const { elements } = target;
  const values = unpacked(body, value, elements.length, target);
  elements.forEach((each, index) => store(body, each, values[index]!, once));
}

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

function counted(body: PythonBody, { target, body: statements }: StatementOf<"for">, counting: Counting): void {
  const { builder } = body;
  const slot = builder.declareSlot(`$count`, { kind: counting.kind });
  builder.emitSlotWrite(slot, counting.start);
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = counting.goesOn(builder.emitSlotRead(slot));
  });
  loop(body, body.bound, (loopLabel) => {
    const code = builder.collectBodyInstrs(() => {
      store(body, target, counting.value(builder.emitSlotRead(slot)), true);
      lowerStatements(body, statements, true);
    });
    const update = builder.collectBodyInstrs(() =>
      builder.emitSlotWrite(slot, counting.next(builder.emitSlotRead(slot))),
    );
    builder.emitForLoop({ cond, condValue, body: code, update, loopLabel });
  });
}

/** `expression`, if it calls Python's own function `name`. */
const callOf = (body: PythonBody, expression: Expression, name: string): ExpressionOf<"call"> | undefined =>
  expression.kind === "call" &&
  expression.callee.kind === "name" &&
  expression.callee.name === name &&
  !isOwnName(body, name)
    ? expression
    : undefined;

function forRange(
  body: PythonBody,
  statement: StatementOf<"for">,
  call: ExpressionOf<"call">,
  isReversed: boolean,
): void {
  const { builder } = body;
  if (call.args.length < 1 || call.args.length > 3 || call.keywords.length)
    refuse("range takes one to three arguments", call);
  const args = call.args.map((arg) => lowerAs(body, arg, "int", "an argument of range()"));
  let [start, stop] = args.length === 1 ? [intConstant(body, 0), args[0]!] : [args[0]!, args[1]!];
  let step = args[2] ?? intConstant(body, 1);
  if (isReversed) {
    if (args[2]) refuse("reversed() of a range with a step is not supported", call);
    // Without a check: one beyond the exact integers is still an exact number, and the loop does not give it.
    const before = (value: PythonValue): PythonValue => {
      const { min, max } = rangeOf(value);
      const id = builder.emitBinary("f64.sub", value.id, floatConstant(body, 1), F64);
      return { type: "int", id, range: { min: min - 1, max: max - 1 } };
    };
    [start, stop, step] = [before(stop), before(start), intConstant(body, -1)];
  }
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
