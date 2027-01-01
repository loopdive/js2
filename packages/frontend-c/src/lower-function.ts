// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates the body of a C function. */
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrFunction, IrLabelId, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { STACK_ALIGNMENT } from "@loopdive/js2-core/frontend/addressed-module.js";
import { alignedTo, I32, irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import { Code, type CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import { completeType, type Frame, frameOf } from "./frame.js";
import { lowerStatements, returnedValue } from "./lower-statement.js";
import type { CModule } from "./module.js";
import { type Place, write } from "./places.js";
import { resolveJumps } from "./jumps.js";
import { spreadArrays } from "./spread-arrays.js";
import type { CallExpression, FunctionDefinition, NameExpression, TranslationUnit, Variable } from "./syntax.js";
import { type CType, describe, type FunctionType, isScalar, kindOf, sizeOf } from "./types.js";

/** What a statement or an expression of a function is translated with. */
export class FunctionBody {
  readonly code: Code;
  /** By `local`. */
  private readonly places = new Map<string, Place>();
  /** Where `break` and `continue` go; a `switch` only takes `break`. */
  readonly targets: { readonly break: IrLabelId; readonly continue?: IrLabelId }[] = [];
  /** The arguments behind the named ones, in a function that takes any number. */
  rest: IrValueId | undefined;
  private stackBefore: IrValueId | undefined;
  private base: IrValueId | undefined;

  constructor(
    readonly module: CModule,
    readonly unit: TranslationUnit,
    readonly returns: CType,
    builder: IrFunctionBuilder,
    private readonly frame: Frame,
    readonly destination?: IrValueId,
  ) {
    this.code = new Code(builder);
  }

  /** The address of the function's frame. Every call gives it a new one. */
  get frameBase(): IrValueId {
    return this.base!;
  }

  enter(): void {
    if (!this.frame.bytes.value && !this.frame.mayReturnStruct) return;
    const { builder } = this.code;
    this.stackBefore = builder.emitGlobalGet(this.module.stackPointer, I32);
    this.base = this.code.words("i32.sub", this.stackBefore, builder.emitConst(this.frame.bytes, I32));
    builder.emitGlobalSet(this.module.stackPointer, this.base);
  }

  /** Each call site owns its result until the full expression is done.
   * Finalize the frame-size constant as we discover the callees' types. */
  resultStorage(type: CType, at: CallExpression): IrValueId {
    const size = sizeOf(type) ?? refuse("incomplete result type", at);
    if (this.base === undefined) refuse("no caller frame for a struct result", at);
    const offset = this.frame.bytes.value;
    this.frame.bytes.value = alignedTo(STACK_ALIGNMENT, offset + size);
    return this.code.words("i32.add", this.frameBase, this.code.word(offset));
  }

  leave(): void {
    if (this.stackBefore !== undefined) this.code.builder.emitGlobalSet(this.module.stackPointer, this.stackBefore);
  }

  isSettled(variable: Variable): boolean {
    return this.frame.settled.has(variable);
  }
  /** `given` is what the variable is from its declaration on. */
  settle(variable: Variable, given: CValue): void {
    const { id } = this.code.converted(given, variable.type, variable);
    this.places.set(variable.local!, { type: variable.type, value: id });
  }

  declare(variable: Variable): Place {
    const { local, storage } = variable;
    const existing = this.places.get(local!);
    if (this.frame.hoisted.length && existing) return existing;
    if (storage === "extern") refuse("declare this outside of the function", variable);
    const place = storage === "static" ? this.fixed(this.module.place(variable, this.unit)) : this.automatic(variable);
    this.places.set(local!, place);
    return place;
  }

  private automatic(variable: Variable): Place {
    const type = completeType(variable);
    const offset = this.frame.offsets.get(variable);
    if (offset !== undefined) {
      if (sizeOf(type) === undefined) refuse(`the size of ${variable.name} is not known`, variable);
      return { type, address: this.frameBase, offset };
    }
    if (!isScalar(type)) refuse(`${describe(type)} is not the type of a variable`, variable);
    return { type, slot: this.code.builder.declareSlot(variable.name, { kind: kindOf(type) }) };
  }

  find({ name, local, position }: NameExpression): Place {
    const known = local === undefined ? undefined : this.places.get(local);
    if (known) return known;
    const variable =
      this.module.variable(name, this.unit) ?? this.module.functionAddress(name, this.unit, { position });
    if (!variable) refuse(`${name} is not declared`, { position });
    return this.fixed(variable);
  }

  private fixed({ type, address }: { readonly type: CType; readonly address: number }): Place {
    return { type, address: this.code.word(address), offset: 0 };
  }
}

/** The dispatcher and the functions it calls must agree on both hidden
 * arguments, including when a variadic function returns a struct. */
export function addParameters(builder: IrFunctionBuilder, type: FunctionType, names?: readonly Variable[]) {
  const destination = type.returns.kind === "struct" ? builder.addParam("result", I32) : undefined;
  const given = type.parameters.map((own, i) =>
    builder.addParam(names?.[i]?.name ?? "arg" + i, isScalar(own) ? irTypeOf(kindOf(own)) : I32),
  );
  const rest = type.variadic ? builder.addParam("...", I32) : undefined;
  return { destination, given, rest };
}

export function lowerFunction(
  module: CModule,
  unit: TranslationUnit,
  written: FunctionDefinition,
  builder: IrFunctionBuilder,
): IrFunction {
  const jumps = resolveJumps(written);
  const definition = jumps ?? spreadArrays(written);
  const { type, parameters } = definition;
  const frame = frameOf(
    definition,
    (called) => (unit.variables.has(called) ? undefined : module.functionType(called, unit)),
    !!jumps,
  );
  const { destination, given, rest } = addParameters(builder, type, parameters);
  builder.openBlock();
  const body = new FunctionBody(module, unit, type.returns, builder, frame, destination);
  body.rest = rest;
  body.enter();
  for (const variable of frame.hoisted) body.declare(variable);
  const values = lowerBody(body, definition, given);
  builder.terminate(values ? { kind: "return", values } : { kind: "unreachable" });
  return builder.finish();
}

/** Answers what the function returns at its end; undefined where control does not get there. */
function lowerBody(
  body: FunctionBody,
  { parameters, body: statements = [], type: { returns } }: FunctionDefinition,
  given: readonly IrValueId[],
): readonly IrValueId[] | undefined {
  parameters.forEach((parameter, index) => {
    if (!parameter.name) return;
    const value: CValue = { type: parameter.type, id: given[index]! };
    if (body.isSettled(parameter)) body.settle(parameter, value);
    else write(body.code, body.declare(parameter), value, parameter);
  });
  // A function that returns at its end, and only there, can be copied to where it is called.
  const last = statements.at(-1);
  const end = last?.kind === "return" ? last : undefined;
  if (!lowerStatements(body, end ? statements.slice(0, -1) : statements)) return undefined;
  if (end) {
    const value = returnedValue(body, end);
    return value === null ? [] : [value];
  }
  body.leave();
  // What a function answers that ends without `return` is only defined for `main`.
  return isScalar(returns) ? [body.code.number(0, returns).id] : [];
}
