// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The code of a generator. A call of it runs up to the next `yield`, stores the variables in the iterator and returns.
 * The next one gets back to that place through the statements around it: each of them skips what has run already.
 */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { PythonBody } from "./body.js";
import { truthConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { asked, caught } from "./exception-values.js";
import { fieldsOf, type IteratorValue } from "./iterators.js";
import { goesOn } from "./library.js";
import { lowerAs, lowerExpression } from "./lower-expression.js";
import { eachStatement } from "./names.js";
import type { ExpressionOf, Statement } from "./syntax.js";
import { I32, irTypeOf } from "./types.js";

const START = 0;
const ENDED = -1;
const RUNNING = -2;

type Yield = Statement & { readonly kind: "expression"; readonly value: ExpressionOf<"yield"> };

const isYield = (statement: Statement): statement is Yield =>
  statement.kind === "expression" && statement.value.kind === "yield";

function yieldsIn(statements: readonly Statement[]): readonly Yield[] {
  const found: Yield[] = [];
  eachStatement(statements, (statement) => {
    if (isYield(statement)) found.push(statement);
  });
  return found;
}

export class Suspension {
  private readonly fields: ReturnType<typeof fieldsOf>;
  /** The numbers of the `yield`s, in the order of the text. */
  private readonly places: ReadonlyMap<Statement, number>;
  /** The slot with the place that the code still has to get back to; `START` once it is there. */
  private readonly place: number;
  /** The slot with the place that this call began at. */
  private readonly entry: number;
  private heldCount = 0;

  constructor(
    private readonly body: PythonBody,
    private readonly iterator: IteratorValue,
    statements: readonly Statement[],
  ) {
    this.fields = fieldsOf(body, iterator);
    this.places = new Map(yieldsIn(statements).map((statement, index) => [statement, index + 1]));
    this.place = body.builder.declareSlot("$place", { kind: "i32" });
    this.entry = body.builder.declareSlot("$entry", { kind: "i32" });
  }

  /** Emit the whole code of the generator, which `lower` emits up to its end. */
  run(lower: () => void): void {
    const { body, fields, place, entry } = this;
    const { builder, module } = body;
    builder.emitSlotWrite(place, fields.place());
    builder.emitSlotWrite(entry, builder.emitSlotRead(place));
    body.rarely(this.isPlace("i32.lt_s", START), () => {
      body.rarely(this.isPlace("i32.eq", RUNNING), () => body.runPrelude("_generator_runs"));
      builder.emitEarlyReturn(truthConstant(body, false).id);
    });
    fields.setPlace(this.number(RUNNING));
    const whole = (): void => {
      lower();
      if (body.bound) this.end();
    };
    if (module.canHandle) this.endedByException(whole);
    else whole();
  }

  /** An exception ends the iterator, but not one of Python itself; and `StopIteration` does not leave a generator as such. */
  private endedByException(lower: () => void): void {
    const { body, fields } = this;
    const { builder, module } = body;
    const payloadSlot = builder.declareSlot("$raised", { kind: "externref" });
    const code = builder.collectBodyInstrs(lower);
    const handling = builder.collectBodyInstrs(() => {
      if (goesOn(module.name)) this.goBack();
      else fields.setPlace(this.number(ENDED));
      const name = asked(body, caught(body, payloadSlot), "_get_name", NOWHERE).id;
      body.rarely(builder.emitStringEq(name, builder.emitStringConst("StopIteration"), false), () => {
        // The iterators of Python itself, such as that of map(), just let it through, which ends the loop over them.
        if (module.origin === "program") body.runPrelude("_generator_stops");
        else builder.emitEarlyReturn(truthConstant(body, false).id);
      });
      builder.emitThrow(builder.emitSlotRead(payloadSlot));
    });
    builder.emitTry({ body: code, catchClause: { payloadSlot, body: handling } });
  }

  /** The next call begins where this one did. */
  private goBack(): void {
    this.fields.setPlace(this.body.builder.emitSlotRead(this.entry));
  }

  /** Leave the code for good. */
  end(): void {
    this.fields.setPlace(this.number(ENDED));
    this.leave();
  }

  /** `raise StopIteration` in the iterators of Python itself: there is no value for now. */
  pause(): void {
    this.goBack();
    this.leave();
  }

  private leave(): void {
    this.body.builder.emitEarlyReturn(truthConstant(this.body, false).id);
    this.body.bound = undefined;
  }

  /** Whether there is a `yield` in `statements`. */
  isIn(statements: readonly Statement[]): boolean {
    return this.lastIn(statements) !== START;
  }

  private lastIn(statements: readonly Statement[]): number {
    return Math.max(START, ...yieldsIn(statements).map((each) => this.places.get(each)!));
  }

  /** Lower `statements`, some of which have a `yield`: `lower` takes one that this place is in, or that runs anyway. */
  lower(statements: readonly Statement[], lower: (statement: Statement) => void): void {
    const { body } = this;
    const last = statements.map((statement) => this.isIn([statement])).lastIndexOf(true);
    statements.forEach((statement, index) => {
      if (!body.bound) return;
      const run = (): void => (isYield(statement) ? this.yield(statement) : lower(statement));
      if (index >= last) run();
      else this.when(this.isPlace("i32.le_s", this.lastIn([statement])), run);
    });
  }

  /** The condition of a statement with a `yield`: whether to run `inside`, which can be the way back to its place. */
  condition(inside: readonly Statement[], lower: () => IrValueId): IrValueId {
    return this.body.choose("bool", this.isBack, lower, () => this.isPlace("i32.le_s", this.lastIn(inside))).id;
  }

  /** Run what `lower` emits, unless the code is on its way back to a place behind it. */
  unlessReturning(lower: () => void): void {
    this.when(this.isBack, lower);
  }

  /** Keep the iterator that `lower` makes beyond the next `yield`; answers its reader. */
  held(lower: () => IteratorValue): () => IteratorValue {
    const name = `$${this.heldCount++}`;
    let type!: IteratorValue["type"];
    this.unlessReturning(() => {
      const iterator = lower();
      type = iterator.type;
      this.fields.write(name, iterator);
    });
    return () => this.fields.read(name, type) as IteratorValue;
  }

  private yield(statement: Yield): void {
    const { body, fields } = this;
    const { builder } = body;
    const { value = { kind: "none", position: statement.position }, isFrom } = statement.value;
    if (isFrom) refuse("'yield from' is only supported as a statement of its own", statement);
    const slots = body.slots;
    const suspended = builder.collectBodyInstrs(() => {
      const { element } = this.iterator.type;
      fields.give(element ? lowerAs(body, value, element, "the value of 'yield'") : lowerExpression(body, value));
      for (const { name, type, slot } of slots) fields.write(name, body.readSlot(type, slot));
      fields.setPlace(this.number(this.places.get(statement)!));
      builder.emitEarlyReturn(truthConstant(body, true).id);
    });
    const resumed = builder.collectBodyInstrs(() => {
      for (const { name, type, slot } of slots) body.writeSlot(slot, fields.read(name, type));
      builder.emitSlotWrite(this.place, this.number(START));
    });
    builder.emitIfStmt({ cond: this.isBack, then: suspended, else: resumed });
  }

  private when(cond: IrValueId, lower: () => void): void {
    const then = this.body.builder.collectBodyInstrs(lower);
    this.body.builder.emitIfStmt({ cond, then, else: [] });
  }

  /** Whether the code is at the place where it goes on, and so runs as any other. */
  private get isBack(): IrValueId {
    return this.isPlace("i32.eq", START);
  }

  private isPlace(operator: "i32.eq" | "i32.lt_s" | "i32.le_s", other: number): IrValueId {
    const { builder } = this.body;
    return builder.emitBinary(operator, builder.emitSlotReadAs(this.place, I32), this.number(other), irTypeOf("bool"));
  }

  private number(value: number): IrValueId {
    return this.body.builder.emitConst({ kind: "i32", value }, I32);
  }
}

const NOWHERE = { position: { line: 0, column: 0 } };
