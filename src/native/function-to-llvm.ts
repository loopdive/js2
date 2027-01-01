// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// One WebAssembly function as one LLVM function. The operand stack disappears: an operand is an LLVM value, and where
// branches meet, a `phi` picks it. Locals are memory on the stack, which LLVM's first pass turns into values.
//
// An exception is a value in the global `thrown`. A call that may throw is followed by a test that jumps to the
// innermost handler, or returns to a caller that tests in turn. Entering a `try` costs nothing.

import type { BranchHint } from "../emit/branch-hint-section.js";
import { GC, OP, SIMD } from "../emit/opcodes.js";
import type { GlobalWalks } from "./global-walks.js";
import { CodeReader } from "./code-reader.js";
import {
  type DecodedFunction,
  heapType,
  type NativeModule,
  NativeUnsupportedError,
  type Signature,
  type ValueType,
  valueType,
} from "./decode-module.js";
import { ATOMIC_FENCE, EXPLICIT_MEMORY } from "../link/instructions.js";
import { blockType, catchClause, opensBlock, skipImmediates } from "./immediates.js";
import { ATOMIC_OPERATIONS, atomicAccess } from "./atomic-operations.js";
import { LLVM_TYPES, number, zero } from "./llvm-constants.js";
import { type LlvmFunction, outlined } from "./llvm-definitions.js";
import type { Cell, Lines, Machine } from "./machine.js";
import { checkedCallee, tableEntry } from "./native-machine.js";
import { RARELY, type Trap, trap, USUALLY, VECTOR } from "./llvm-library.js";
import { MEMORY_OPERATIONS, type MemoryOperation, NUMERIC_OPERATIONS, type Operation } from "./numeric-operations.js";
import { given, received } from "./handed-arguments.js";
import { resultType } from "./signature-text.js";
import { type StackCheck, stackCheckBody } from "./stack-check.js";
import type { StableGlobalNames } from "./stable-names.js";
import {
  LANE_OPERATIONS,
  LANES_IN_MEMORY,
  VECTOR_LOADS,
  type VectorLoad,
  VECTOR_OPERATIONS,
} from "./vector-operations.js";

/** What a function has to know about the module around it. */
export interface ModuleNames {
  readonly walks?: GlobalWalks;
  readonly stackCheck?: StackCheck;
  readonly module: NativeModule;
  readonly inlineSites: ReadonlySet<number> | undefined;
  readonly machine: Machine;
  /** How functions with this signature are called. */
  readonly convention: (type: number) => "fastcc" | "tailcc";
  /** With the `@` in front. */
  readonly functionName: (index: number) => string;
  readonly globals: Pick<StableGlobalNames, "of" | "usedBy">;
  /** Equal signatures have equal ids, from 1; a call through a table compares them. */
  readonly signatureId: (type: number) => number;
  /** The value of a global that never changes. */
  readonly constant: (index: number) => string | undefined;
  readonly mayThrow: (index: number) => boolean;
  readonly signatureMayThrow: (type: number) => boolean;
  /** What LLVM should know about an access to this memory. */
  readonly aliases: (memory: number) => string;
}

type Place = { memory: number; offset: number };

/** An operand: an LLVM value or constant, or an `i1` that stands for the `i32` 0 or 1. */
interface Operand {
  readonly type: ValueType;
  readonly value: string;
  readonly test?: true;
}
/** What a condition usually is, where that is known. */
type Usually = BranchHint["usually"] | undefined;
interface Incoming {
  readonly from: string;
  readonly values: readonly string[];
}
interface Label {
  readonly kind: "function" | "block" | "loop" | "if" | "try";
  readonly name: string;
  /** The operands that a branch to this label takes along. */
  readonly carried: readonly ValueType[];
  readonly incoming: Incoming[];
  readonly results: readonly ValueType[];
  readonly params: readonly Operand[];
  readonly height: number;
  readonly handler?: string;
  /** Of a loop: the values at its start, and the line in front of which they are defined. */
  readonly start?: { readonly names: readonly string[]; readonly line: number };
  /** An if goes straight to its end on false unless we encounter an else. */
  fork?: { readonly line: number; readonly from: string; readonly condition: string; readonly usually: Usually };
}

/** A call of a function that takes and answers nothing. */
export const plainCall = ({ convention, functionName, module }: ModuleNames, index: number): string =>
  `call ${convention(module.functionTypes[index]!)} void ${functionName(index)}()`;

export function functionToLlvm(names: ModuleNames, index: number, fn: DecodedFunction): LlvmFunction {
  return new FunctionTranslation(names, index, fn).translate();
}

