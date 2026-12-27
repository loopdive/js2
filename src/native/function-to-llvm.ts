// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// One WebAssembly function as one LLVM function. The operand stack disappears: an operand is an LLVM value, and where
// branches meet, a `phi` picks it. Locals are memory on the stack, which LLVM's first pass turns into values.
//
// An exception is a value in the global `thrown`. A call that may throw is followed by a test that jumps to the
// innermost handler, or returns to a caller that tests in turn. Entering a `try` costs nothing.

import type { BranchHint } from "../emit/branch-hint-section.js";
import { OP, SIMD } from "../emit/opcodes.js";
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
import { EXPLICIT_MEMORY } from "../link/instructions.js";
import { blockType, catchClause, opensBlock, skipImmediates } from "./immediates.js";
import { ATOMIC_OPERATIONS } from "./atomic-operations.js";
import { number, zero } from "./llvm-constants.js";
import type { LlvmFunction } from "./llvm-definitions.js";
import { RARELY, type Trap, trap, USUALLY, VECTOR } from "./llvm-library.js";
import type { StableGlobalNames } from "./stable-names.js";
import {
  LLVM_NUMBERS,
  MEMORY_OPERATIONS,
  type MemoryOperation,
  NUMERIC_OPERATIONS,
  type Operation,
} from "./numeric-operations.js";
import {
  LANE_OPERATIONS,
  LANES_IN_MEMORY,
  VECTOR_LOADS,
  type VectorLoad,
  VECTOR_OPERATIONS,
} from "./vector-operations.js";

export const LLVM_TYPES: Readonly<Record<ValueType, string>> = {
  ...LLVM_NUMBERS,
  funcref: "%function_ref",
  externref: "i64",
  exnref: "%exception",
};

/** What a function has to know about the module around it. */
export interface ModuleNames {
  readonly module: NativeModule;
  /** How functions with this signature are called. */
  readonly convention: (type: number) => "fastcc" | "tailcc";
  /** With the `@` in front. */
  readonly functionName: (index: number) => string;
  readonly globals: StableGlobalNames;
  /** Equal signatures have equal ids, from 1; a call through a table compares them. */
  readonly signatureId: (type: number) => number;
  /** The value of a global that never changes. */
  readonly constant: (index: number) => string | undefined;
  readonly mayThrow: (index: number) => boolean;
  readonly signatureMayThrow: (type: number) => boolean;
  /** What LLVM should know about an access to this memory. */
  readonly aliases: (memory: number) => string;
}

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
  otherwise?: true;
}

export function resultType({ results }: Signature): string {
  if (results.length === 0) return "void";
  return results.length === 1 ? LLVM_TYPES[results[0]!] : `{ ${results.map((type) => LLVM_TYPES[type]).join(", ")} }`;
}

export function parameters({ params }: Signature): string {
  return params.map((type, i) => `${LLVM_TYPES[type]} %p${i}`).join(", ");
}

export function functionToLlvm(names: ModuleNames, index: number, fn: DecodedFunction): LlvmFunction {
  return new FunctionTranslation(names, index, fn).translate();
}

class FunctionTranslation {
  readonly #names: ModuleNames;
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
  #stack: Operand[] = [];
  #next = 0;
  #block = "entry";
  #unwinds = false;

  constructor(names: ModuleNames, index: number, fn: DecodedFunction) {
    this.#names = names;
    this.#index = index;
    this.#type = fn.type;
    this.#signature = names.module.types[fn.type]!;
    this.#localTypes = [...this.#signature.params, ...fn.locals];
    this.#code = new CodeReader(names.module.bytes, fn.start);
    this.#usually = fn.usually;
  }

