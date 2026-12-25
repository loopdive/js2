// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A program that clang has translated to LLVM's IR, with the C library of our own that it calls. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrFuncRef } from "../../ir/core/value-references.js";
import type { IrValueId } from "../../ir/core/nodes.js";
import { STACK_ALIGNMENT } from "../addressed-module.js";
import { ARGUMENT_SIZE } from "../c/frame.js";
import { CModule } from "../c/module.js";
import type { TranslationUnit } from "../c/syntax.js";
import type { NumberKind as Carrier } from "../../ir/core/machine-operators.js";
import { alignedTo, irTypeOf } from "../machine-code.js";
import { carrierOf, Numbers } from "../rust/numbers.js";
import { calledIntrinsic } from "./intrinsics.js";
import { type Layout, UnsupportedLlvmError } from "./layout.js";
import { FunctionBody, type FunctionHome } from "./lower-function.js";
import { writeInitial } from "./static-data.js";
import type { Instruction, LlvmFunction, LlvmModule, LlvmType } from "./syntax.js";
import { type Ids, isGlobal, knownInteger } from "./values.js";

type Of<K extends Instruction["kind"]> = Extract<Instruction, { kind: K }>;

/** What our C library has under another name, because the function is an operator of C there. */
const OWN_NAME = "__own_";
const POSITION = { file: "<llvm>", line: 1, column: 1 };
const NODE = { position: POSITION };
const I32 = irTypeOf("i32");

export class LlvmProgram extends CModule {
  private readonly translated = new Map<string, IrFuncRef>();
  private readonly addresses = new Map<string, number>();

  /** `numberOf`: what stands for a function whose address the program takes. */
  constructor(
    private readonly llvm: LlvmModule,
    readonly layout: Layout,
    private readonly library: readonly TranslationUnit[],
    fileName: string,
    private readonly numberOf: (name: string) => number | undefined,
  ) {
    super(library, fileName);
  }

  protected override functionElsewhere(name: string): IrFuncRef | undefined {
    const definition = this.llvm.functions.get(name);
    if (!definition?.blocks) return undefined;
    let ref = this.translated.get(name);
    if (!ref) {
      const position = { line: definition.line, column: 1 };
      ref = this.placeFunction({ name, position, result: this.resultOf(definition.returns) }, (builder) =>
        this.write(definition, builder),
      );
      this.translated.set(name, ref);
    }
    return ref;
  }

  private resultOf(type: LlvmType): Carrier | undefined {
    const [leaf, ...others] = this.layout.leavesOf(type);
    if (others.length) throw new UnsupportedLlvmError("a function that returns several numbers");
    return leaf && carrierOf(leaf.kind);
  }

  private write(definition: LlvmFunction, builder: IrFunctionBuilder): void {
    const { layout } = this;
    const numbers = new Numbers(builder);
    const parameters = definition.parameters.map((parameter) => ({
      ...parameter,
      ids: layout
        .leavesOf(parameter.type)
        .map(({ kind }) => builder.addParam(`arg${parameter.name}`, irTypeOf(carrierOf(kind)))),
    }));
    // The library gives `main` the arguments of the program, also where it takes none.
    if (definition.name === "main")
      for (let count = parameters.length; count < 2; count++) builder.addParam("unused", I32);
    builder.openBlock();
    const frame = new Frame(this, definition, numbers);
    const body = new FunctionBody(frame, definition, definition.blocks!, numbers);
    for (const { name, ids, byValue } of parameters)
      body.values.setParameter(name, byValue ? [frame.copyOf(byValue, ids[0]!)] : ids);
    if (definition.name === "main")
      for (const name of this.constructors()) builder.emitCall(this.callee(name).ref, [], null);
    body.write();
    builder.terminate({ kind: "unreachable" });
  }

  address(name: string): number {
    const known = this.addresses.get(name) ?? this.numberOf(name);
    if (known !== undefined) return known;
    const variable = this.llvm.globals.get(name);
    if (!variable) throw new UnsupportedLlvmError(`the address of the function ${name}`);
    if (!variable.initializer) {
      const placed = this.variable(name, this.library[0]!);
      if (!placed) throw new UnsupportedLlvmError(`the variable ${name}, which the program does not have`);
      this.addresses.set(name, placed.address);
      return placed.address;
    }
    const { type, initializer: operand, alignment } = variable;
    const bytes = new Uint8Array(this.layout.sizeOf(type));
    const address = this.data.reserve(bytes.length, Math.max(alignment, this.layout.alignmentOf(type)));
    // Known before the start value is read, which can name the variable.
    this.addresses.set(name, address);
    writeInitial(this.layout, new DataView(bytes.buffer), { type, operand }, (other) => this.address(other));
    this.data.fillWith(address, bytes);
    return address;
  }

  /** What gives the variables of the program their first values, in the order in which it has to run. */
  private constructors(): string[] {
    const list = this.llvm.globals.get("llvm.global_ctors")?.initializer;
    if (list?.kind !== "aggregate") return [];
    const rows = list.items.map(({ operand }) => {
      const [priority, begins] = operand.kind === "aggregate" ? operand.items : [];
      if (!priority || !begins || !isGlobal(begins.operand))
        throw new UnsupportedLlvmError("a constructor of variables that is not a function");
      return { priority: knownInteger(priority)!, name: begins.operand.name };
    });
    return rows.sort((a, b) => a.priority - b.priority).map(({ name }) => name);
  }