class FunctionTranslation {
  readonly #names: ModuleNames;
  readonly #machine: Machine;
  readonly #writer: Lines = {
    emit: (line) => this.#emit(line),
    define: (text) => this.#define(text),
    trapIf: (condition, reason) => this.#trapIf(condition, reason),
    memory: (index) => this.#memory(index),
  };
  readonly #index: number;
  readonly #type: number;
  readonly #signature: Signature;
  readonly #localTypes: readonly ValueType[];
  readonly #code: CodeReader;
  readonly #usually: DecodedFunction["usually"];
  readonly #lines: string[] = [];
  readonly #handlers: string[] = [];
  readonly #memories = new Set<number>();
  readonly #traps = new Set<Trap>();
  readonly #labels: Label[] = [];
  /** What the locals hold here, as far as this stretch of code has read or written them. */
  readonly #held = new Map<number, Operand>();
  // Only a read after a join needs storage. Keep the positions of earlier writes until we know.
  readonly #slots = new Set<number>();
  readonly #writes: { local: number; line: number; value: string }[] = [];
  #stack: Operand[] = [];
  #next = 0;
  #block = "entry";
  #unwinds = false;

  constructor(names: ModuleNames, index: number, fn: DecodedFunction) {
    this.#names = names;
    this.#machine = names.machine;
    this.#index = index;
    this.#type = fn.type;
    this.#signature = names.module.types[fn.type]!;
    this.#localTypes = [...this.#signature.params, ...fn.locals];
    this.#code = new CodeReader(names.module.bytes, fn.start);
    this.#usually = fn.usually;
  }

  translate(): LlvmFunction {
    const check = this.#names.stackCheck;
    const { params, results } = this.#signature;
    const parameters = received(this.#signature, this.#machine.handed);
    const type = resultType(this.#signature);
    const head = `${this.#names.convention(this.#type)} ${type} ${this.#names.functionName(this.#index)}(${parameters.text})`;
    if (check?.deeper === this.#index) return { head, body: stackCheckBody(plainCall(this.#names, check.overflow)) };
    this.#labels.push({
      kind: "function",
      name: "end",
      carried: results,
      incoming: [],
      results,
      params: [],
      height: 0,
    });
    const initial = (i: number) => (i < params.length ? `%p${i}` : zero(this.#localTypes[i]!));
    this.#localTypes.forEach((type, i) => this.#held.set(i, { type, value: initial(i) }));
    while (this.#labels.length) this.#instruction(this.#code.byte());
    for (const { local, line, value } of this.#writes) {
      if (this.#slots.has(local))
        this.#lines[line] = `  store ${LLVM_TYPES[this.#localTypes[local]!]} ${value}, ptr %v${local}`;
    }
    const locals = [...this.#slots].flatMap((i) => {
      const type = LLVM_TYPES[this.#localTypes[i]!];
      return [`  %v${i} = alloca ${type}`, `  store ${type} ${initial(i)}, ptr %v${i}`];
    });
    // A memory never moves, so its start is read once.
    const memories = [...this.#memories].map(
      (memory) => `  %m${memory} = load ptr, ptr @memory${memory}, !invariant.load !1`,
    );
    const stops = [...this.#traps].flatMap((reason) => [
      `${trapLabel(reason)}:`,
      ...trap(reason).map((line) => `  ${line}`),
    ]);
    const unwind = this.#unwinds ? ["unwind:", `  ret ${type}${type === "void" ? "" : " zeroinitializer"}`] : [];
    const body = [...parameters.lines, ...locals, ...memories, ...this.#lines, ...this.#handlers, ...unwind, ...stops];
    return { head, body: ["entry:", ...body].join("\n") };
  }

  #global(index: number): Cell {
    return { global: this.#names.globals.usedBy(this.#index, index) };
  }

  // Values

  #emit(line: string): void {
    this.#lines.push(`  ${line}`);
  }
  #define(text: string): string {
    const name = `%t${this.#next++}`;
    this.#lines.push(`  ${name} = ${text}`);
    return name;
  }
  #push(type: ValueType, value: string): void {
    this.#stack.push({ type, value });
  }
  #pushNew(type: ValueType, text: string): void {
    this.#push(type, this.#define(text));
  }
  #operand(): Operand {
    return this.#stack.pop()!;
  }
  #value({ value, test }: Operand): string {
    return test ? this.#define(`zext i1 ${value} to i32`) : value;
  }
  #pop(): string {
    return this.#value(this.#operand());
  }
  #popOperands(count: number): Operand[] {
    return count ? this.#stack.splice(-count) : [];
  }
  #popMany(count: number): string[] {
    return this.#popOperands(count).map((operand) => this.#value(operand));
  }
  /** Pops a number as an `i1`: whether it is not 0. */
  #condition(): string {
    const operand = this.#operand();
    return operand.test ? operand.value : this.#define(`icmp ne i32 ${operand.value}, 0`);
  }
  #operate({ operands, result, text, test }: Operation): void {
    const value = this.#define(text(...this.#popMany(operands.length)));
    this.#stack.push({ type: result, value, ...(test && { test }) });
  }
  #read(local: number): void {
    let held = this.#held.get(local);
    if (!held) {
      const type = this.#localTypes[local]!;
      this.#slots.add(local);
      held = { type, value: this.#define(`load ${LLVM_TYPES[type]}, ptr %v${local}`) };
      this.#held.set(local, held);
    }
    this.#stack.push(held);
  }
  #write(local: number, value: string): void {
    const type = this.#localTypes[local]!;
    this.#writes.push({ local, value, line: this.#lines.length });
    this.#lines.push("");
    this.#held.set(local, { type, value });
  }
  #memory(index: number): string {
    this.#memories.add(index);
    return `%m${index}`;
  }

  // Control

  #label(depth: number): Label {
    return this.#labels[this.#labels.length - 1 - depth]!;
  }
  /** Starts a block. `joined` says whether other code than the lines above can lead to it. */
  #start(name: string, joined: boolean): void {
    this.#lines.push(`${name}:`);
    this.#block = name;
    if (joined) this.#held.clear();
  }
  #fresh(): string {
    return `n${this.#next++}`;
  }
  /** What the module says about the condition of the instruction whose first byte was read last. */
  #hint(): Usually {
    return this.#usually.get(this.#code.pos - 1);
  }
  #fork(condition: string, holds: string, fails: string, usually: Usually): string {
    const weights = usually === undefined ? "" : `, ${usually ? USUALLY : RARELY}`;
    return `  br i1 ${condition}, label %${holds}, label %${fails}${weights}`;
  }
  /** Leaves for `target` when the `i1` holds, and carries on here otherwise. */
  #leaveIf(condition: string, target: string, usually: Usually): void {
    const next = this.#fresh();
    this.#lines.push(this.#fork(condition, target, next, usually));
    this.#start(next, false);
  }
  #trapIf(condition: string, reason: Trap): void {
    this.#traps.add(reason);
    this.#leaveIf(condition, trapLabel(reason), 0);
  }
  #arrive(target: Label, values: readonly string[], from = this.#block): void {
    // For a void block we only need to know whether any branch targets its end.
    if (target.carried.length || !target.incoming.length) target.incoming.push({ from, values });
  }
  #branch(target: Label, values: readonly string[]): void {
    this.#arrive(target, values);
    this.#emit(`br label %${target.name}`);
  }
  /** Where a thrown exception goes from here: the name of a block. */
  #unwind(from = this.#labels.length - 1): string {
    for (let i = from; i >= 0; i--) {
      const { handler } = this.#labels[i]!;
      if (handler) return handler;
    }
    this.#unwinds = true;
    return "unwind";
  }

  #enter(kind: Label["kind"], { params, results }: Signature, handler?: string): Label {
    const id = this.#next++;
    const given = this.#popOperands(params.length).map((operand) => ({
      type: operand.type,
      value: this.#value(operand),
    }));
    const loops = kind === "loop";
    const starts = params.map((_, i) => `%s${id}_${i}`);
    const label: Label = {
      kind,
      name: `L${id}`,
      carried: loops ? params : results,
      incoming: [],
      results,
      params: given,
      height: this.#stack.length,
      ...(handler && { handler }),
      ...(loops && { start: { names: starts, line: this.#lines.length + 2 } }),
    };
    this.#labels.push(label);
    if (loops) {
      this.#branch(
        label,
        given.map(({ value }) => value),
      );
      this.#start(label.name, true);
      // Keeps the place of the definitions: which branches lead here is known at the loop's end.
      this.#lines.push("");
      starts.forEach((name, i) => this.#push(params[i]!, name));
    } else this.#stack.push(...given);
    return label;
  }
  /** The end of a block; `reached` says whether the code before it runs into it. */
  #leave(reached: boolean): void {
    const label = this.#labels.pop()!;
    if (label.kind === "loop") {
      const { names, line } = label.start!;
      this.#lines[line] = names.map((name, i) => `  ${name} = ${phi(label, i)}`).join("\n");
      if (reached) return;
      // Nothing gets here; what follows still needs values.
      this.#start(`U${this.#next++}`, true);
      this.#stack.length = label.height;
      label.results.forEach((type) => this.#push(type, zero(type)));
      return;
    }
    if (label.fork) {
      const { from, line, condition, usually } = label.fork;
      this.#lines[line] = this.#fork(condition, `T${label.name}`, label.name, usually);
      this.#arrive(
        label,
        label.params.map(({ value }) => value),
        from,
      );
    }
    // A block without other predecessors just continues here, keeping the stack and known locals.
    if (reached && !label.incoming.length) {
      if (label.kind === "function") this.#return();
      return;
    }
    if (reached) this.#branch(label, this.#popMany(label.results.length));
    this.#start(label.name, true);
    this.#stack.length = label.height;
    label.results.forEach((type, i) =>
      label.incoming.length ? this.#pushNew(type, phi(label, i)) : this.#push(type, zero(type)),
    );
    if (label.kind === "function") this.#return();
  }
  #return(): void {
    const { results } = this.#signature;
    if (results.length === 0) {
      this.#emit("ret void");
      return;
    }
    const values = this.#popMany(results.length);
    const type = resultType(this.#signature);
    if (values.length === 1) {
      this.#emit(`ret ${type} ${values[0]}`);
      return;
    }
    let whole = "undef";
    values.forEach((value, i) => {
      whole = this.#define(`insertvalue ${type} ${whole}, ${LLVM_TYPES[results[i]!]} ${value}, ${i}`);
    });
    this.#emit(`ret ${type} ${whole}`);
  }
  /** Nothing runs up to the end of this block: reads over it. */
  #unreachable(): void {
    let depth = 0;
    for (;;) {
      const op = this.#code.byte();
      if (opensBlock(op)) depth++;
      else if (op === OP.end && depth-- === 0) {
        this.#leave(false);
        return;
      } else if (op === OP.else && depth === 0) {
        this.#otherwise(false);
        return;
      }
      skipImmediates(this.#code, op);
    }
  }
  #otherwise(reached: boolean): void {
    const label = this.#labels.at(-1)!;
    if (reached) this.#branch(label, this.#popMany(label.results.length));
    const { line, condition, usually } = label.fork!;
    this.#lines[line] = this.#fork(condition, `T${label.name}`, `E${label.name}`, usually);
    label.fork = undefined;
    this.#start(`E${label.name}`, true);
    this.#stack.length = label.height;
    this.#stack.push(...label.params);
  }

  #tryTable(): void {
    const type = blockType(this.#code, this.#names.module.types);
    const handler = `H${this.#next++}`;
    const outside = this.#labels.length - 1;
    const lines = this.#handlers;
    let block = handler;
    let open = true;
    lines.push(`${handler}:`, `  %${handler}_tag = ${this.#machine.read("thrown tag", "i32")}`);
    this.#code.repeat(() => {
      const { depth, tag, withReference } = catchClause(this.#code);
      if (!open) return;
      const target = this.#label(depth);
      if (tag !== undefined) {
        const name = `${block}_${tag}`;
        lines.push(
          `  %${name}_is = icmp eq i32 %${handler}_tag, ${tag + 1}`,
          `  br i1 %${name}_is, label %${name}, label %${name}_not`,
          `${name}:`,
        );
        block = name;
      }
      const values = tag === undefined ? [] : this.#payload(tag, block);
      if (withReference) {
        this.#refuse(OP.throw_ref);
        values.push(`%${block}_whole`);
        lines.push(`  %${block}_whole = load %exception, ptr @thrown`);
      }
      this.#arrive(target, values, block);
      lines.push(`  ${this.#machine.write("thrown tag", "i32", "0")}`, `  br label %${target.name}`);
      if (tag === undefined) open = false;
      else {
        block = `${block}_not`;
        lines.push(`${block}:`);
      }
    });
    if (open) lines.push(`  br label %${this.#unwind(outside)}`);
    this.#enter("try", type, handler);
  }
  /** Reads what an exception of this tag carries, in a handler. */
  #payload(tag: number, block: string): string[] {
    const { params } = this.#names.module.types[this.#names.module.tags[tag]!]!;
    return params.map((type, i) => {
      const name = `%${block}_value${i}`;
      this.#handlers.push(`  ${name} = ${this.#machine.read({ payload: i }, carried(type))}`);
      return name;
    });
  }

  // Calls

  #call(called: number, callee: string, throws: boolean, tail: boolean): void {
    const signature = this.#names.module.types[called]!;
    const { params, results } = signature;
    const operands = this.#popMany(params.length);
    const type = resultType(signature);
    const convention = this.#names.convention(called);
    if (tail) {
      // More than fit in registers everywhere: LLVM cannot leave them where the caller's caller expects them.
      if (results.length > 3) throw new NativeUnsupportedError("a tail call with more than three results");
      const call = { caller: this.#signature, called: signature, convention, callee, operands };
      const text = this.#machine.tailCall(this.#writer, call);
      if (results.length) this.#emit(`ret ${type} ${this.#define(text)}`);
      else {
        this.#emit(text);
        this.#emit("ret void");
      }
      this.#unreachable();
      return;
    }
    const own = given(signature, operands, this.#machine.handed);
    own.lines.forEach((line) => this.#emit(line));
    const inline = this.#names.inlineSites?.has(this.#code.pos) && !outlined(callee) ? " alwaysinline" : "";
    const call = `call ${convention} ${type} ${callee}(${own.text})${inline}`;
    let result = "";
    if (results.length) result = this.#define(call);
    else this.#emit(call);
    if (throws) {
      const tag = this.#define(this.#machine.read("thrown tag", "i32"));
      this.#leaveIf(this.#define(`icmp ne i32 ${tag}, 0`), this.#unwind(), 0);
    }
    if (results.length === 1) {
      this.#push(results[0]!, result);
      return;
    }
    results.forEach((of, i) => this.#pushNew(of, `extractvalue ${type} ${result}, ${i}`));
  }
  #direct(tail: boolean): void {
    const index = this.#code.u32();
    const names = this.#names;
    this.#call(names.module.functionTypes[index]!, names.functionName(index), names.mayThrow(index), tail);
  }
  #indirect(tail: boolean): void {
    const type = this.#code.u32();
    const callee = this.#machine.callee(this.#writer, this.#code.u32(), this.#pop(), type);
    this.#call(type, callee, this.#names.signatureMayThrow(type), tail);
  }
  #throughReference(type: number, tail: boolean): void {
    const callee = checkedCallee(this.#writer, this.#pop(), this.#names.signatureId(type));
    this.#call(type, callee, this.#names.signatureMayThrow(type), tail);
  }

  #entry(index: string): string {
    return tableEntry(this.#writer, this.#names.module, this.#code.u32(), index);
  }

  // Instructions

  #refuse(op: number): void {
    const what = this.#machine.refused.get(op);
    if (what !== undefined) throw new NativeUnsupportedError(what);
  }
  #instruction(op: number): void {
    this.#refuse(op);
    const numeric = this.#numeric(op);
    if (numeric) {
      // A test of a test: `!(a < b)`.
      if (op === OP.i32_eqz && this.#stack.at(-1)!.test) {
        const value = this.#define(`xor i1 ${this.#operand().value}, true`);
        this.#stack.push({ type: "i32", value, test: true });
        return;
      }
      this.#operate(numeric);
      return;
    }
    const memory = MEMORY_OPERATIONS[op];
    if (memory) {
      this.#access(memory);
      return;
    }
    const { module } = this.#names;
    switch (op) {
      case OP.unreachable:
        this.#stop("unreachable");
        this.#unreachable();
        return;
      case OP.nop:
        return;
      case OP.block:
        this.#enter("block", blockType(this.#code, module.types));
        return;
      case OP.loop:
        this.#enter("loop", blockType(this.#code, module.types));
        return;
      case OP.if: {
        const usually = this.#hint();
        const type = blockType(this.#code, module.types);
        const condition = this.#condition();
        const label = this.#enter("if", type);
        label.fork = { from: this.#block, line: this.#lines.length, condition, usually };
        this.#lines.push("");
        this.#start(`T${label.name}`, false);
        return;
      }
      case OP.else:
        this.#otherwise(true);
        return;
      case OP.throw: {
        const tag = this.#code.u32();
        const { params } = module.types[module.tags[tag]!]!;
        this.#popMany(params.length).forEach((value, i) =>
          this.#emit(this.#machine.write({ payload: i }, carried(params[i]!), value)),
        );
        this.#emit(this.#machine.write("thrown tag", "i32", String(tag + 1)));
        this.#emit(`br label %${this.#unwind()}`);
        this.#unreachable();
        return;
      }
      case OP.throw_ref: {
        const value = this.#pop();
        const tag = this.#define(`extractvalue %exception ${value}, 0`);
        this.#trapIf(this.#define(`icmp eq i32 ${tag}, 0`), "null reference");
        this.#emit(`store %exception ${value}, ptr @thrown`);
        this.#emit(`br label %${this.#unwind()}`);
        this.#unreachable();
        return;
      }
      case OP.end:
        this.#leave(true);
        return;
      case OP.br: {
        const target = this.#label(this.#code.u32());
        this.#branch(target, this.#popMany(target.carried.length));
        this.#unreachable();
        return;
      }
      case OP.br_if: {
        const usually = this.#hint();
        const target = this.#label(this.#code.u32());
        const condition = this.#condition();
        // They stay on the stack for the case that the branch is not taken.
        const kept = this.#popMany(target.carried.length);
        kept.forEach((value, i) => this.#push(target.carried[i]!, value));
        this.#arrive(target, kept);
        this.#leaveIf(condition, target.name, usually);
        return;
      }
      case OP.br_table: {
        const targets = this.#code.list(() => this.#code.u32()).map((depth) => this.#label(depth));
        const otherwise = this.#label(this.#code.u32());
        const selector = this.#pop();
        const values = this.#popMany(otherwise.carried.length);
        this.#arrive(otherwise, values);
        const cases = targets.flatMap((target, i) => {
          if (target === otherwise) return [];
          // One entry for every way that leads there, also for several from the same block.
          this.#arrive(target, values);
          return `i32 ${i}, label %${target.name}`;
        });
        this.#emit(`switch i32 ${selector}, label %${otherwise.name} [${cases.join(" ")}]`);
        this.#unreachable();
        return;
      }
      case OP.return:
        this.#branch(this.#labels[0]!, this.#popMany(this.#signature.results.length));
        this.#unreachable();
        return;
      case OP.call:
      case OP.return_call:
        this.#direct(op === OP.return_call);
        return;
      case OP.call_indirect:
      case OP.return_call_indirect:
        this.#indirect(op === OP.return_call_indirect);
        return;
      case OP.call_ref:
      case OP.return_call_ref:
        this.#throughReference(this.#code.u32(), op === OP.return_call_ref);
        return;
      case OP.drop:
        this.#operand();
        return;
      case 0x1c: // select with a type
        this.#code.repeat(() => valueType(this.#code));
        this.#select();
        return;
      case OP.select:
        this.#select();
        return;
      case OP.try_table:
        this.#tryTable();
        return;
      case OP.local_get:
        this.#read(this.#code.u32());
        return;
      case OP.local_set:
        this.#write(this.#code.u32(), this.#pop());
        return;
      case OP.local_tee: {
        const type = this.#stack.at(-1)!.type;
        const value = this.#pop();
        this.#write(this.#code.u32(), value);
        this.#push(type, value);
        return;
      }
      case OP.global_get: {
        const index = this.#code.u32();
        const { type } = module.globals[index]!;
        if (index === this.#names.stackCheck?.level) {
          this.#push(type, "0");
          return;
        }
        const walk = this.#names.walks?.read(this.#names, this.#index, this.#code, index);
        if (walk) this.#emit(walk);
        else
          this.#push(type, this.#names.constant(index) ?? this.#define(this.#machine.read(this.#global(index), type)));
        return;
      }
      case OP.global_set: {
        const index = this.#code.u32();
        const value = this.#pop();
        if (index !== this.#names.stackCheck?.level)
          this.#emit(this.#machine.write(this.#global(index), module.globals[index]!.type, value));
        return;
      }
      case OP.table_get:
        this.#pushNew("funcref", `load %function_ref, ptr ${this.#entry(this.#pop())}`);
        return;
      case OP.table_set: {
        const [index, value] = this.#popMany(2);
        this.#emit(`store %function_ref ${value}, ptr ${this.#entry(index!)}`);
        return;
      }
      case OP.memory_size:
        this.#pushNew("i32", this.#machine.pages(this.#code.u32()));
        return;
      case OP.memory_grow: {
        const more = this.#pop();
        this.#pushNew("i32", this.#machine.grow(this.#code.u32(), more));
        return;
      }
      case OP.i32_const:
        this.#push("i32", number("i32", this.#code.signed()));
        return;
      case OP.i64_const:
        this.#push("i64", number("i64", this.#code.signed()));
        return;
      case OP.f32_const:
        this.#push("f32", number("f32", this.#code.littleEndian(4)));
        return;
      case OP.f64_const:
        this.#push("f64", number("f64", this.#code.littleEndian(8)));
        return;
      case OP.ref_null: {
        const type = heapType(this.#code);
        this.#push(type, zero(type));
        return;
      }
      case OP.ref_is_null: {
        const value = this.#define(`icmp eq ${this.#identity(this.#operand())}, 0`);
        this.#stack.push({ type: "i32", value, test: true });
        return;
      }
      case OP.ref_func:
        this.#push("funcref", functionReference(this.#names, this.#code.u32()));
        return;
      case OP.ref_as_non_null:
        this.#trapIf(this.#define(`icmp eq ${this.#identity(this.#stack.at(-1)!)}, 0`), "null reference");
        return;
      case GC.prefix:
        this.#referenceTest(this.#code.u32());
        return;
      case OP.misc_prefix:
        this.#bulk(this.#code.u32());
        return;
      case OP.simd_prefix:
        this.#vector(this.#code.u32());
        return;
      case OP.atomic_prefix:
        this.#atomic(this.#code.u32());
        return;
    }
    throw new NativeUnsupportedError(`the instruction 0x${op.toString(16)}`);
  }
  /** CPython tests a C function pointer before choosing which indirect call to make. */
  #referenceTest(op: number): void {
    if (op !== GC.ref_test && op !== GC.ref_test_null)
      throw new NativeUnsupportedError(`the GC instruction 0x${op.toString(16)}`);
    const type = Number(this.#code.signed());
    if (type < 0) throw new NativeUnsupportedError("ref.test of an abstract heap type");
    // All indexed types the decoder admits are final function types. Zero is reserved for null.
    const signature = this.#identity(this.#operand());
    let value = this.#define(`icmp eq ${signature}, ${this.#names.signatureId(type)}`);
    if (op === GC.ref_test_null) {
      const empty = this.#define(`icmp eq ${signature}, 0`);
      value = this.#define(`or i1 ${value}, ${empty}`);
    }
    this.#stack.push({ type: "i32", value, test: true });
  }
  #numeric(op: number): Operation | undefined {
    return this.#machine.numbers.get(op) ?? NUMERIC_OPERATIONS.get(op);
  }
  #stop(reason: Trap): void {
    this.#traps.add(reason);
    this.#emit(`br label %${trapLabel(reason)}`);
  }
  /** Type and value of the number in a reference that is 0 for the null reference. */
  #identity({ type, value }: Operand): string {
    if (type === "externref") return `i64 ${value}`;
    return `i32 ${this.#define(`extractvalue ${LLVM_TYPES[type]} ${value}, ${type === "funcref" ? 1 : 0}`)}`;
  }

  #select(): void {
    const condition = this.#condition();
    const { type } = this.#stack.at(-1)!;
    const [whenTrue, whenFalse] = this.#popMany(2);
    const llvm = LLVM_TYPES[type];
    this.#pushNew(type, `select i1 ${condition}, ${llvm} ${whenTrue}, ${llvm} ${whenFalse}`);
  }
  /** The memory and the constant offset behind a memory instruction. */
  #place(): Place {
    const flags = this.#code.u32();
    const memory = flags & EXPLICIT_MEMORY ? this.#code.u32() : 0;
    return { memory, offset: this.#code.u32() };
  }
  #address({ memory, offset }: Place, address: string): string {
    return this.#machine.address(this.#writer, memory, offset, address);
  }
  #isShared({ memory }: Place): boolean | undefined {
    return this.#names.module.memories[memory]!.shared;
  }
  /** A shared load can be a polling loop (e.g. wasi-libc's allocator). Preserve each access
   * even when it is unaligned and the Wasm instruction does not request atomic ordering. */
  #memoryOperand(place: Place, address: string, value: string): string {
    const qualifier = this.#isShared(place) ? "volatile " : "";
    const at = this.#address(place, address);
    return `${qualifier}${value}, ptr ${at}, align 1${this.#names.aliases(place.memory)}`;
  }
  #load(type: string, place: Place, address: string): string {
    return this.#define(`load ${this.#memoryOperand(place, address, type)}`);
  }
  #store(type: string, value: string, place: Place, address: string): void {
    this.#emit(`store ${this.#memoryOperand(place, address, `${type} ${value}`)}`);
  }
  #access({ type, stored, extend, store }: MemoryOperation): void {
    const place = this.#place();
    const whole = LLVM_TYPES[type];
    if (!store && this.#code.peek() === OP.drop && !this.#isShared(place)) {
      // Nobody asks for the value, so the load is there to have it at hand later (`compactor.ts`).
      this.#code.byte();
      this.#emit(`call void @llvm.prefetch.p0(ptr ${this.#address(place, this.#pop())}, i32 0, i32 3, i32 1)`);
      return;
    }
    if (!store) {
      const value = this.#load(stored ?? whole, place, this.#pop());
      stored ? this.#pushNew(type, `${extend} ${stored} ${value} to ${whole}`) : this.#push(type, value);
      return;
    }
    const [address, value] = this.#popMany(2);
    const part = stored ? this.#define(`trunc ${whole} ${value} to ${stored}`) : value!;
    this.#store(stored ?? whole, part, place, address!);
  }

  #range(memory: number, at: string, length: string): string {
    return this.#machine.range(this.#writer, memory, at, length);
  }
  #bulk(op: number): void {
    this.#refuse(0xfc00 + op);
    const saturating = op < 8 && this.#numeric(0xfc00 + op);
    if (saturating) {
      this.#operate(saturating);
      return;
    }
    switch (op) {
      case 8:
      case 10:
      case 11:
        this.#bulkMemory(op);
        return;
      case 9:
        this.#emit(`store i32 0, ptr @data${this.#code.u32()}_size`);
        return;
      case 16:
        this.#push("i32", String(this.#names.module.tables[this.#code.u32()]!.min));
        return;
    }
    throw new NativeUnsupportedError(`the instruction 0xfc ${op}`);
  }

  #bulkMemory(op: 8 | 10 | 11): void {
    const [target, source, length] = this.#popMany(3) as [string, string, string];
    const type = this.#machine.byteCountType;
    // On ARM64 an i32 intrinsic can pass the high word of a packed load to a 64-bit libc call.
    const count = type === "i64" ? this.#define(`zext i32 ${length} to i64`) : length;
    if (op === 8) {
      // Only native programs support passive data segments.
      const segment = this.#code.u32();
      const memory = this.#code.u32();
      const from = this.#define(`zext i32 ${source} to i64`);
      const end = this.#define(`add i64 ${from}, ${count}`);
      const size = this.#define(`zext i32 ${this.#define(`load i32, ptr @data${segment}_size`)} to i64`);
      this.#trapIf(this.#define(`icmp ugt i64 ${end}, ${size}`), "data segment access out of bounds");
      const to = this.#range(memory, target, count);
      const at = this.#define(`getelementptr inbounds i8, ptr @data${segment}, i64 ${from}`);
      this.#emit(`call void @llvm.memcpy.p0.p0.i64(ptr ${to}, ptr ${at}, i64 ${count}, i1 false)`);
      return;
    }
    const to = this.#range(this.#code.u32(), target, count);
    if (op === 10) {
      const from = this.#range(this.#code.u32(), source, count);
      this.#emit(`call void @llvm.memmove.p0.p0.${type}(ptr ${to}, ptr ${from}, ${type} ${count}, i1 false)`);
    } else {
      const byte = this.#define(`trunc i32 ${source} to i8`);
      this.#emit(`call void @llvm.memset.p0.${type}(ptr ${to}, i8 ${byte}, ${type} ${count}, i1 false)`);
    }
  }

  /** An atomic instruction: LLVM's own in the one order of all threads, the waiting ones from the C beside the module. */
  #atomic(op: number): void {
    if (op === ATOMIC_FENCE) {
      if (this.#code.byte() !== 0) throw new NativeUnsupportedError("nonzero atomic.fence flags");
      this.#emit("fence seq_cst");
      return;
    }
    const operation = ATOMIC_OPERATIONS.get(op);
    if (!operation) throw new NativeUnsupportedError(`the instruction 0xfe ${op}`);
    const place = this.#place();
    // memory.atomic.wait32 traps on a private memory even when the expected value differs.
    if (op === 0x01 && !this.#names.module.memories[place.memory]!.shared) {
      this.#stop("atomic wait on unshared memory");
      this.#unreachable();
      return;
    }
    const [address, ...values] = this.#popMany(1 + operation.inputs);
    const result = atomicAccess(this.#writer, operation, this.#address(place, address!), values);
    if (operation.type) this.#push(operation.type, result);
    else this.#emit(result);
  }

  #vector(op: number): void {
    const operation = this.#machine.vectors.get(op) ?? VECTOR_OPERATIONS.get(op);
    if (operation) {
      this.#operate(operation);
      return;
    }
    const lane = LANE_OPERATIONS.get(op);
    if (lane) {
      this.#operate(lane(this.#code.byte()));
      return;
    }
    if (op === SIMD.v128_const) {
      this.#push("v128", number("v128", this.#code.littleEndian(16)));
      return;
    }
    if (op === SIMD.i8x16_shuffle) {
      const picked = Array.from({ length: 16 }, () => `i32 ${this.#code.byte()}`).join(", ");
      const [a, b] = this.#popMany(2);
      this.#pushNew("v128", `shufflevector ${VECTOR} ${a}, ${VECTOR} ${b}, <16 x i32> <${picked}>`);
      return;
    }
    if (op === SIMD.v128_store) {
      const place = this.#place();
      const [address, value] = this.#popMany(2);
      this.#store(VECTOR, value!, place, address!);
      return;
    }
    const load = VECTOR_LOADS.get(op);
    if (load) {
      const value = this.#load(load.stored, this.#place(), this.#pop());
      this.#push("v128", this.#widened(value, load));
      return;
    }
    if (op >= 0x54 && op <= 0x5b) {
      const { type, lane: of } = LANES_IN_MEMORY[op & 3]!;
      const place = this.#place();
      const index = this.#code.byte();
      const [address, vector] = this.#popMany(2);
      const lanes = this.#define(`bitcast ${VECTOR} ${vector} to ${type}`);
      if (op >= 0x58) {
        this.#store(of, this.#define(`extractelement ${type} ${lanes}, i32 ${index}`), place, address!);
        return;
      }
      const value = this.#load(of, place, address!);
      const changed = this.#define(`insertelement ${type} ${lanes}, ${of} ${value}, i32 ${index}`);
      this.#pushNew("v128", `bitcast ${type} ${changed} to ${VECTOR}`);
      return;
    }
    throw new NativeUnsupportedError(`the vector instruction 0xfd ${op}`);
  }
  #widened(value: string, { stored, then }: VectorLoad): string {
    if (!then) return value;
    if (typeof then === "object")
      return this.#define(
        `bitcast ${then.to} ${this.#define(`${then.extend} ${stored} ${value} to ${then.to}`)} to ${VECTOR}`,
      );
    const count = 128 / Number(stored.slice(1));
    const type = `<${count} x ${stored}>`;
    let lanes = this.#define(`insertelement ${type} zeroinitializer, ${stored} ${value}, i32 0`);
    if (then === "splat")
      lanes = this.#define(`shufflevector ${type} ${lanes}, ${type} zeroinitializer, <${count} x i32> zeroinitializer`);
    return this.#define(`bitcast ${type} ${lanes} to ${VECTOR}`);
  }
}

function phi({ carried, incoming }: Label, index: number): string {
  const ways = incoming.map(({ from, values }) => `[ ${values[index]}, %${from} ]`).join(", ");
  return `phi ${LLVM_TYPES[carried[index]!]} ${ways}`;
}
const trapLabel = (reason: Trap): string => reason.replace(/ /g, "_");

export function functionReference(names: ModuleNames, index: number): string {
  const id = names.signatureId(names.module.functionTypes[index]!);
  return `{ ptr ${names.functionName(index)}, i32 ${id} }`;
}

/** An exception's value lies in a slot of 64 bits. */
function carried(type: ValueType): ValueType {
  if (type === "v128" || type === "funcref" || type === "exnref")
    throw new NativeUnsupportedError(`an exception that carries a ${type}`);
  return type;
}