  translate(): LlvmFunction {
    const { params, results } = this.#signature;
    this.#labels.push({
      kind: "function",
      name: "end",
      carried: results,
      incoming: [],
      results,
      params: [],
      height: 0,
    });
    while (this.#labels.length) this.#instruction(this.#code.byte());
    const locals = this.#localTypes.flatMap((type, i) => [
      `  %v${i} = alloca ${LLVM_TYPES[type]}`,
      `  store ${LLVM_TYPES[type]} ${i < params.length ? `%p${i}` : zero(type)}, ptr %v${i}`,
    ]);
    // A memory never moves, so its start is read once.
    const memories = [...this.#memories].map(
      (memory) => `  %m${memory} = load ptr, ptr @memory${memory}, !invariant.load !1`,
    );
    const stops = [...this.#traps].flatMap((reason) => [
      `${trapLabel(reason)}:`,
      ...trap(reason).map((line) => `  ${line}`),
    ]);
    const type = resultType(this.#signature);
    const unwind = this.#unwinds ? ["unwind:", `  ret ${type}${type === "void" ? "" : " zeroinitializer"}`] : [];
    return {
      head: `${this.#names.convention(this.#type)} ${type} ${this.#names.functionName(this.#index)}(${parameters(this.#signature)})`,
      body: ["entry:", ...locals, ...memories, ...this.#lines, ...this.#handlers, ...unwind, ...stops].join("\n"),
    };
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
      held = { type, value: this.#define(`load ${LLVM_TYPES[type]}, ptr %v${local}`) };
      this.#held.set(local, held);
    }
    this.#stack.push(held);
  }
  #write(local: number, value: string): void {
    const type = this.#localTypes[local]!;
    this.#emit(`store ${LLVM_TYPES[type]} ${value}, ptr %v${local}`);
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
  #fork(condition: string, holds: string, fails: string, usually: Usually): void {
    const weights = usually === undefined ? "" : `, ${usually ? USUALLY : RARELY}`;
    this.#emit(`br i1 ${condition}, label %${holds}, label %${fails}${weights}`);
  }
  /** Leaves for `target` when the `i1` holds, and carries on here otherwise. */
  #leaveIf(condition: string, target: string, usually: Usually): void {
    const next = this.#fresh();
    this.#fork(condition, target, next, usually);
    this.#start(next, false);
  }
  #trapIf(condition: string, reason: Trap): void {
    this.#traps.add(reason);
    this.#leaveIf(condition, trapLabel(reason), 0);
  }
  #arrive(target: Label, values: readonly string[], from = this.#block): void {
    if (target.carried.length) target.incoming.push({ from, values });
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
    if (reached) this.#branch(label, this.#popMany(label.results.length));
    if (label.kind === "if" && !label.otherwise) {
      this.#start(`E${label.name}`, true);
      this.#branch(
        label,
        label.params.map(({ value }) => value),
      );
    }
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
    label.otherwise = true;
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
    lines.push(`${handler}:`, `  %${handler}_tag = load i32, ptr @thrown`);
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
        values.push(`%${block}_whole`);
        lines.push(`  %${block}_whole = load %exception, ptr @thrown`);
      }
      this.#arrive(target, values, block);
      lines.push("  store i32 0, ptr @thrown", `  br label %${target.name}`);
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
      this.#handlers.push(`  ${name} = load ${carriedType(type)}, ptr ${payloadSlot(i)}`);
      return name;
    });
  }

  // Calls

  #call(called: number, callee: string, throws: boolean, tail: boolean): void {
    const signature = this.#names.module.types[called]!;
    const { params, results } = signature;
    const values = this.#popMany(params.length);
    const operands = values.map((value, i) => `${LLVM_TYPES[params[i]!]} ${value}`).join(", ");
    const type = resultType(signature);
    const call = `call ${this.#names.convention(called)} ${type} ${callee}(${operands})`;
    if (tail) {
      // More than fit in registers everywhere: LLVM cannot leave them where the caller's caller expects them.
      if (results.length > 3) throw new NativeUnsupportedError("a tail call with more than three results");
      const text = `musttail ${call}`;
      if (results.length) this.#emit(`ret ${type} ${this.#define(text)}`);
      else {
        this.#emit(text);
        this.#emit("ret void");
      }
      this.#unreachable();
      return;
    }
    let result = "";
    if (results.length) result = this.#define(call);
    else this.#emit(call);
    if (throws) {
      const tag = this.#define("load i32, ptr @thrown");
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
    this.#call(
      this.#names.module.functionTypes[index]!,
      this.#names.functionName(index),
      this.#names.mayThrow(index),
      tail,
    );
  }
  #checked(type: number, code: string, signature: string, tail: boolean): void {
    const other = this.#define(`icmp ne i32 ${signature}, ${this.#names.signatureId(type)}`);
    this.#trapIf(other, "call of a null function or of one with another signature");
    this.#call(type, code, this.#names.signatureMayThrow(type), tail);
  }
  #indirect(tail: boolean): void {
    const type = this.#code.u32();
    const entry = this.#entry(this.#code.u32(), this.#pop());
    const signature = this.#define(`load i32, ptr ${this.#define(`getelementptr inbounds i8, ptr ${entry}, i64 8`)}`);
    this.#checked(type, this.#define(`load ptr, ptr ${entry}`), signature, tail);
  }
  #throughReference(type: number, tail: boolean): void {
    const reference = this.#pop();
    const signature = this.#define(`extractvalue %function_ref ${reference}, 1`);
    this.#checked(type, this.#define(`extractvalue %function_ref ${reference}, 0`), signature, tail);
  }
  /** The address of a table's entry. */
  #entry(table: number, index: string): string {
    const { min } = this.#names.module.tables[table]!;
    this.#trapIf(this.#define(`icmp uge i32 ${index}, ${min}`), "table access out of bounds");
    const wide = this.#define(`zext i32 ${index} to i64`);
    return this.#define(`getelementptr inbounds %function_ref, ptr @table${table}, i64 ${wide}`);
  }

  // Instructions

  #instruction(op: number): void {
    const numeric = NUMERIC_OPERATIONS.get(op);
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
        const { name } = this.#enter("if", type);
        this.#fork(condition, `T${name}`, `E${name}`, usually);
        this.#start(`T${name}`, false);
        return;
      }
      case OP.else:
        this.#otherwise(true);
        return;
      case OP.throw: {
        const tag = this.#code.u32();
        const { params } = module.types[module.tags[tag]!]!;
        this.#popMany(params.length).forEach((value, i) =>
          this.#emit(`store ${carriedType(params[i]!)} ${value}, ptr ${payloadSlot(i)}`),
        );
        this.#emit(`store i32 ${tag + 1}, ptr @thrown`);
        this.#emit(`br label %${this.#unwind()}`);
        this.#unreachable();
        return;
      }
      case 0x0a: {
        // throw_ref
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
        const constant = this.#names.constant(index);
        if (constant !== undefined) {
          this.#push(type, constant);
          return;
        }
        this.#pushNew(type, `load ${LLVM_TYPES[type]}, ptr ${this.#names.globals.usedBy(this.#index, index)}`);
        return;
      }
      case OP.global_set: {
        const index = this.#code.u32();
        this.#emit(
          `store ${LLVM_TYPES[module.globals[index]!.type]} ${this.#pop()}, ptr ${this.#names.globals.usedBy(this.#index, index)}`,
        );
        return;
      }
      case OP.table_get:
        this.#pushNew("funcref", `load %function_ref, ptr ${this.#entry(this.#code.u32(), this.#pop())}`);
        return;
      case OP.table_set: {
        const [index, value] = this.#popMany(2);
        this.#emit(`store %function_ref ${value}, ptr ${this.#entry(this.#code.u32(), index!)}`);
        return;
      }
      case OP.memory_size:
        this.#pushNew("i32", `load i32, ptr ${pagesOf(this.#code.u32())}`);
        return;
      case OP.memory_grow: {
        const more = this.#pop();
        this.#pushNew("i32", `call i32 @js2_memory_grow(ptr @memory${this.#code.u32()}, i32 ${more})`);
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
  #place(): { memory: number; offset: number } {
    const flags = this.#code.u32();
    const memory = flags & EXPLICIT_MEMORY ? this.#code.u32() : 0;
    return { memory, offset: this.#code.u32() };
  }
  /** `inbounds` holds for every address: a memory reserves whatever 32 bits and an offset can reach. */
  #address({ memory, offset }: { memory: number; offset: number }, address: string): string {
    const base = this.#memory(memory);
    if (!address.startsWith("%")) {
      const at = BigInt.asUintN(32, BigInt(address)) + BigInt(offset);
      return this.#define(`getelementptr inbounds i8, ptr ${base}, i64 ${at}`);
    }
    const wide = this.#define(`zext i32 ${address} to i64`);
    const at = this.#define(`getelementptr inbounds i8, ptr ${base}, i64 ${wide}`);
    return offset ? this.#define(`getelementptr inbounds i8, ptr ${at}, i64 ${offset}`) : at;
  }
  /** LLVM leaves a load out whose value nobody uses, and with it the trap of a bad address. */
  #load(type: string, place: { memory: number; offset: number }, address: string): string {
    return this.#define(
      `load ${type}, ptr ${this.#address(place, address)}, align 1${this.#names.aliases(place.memory)}`,
    );
  }
  #store(type: string, value: string, place: { memory: number; offset: number }, address: string): void {
    this.#emit(
      `store ${type} ${value}, ptr ${this.#address(place, address)}, align 1${this.#names.aliases(place.memory)}`,
    );
  }
  #access({ type, stored, extend, store }: MemoryOperation): void {
    const place = this.#place();
    const whole = LLVM_TYPES[type];
    if (!store) {
      const value = this.#load(stored ?? whole, place, this.#pop());
      stored ? this.#pushNew(type, `${extend} ${stored} ${value} to ${whole}`) : this.#push(type, value);
      return;
    }
    const [address, value] = this.#popMany(2);
    const part = stored ? this.#define(`trunc ${whole} ${value} to ${stored}`) : value!;
    this.#store(stored ?? whole, part, place, address!);
  }

  /** The address `length` bytes from `at`, after a test that all of them lie in the memory. */
  #range(memory: number, at: string, length: string): string {
    const first = this.#define(`zext i32 ${at} to i64`);
    const wide = this.#define(`zext i32 ${length} to i64`);
    const end = this.#define(`add i64 ${first}, ${wide}`);
    const pages = this.#define(`zext i32 ${this.#define(`load i32, ptr ${pagesOf(memory)}`)} to i64`);
    const size = this.#define(`shl i64 ${pages}, 16`);
    this.#trapIf(this.#define(`icmp ugt i64 ${end}, ${size}`), "memory access out of bounds");
    return this.#define(`getelementptr inbounds i8, ptr ${this.#memory(memory)}, i64 ${first}`);
  }
  #bulk(op: number): void {
    const saturating = op < 8 && NUMERIC_OPERATIONS.get(0xfc00 + op);
    if (saturating) {
      this.#operate(saturating);
      return;
    }
    switch (op) {
      case 8: {
        const segment = this.#code.u32();
        const memory = this.#code.u32();
        const [target, source, length] = this.#popMany(3) as [string, string, string];
        const from = this.#define(`zext i32 ${source} to i64`);
        const end = this.#define(`add i64 ${from}, ${this.#define(`zext i32 ${length} to i64`)}`);
        const size = this.#define(`zext i32 ${this.#define(`load i32, ptr @data${segment}_size`)} to i64`);
        this.#trapIf(this.#define(`icmp ugt i64 ${end}, ${size}`), "data segment access out of bounds");
        const to = this.#range(memory, target, length);
        const at = this.#define(`getelementptr inbounds i8, ptr @data${segment}, i64 ${from}`);
        this.#emit(`call void @llvm.memcpy.p0.p0.i32(ptr ${to}, ptr ${at}, i32 ${length}, i1 false)`);
        return;
      }
      case 9:
        this.#emit(`store i32 0, ptr @data${this.#code.u32()}_size`);
        return;
      case 10: {
        const target = this.#code.u32();
        const source = this.#code.u32();
        const [to, from, length] = this.#popMany(3) as [string, string, string];
        const first = this.#range(target, to, length);
        const second = this.#range(source, from, length);
        this.#emit(`call void @llvm.memmove.p0.p0.i32(ptr ${first}, ptr ${second}, i32 ${length}, i1 false)`);
        return;
      }
      case 11: {
        const memory = this.#code.u32();
        const [at, value, length] = this.#popMany(3) as [string, string, string];
        const first = this.#range(memory, at, length);
        const byte = this.#define(`trunc i32 ${value} to i8`);
        this.#emit(`call void @llvm.memset.p0.i32(ptr ${first}, i8 ${byte}, i32 ${length}, i1 false)`);
        return;
      }
      case 16:
        this.#push("i32", String(this.#names.module.tables[this.#code.u32()]!.min));
        return;
    }
    throw new NativeUnsupportedError(`the instruction 0xfc ${op}`);
  }

  /** An atomic instruction: LLVM's own in the one order of all threads, the waiting ones from the C beside the module. */
  #atomic(op: number): void {
    const operation = ATOMIC_OPERATIONS.get(op);
    if (!operation) throw new NativeUnsupportedError(`the instruction 0xfe ${op}`);
    const { type, bits, operands, text } = operation;
    const place = this.#place();
    const [address, ...values] = this.#popMany(1 + operands.length) as [string, ...string[]];
    const at = this.#address(place, address);
    if (bits > 8) {
      const low = this.#define(`and i64 ${this.#define(`ptrtoint ptr ${at} to i64`)}, ${bits / 8 - 1}`);
      this.#trapIf(
        this.#define(`icmp ne i64 ${low}, 0`),
        "atomic access to an address that is no multiple of its size",
      );
    }
    const result = text(at, values, (line) => this.#define(line));
    if (type) this.#push(type, result);
    else this.#emit(result);
  }

  #vector(op: number): void {
    const operation = VECTOR_OPERATIONS.get(op);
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
const pagesOf = (memory: number): string => `getelementptr inbounds (i8, ptr @memory${memory}, i64 8)`;

export function functionReference(names: ModuleNames, index: number): string {
  const id = names.signatureId(names.module.functionTypes[index]!);
  return `{ ptr ${names.functionName(index)}, i32 ${id} }`;
}

/** The type an exception's value has in its slot of 64 bits. */
function carriedType(type: ValueType): string {
  if (type === "v128" || type === "funcref" || type === "exnref")
    throw new NativeUnsupportedError(`an exception that carries a ${type}`);
  return LLVM_TYPES[type];
}
const payloadSlot = (slot: number): string => `getelementptr inbounds (i8, ptr @thrown, i64 ${8 + 8 * slot})`;