  /** A function of the program, or of the library. */
  callee(name: string): { ref: IrFuncRef; variadicBehind: number | undefined } {
    const own = this.functionElsewhere(name);
    if (own) return { ref: own, variadicBehind: undefined };
    const [unit] = this.library;
    const found = this.functionType(OWN_NAME + name, unit!) ? OWN_NAME + name : name;
    if (!this.functionType(found, unit!)) throw new UnsupportedLlvmError(`the function ${name}`);
    const { ref, type } = this.function(found, unit!, NODE);
    return { ref, variadicBehind: type.variadic ? type.parameters.length : undefined };
  }
}

/** The part of the stack that a call of a function has. The arguments of calls that take any number lie at its start. */
class Frame implements FunctionHome {
  readonly layout: Layout;
  private readonly offsets = new Map<Of<"allocate">, number>();
  private readonly before: IrValueId | undefined;
  private readonly base: IrValueId | undefined;
  private copied: number;

  constructor(
    private readonly program: LlvmProgram,
    { blocks, parameters }: LlvmFunction,
    private readonly numbers: Numbers,
  ) {
    this.layout = program.layout;
    const statements = blocks!.flatMap((block) => block.statements);
    const passed = statements.map(({ instruction }) =>
      instruction.kind === "call" ? instruction.arguments.length : 0,
    );
    let size = usesRest(program, statements) ? Math.max(0, ...passed) * ARGUMENT_SIZE : 0;
    const place = (bytes: number, alignment: number): number => {
      const offset = alignedTo(alignment, size);
      size = offset + bytes;
      return offset;
    };
    for (const { instruction } of statements)
      if (instruction.kind === "allocate") {
        const count = instruction.count ? knownInteger(instruction.count) : 1;
        if (count === undefined) throw new UnsupportedLlvmError("a variable whose size is not known");
        this.offsets.set(instruction, place(count * this.layout.sizeOf(instruction.type), instruction.alignment));
      }
    this.copied = alignedTo(STACK_ALIGNMENT, size);
    for (const { byValue } of parameters) if (byValue) size = this.copied + this.roomFor(byValue, size - this.copied);
    if (size === 0) return;
    const { builder } = numbers;
    this.before = builder.emitGlobalGet(program.stackPointer, I32);
    this.base = numbers.binary("sub", "i32", this.before, numbers.word(alignedTo(STACK_ALIGNMENT, size)));
    builder.emitGlobalSet(program.stackPointer, this.base);
  }

  /** The room for the copies of parameters, which lie one after the other. */
  private roomFor(type: LlvmType, before: number): number {
    return alignedTo(STACK_ALIGNMENT, Math.max(0, before)) + alignedTo(STACK_ALIGNMENT, this.layout.sizeOf(type));
  }

  /** The function can change its parameter, and the caller must not see that. */
  copyOf(type: LlvmType, address: IrValueId): IrValueId {
    const to = this.numbers.moved(this.base!, this.copied);
    this.copied += this.roomFor(type, 0);
    this.numbers.builder.emitMemoryBulk("copy", to, address, this.numbers.word(this.layout.sizeOf(type)));
    return to;
  }

  addressOf(name: string, numbers: Numbers): IrValueId {
    return numbers.word(this.program.address(name));
  }

  allocate(_body: FunctionBody, allocation: Of<"allocate">): IrValueId {
    return this.numbers.moved(this.base!, this.offsets.get(allocation)!);
  }

  call(body: FunctionBody, call: Of<"call">): Ids {
    if (!isGlobal(call.callee)) throw new UnsupportedLlvmError("a call of a pointer to a function");
    const { name } = call.callee;
    if (name.startsWith("llvm.")) {
      const ids = calledIntrinsic(body, name, call);
      if (ids) return ids;
      throw new UnsupportedLlvmError(`the function ${name}`);
    }
    const { ref, variadicBehind } = this.program.callee(name);
    const { builder } = this.numbers;
    const named = call.arguments.slice(0, variadicBehind);
    const passed = named.flatMap((argument) => body.values.read(argument));
    if (variadicBehind !== undefined) passed.push(this.rest(body, call.arguments.slice(variadicBehind)));
    const [leaf] = this.layout.leavesOf(call.returns);
    const id = builder.emitCall(ref, passed, leaf ? irTypeOf(carrierOf(leaf.kind)) : null);
    return id === null ? [] : [id];
  }

  /** The address of the arguments behind the named ones. */
  private rest(body: FunctionBody, values: Of<"call">["arguments"]): IrValueId {
    values.forEach((value, index) =>
      body.store(value.type, this.base!, body.values.read(value), index * ARGUMENT_SIZE),
    );
    return values.length ? this.base! : this.numbers.word(0);
  }

  leave(_body: FunctionBody, [result]: Ids): void {
    const { builder } = this.numbers;
    if (this.before !== undefined) builder.emitGlobalSet(this.program.stackPointer, this.before);
    builder.emitEarlyReturn(result ?? null);
  }

  trap(): void {
    this.numbers.builder.emitRawWasm([{ op: "unreachable" }], 0);
  }
}

function usesRest(program: LlvmProgram, statements: readonly { readonly instruction: Instruction }[]): boolean {
  return statements.some(
    ({ instruction }) =>
      instruction.kind === "call" &&
      isGlobal(instruction.callee) &&
      !instruction.callee.name.startsWith("llvm.") &&
      program.callee(instruction.callee.name).variadicBehind !== undefined,
  );
}
