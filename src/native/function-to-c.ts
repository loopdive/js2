// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// One WebAssembly function as one C function. The operand stack disappears: an operand is a C expression over
// variables until something could change what it reads, then it moves into a variable of its own.
//
// An exception is a value in the global `thrown`. A call that may throw is followed by a test that jumps to the
// innermost handler, or returns to a caller that tests in turn. The C compiler needs no support for exceptions, and
// entering a `try` costs nothing.

import { CodeReader } from "./code-reader.js";
import {
  type DecodedFunction,
  heapType,
  type NativeModule,
  NativeUnsupportedError,
  type NumericType,
  type Signature,
  type ValueType,
  valueType,
} from "./decode-module.js";
import { blockType, catchClause, skipImmediates } from "./immediates.js";
import { MEMORY_OPERATIONS, NUMERIC_OPERATIONS, type Operation } from "./numeric-operations.js";
import { LANE_OPERATIONS, VECTOR_OPERATIONS } from "./vector-operations.js";

export const C_TYPES: Readonly<Record<ValueType, string>> = {
  i32: "u32",
  i64: "u64",
  f32: "f32",
  f64: "f64",
  v128: "v128",
  funcref: "function_ref",
  externref: "u64",
  exnref: "exception",
};

/** What a function has to know about the module around it. */
export interface ModuleNames {
  readonly module: NativeModule;
  readonly functionName: (index: number) => string;
  /** Equal signatures have equal ids, from 1; a call through a table compares them. */
  readonly signatureId: (type: number) => number;
  readonly resultType: (signature: Signature) => string;
  readonly functionPointer: (type: number) => string;
  readonly globalRead: (index: number) => string;
  readonly mayThrow: (index: number) => boolean;
  readonly signatureMayThrow: (type: number) => boolean;
}

/** An operand: a C expression without effects, and the locals it reads. */
interface Operand {
  readonly type: ValueType;
  readonly c: string;
  readonly locals: ReadonlySet<number>;
}
interface Catch {
  readonly tag?: number;
  readonly withReference: boolean;
  readonly target: Label;
}
interface Label {
  readonly kind: "function" | "block" | "loop" | "if" | "try";
  readonly name: string;
  /** Where the operands of a branch to this label go. */
  readonly carried: readonly string[];
  readonly carriedTypes: readonly ValueType[];
  readonly results: readonly string[];
  readonly resultTypes: readonly ValueType[];
  readonly params: readonly Operand[];
  readonly height: number;
  readonly handler?: string;
  used: boolean;
  otherwise?: true;
}

const NO_LOCALS: ReadonlySet<number> = new Set();
const LONGEST_EXPRESSION = 160;

export function functionToC(names: ModuleNames, index: number, fn: DecodedFunction): string {
  return new FunctionTranslation(names, index, fn).text();
}

class FunctionTranslation {
  readonly #names: ModuleNames;
  readonly #index: number;
  readonly #signature: Signature;
  readonly #localTypes: readonly ValueType[];
  readonly #code: CodeReader;
  readonly #lines: string[] = [];
  readonly #handlers: string[] = [];
  readonly #variables = new Map<ValueType, string[]>();
  readonly #memories = new Set<number>();
  readonly #labels: Label[] = [];
  #stack: Operand[] = [];
  #next = 0;

  constructor(names: ModuleNames, index: number, fn: DecodedFunction) {
    this.#names = names;
    this.#index = index;
    this.#signature = names.module.types[fn.type]!;
    this.#localTypes = [...this.#signature.params, ...fn.locals];
    this.#code = new CodeReader(names.module.bytes, fn.start);
  }

  text(): string {
    const { params, results } = this.#signature;
    this.#labels.push({
      kind: "function",
      name: "",
      carried: [],
      carriedTypes: results,
      results: [],
      resultTypes: results,
      params: [],
      height: 0,
      used: false,
    });
    while (this.#labels.length) this.#instruction(this.#code.byte());
    const locals = this.#localTypes
      .slice(params.length)
      .map((type, i) => `  ${C_TYPES[type]} v${params.length + i} = ${zero(type)};`);
    const variables = [...this.#variables].map(([type, list]) => `  ${C_TYPES[type]} ${list.join(", ")};`);
    const memories = [...this.#memories].map((memory) => `  u8 *const m${memory} = memory${memory}.base;`);
    return [`${this.head()} {`, ...memories, ...locals, ...variables, ...this.#lines, ...this.#handlers, "}"].join(
      "\n",
    );
  }
  head(): string {
    const params = this.#signature.params.map((type, i) => `${C_TYPES[type]} v${i}`).join(", ");
    return `static ${this.#names.resultType(this.#signature)} ${this.#names.functionName(this.#index)}(${params || "void"})`;
  }

  // Operands

  #emit(line: string): void {
    this.#lines.push(`  ${line}`);
  }
  #variable(type: ValueType): string {
    const name = `t${this.#next++}`;
    const list = this.#variables.get(type);
    if (list) list.push(name);
    else this.#variables.set(type, [name]);
    return name;
  }
  #push(type: ValueType, c: string, locals: ReadonlySet<number> = NO_LOCALS): void {
    this.#stack.push({ type, c, locals });
  }
  /** Calculates `c` now. */
  #assign(type: ValueType, c: string): Operand {
    const name = this.#variable(type);
    this.#emit(`${name} = ${c};`);
    return { type, c: name, locals: NO_LOCALS };
  }
  #pushNow(type: ValueType, c: string): void {
    this.#stack.push(this.#assign(type, c));
  }
  #pop(): Operand {
    return this.#stack.pop()!;
  }
  #popMany(count: number): Operand[] {
    return count ? this.#stack.splice(-count) : [];
  }
  /** Moves the operands that `which` names into variables, before what they read changes. */
  #settle(which: (operand: Operand) => boolean): void {
    this.#stack = this.#stack.map((operand) => (which(operand) ? this.#assign(operand.type, operand.c) : operand));
  }
  #operate({ operands, result, c, traps }: Operation): void {
    const values = this.#popMany(operands.length);
    const text = c(...values.map((value) => value.c));
    const reads = values.filter(({ locals }) => locals.size);
    const locals = reads.length === 1 ? reads[0]!.locals : new Set(reads.flatMap((value) => [...value.locals]));
    if (traps || text.length > LONGEST_EXPRESSION) this.#pushNow(result, text);
    else this.#push(result, text, locals);
  }
  #memory(index: number): string {
    this.#memories.add(index);
    return `m${index}`;
  }

  // Control

  #label(depth: number): Label {
    return this.#labels[this.#labels.length - 1 - depth]!;
  }
  /** Copies a branch's operands to where its target expects them. */
  #carry(values: readonly Operand[], target: Label): string {
    if (values.length < 2) return values.map(({ c }, i) => `${target.carried[i]} = ${c}; `).join("");
    // The targets of a loop can be operands of the same branch.
    const copies = values.map(({ type, c }, i) => `${C_TYPES[type]} c${i} = ${c}; `).join("");
    return `{ ${copies}${values.map((_, i) => `${target.carried[i]} = c${i}; `).join("")}} `;
  }
  #branch(target: Label, values: readonly Operand[]): string {
    if (target.kind === "function") return this.#returning(values);
    target.used = true;
    return `${this.#carry(values, target)}goto ${target.name};`;
  }
  #returning(values: readonly Operand[]): string {
    if (values.length < 2) return `return${values.map(({ c }) => ` ${c}`).join("")};`;
    return `return (${this.#names.resultType(this.#signature)}){${values.map(({ c }) => c).join(", ")}};`;
  }
  /** Where a thrown exception goes from here. */
  #unwind(from = this.#labels.length - 1): string {
    for (let i = from; i >= 0; i--) {
      const { handler } = this.#labels[i]!;
      if (handler) return `goto ${handler};`;
    }
    const { results } = this.#signature;
    if (results.length === 0) return "return;";
    return results.length === 1
      ? `return ${zero(results[0]!)};`
      : `return (${this.#names.resultType(this.#signature)}){0};`;
  }

  #enter(kind: Label["kind"], { params, results }: Signature, handler?: string): Label {
    // What lies below stays as it is, whichever way the block is left.
    this.#settle(({ locals }) => locals.size > 0);
    const taken = this.#popMany(params.length).map((value) => this.#assign(value.type, value.c));
    const id = this.#next++;
    const outputs = results.map((type) => this.#variable(type));
    const loops = kind === "loop";
    const label: Label = {
      kind,
      name: `L${id}`,
      carried: loops ? taken.map(({ c }) => c) : outputs,
      carriedTypes: loops ? params : results,
      results: outputs,
      resultTypes: results,
      params: taken,
      height: this.#stack.length,
      ...(handler && { handler }),
      used: false,
    };
    this.#labels.push(label);
    this.#stack.push(...taken);
    return label;
  }
  #fallThrough(label: Label): void {
    const values = this.#popMany(label.results.length);
    values.forEach(({ c }, i) => this.#emit(`${label.results[i]} = ${c};`));
  }
  /** The end of a block; `reached` says whether the code before it runs into it. */
  #leave(reached: boolean): void {
    const label = this.#labels.pop()!;
    if (label.kind === "function") {
      if (reached) this.#emit(this.#returning(this.#popMany(label.resultTypes.length)));
      return;
    }
    if (reached) this.#fallThrough(label);
    if (label.kind === "if") this.#emit(label.otherwise ? "}" : `} else { ${this.#carry(label.params, label)}}`);
    if (label.kind !== "loop" && label.used) this.#emit(`${label.name}:;`);
    this.#stack.length = label.height;
    label.results.forEach((name, i) => this.#push(label.resultTypes[i]!, name));
  }
  /** Nothing runs up to the end of this block: reads over it. */
  #unreachable(): void {
    let depth = 0;
    for (;;) {
      const op = this.#code.byte();
      if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x1f) depth++;
      else if (op === 0x0b && depth-- === 0) return this.#leave(false);
      else if (op === 0x05 && depth === 0) return this.#otherwise(false);
      skipImmediates(this.#code, op);
    }
  }
  #otherwise(reached: boolean): void {
    const label = this.#labels.at(-1)!;
    if (reached) this.#fallThrough(label);
    label.otherwise = true;
    this.#emit("} else {");
    this.#stack.length = label.height;
    this.#stack.push(...label.params);
  }

  #tryTable(): void {
    const type = blockType(this.#code, this.#names.module.types);
    const id = this.#next++;
    const outside = this.#labels.length - 1;
    const catches = this.#code.list((): Catch => {
      const { depth, ...clause } = catchClause(this.#code);
      return { ...clause, target: this.#label(depth) };
    });
    const lines = catches.map(({ tag, withReference, target }) => {
      const values: Operand[] = [];
      if (tag !== undefined) {
        const { params } = this.#names.module.types[this.#names.module.tags[tag]!]!;
        params.forEach((param, i) => values.push({ type: param, c: payloadRead(param, i), locals: NO_LOCALS }));
      }
      if (withReference) values.push({ type: "exnref", c: "thrown", locals: NO_LOCALS });
      const copies = values.map(({ type: of, c }, i) => `${C_TYPES[of]} p${i} = ${c}; `).join("");
      const copied = values.map((value, i) => ({ ...value, c: `p${i}` }));
      const body = `{ ${copies}thrown.tag = 0; ${this.#branch(target, copied)} }`;
      return tag === undefined ? `  ${body}` : `  if (thrown.tag == ${tag + 1}) ${body}`;
    });
    const complete = catches.some(({ tag }) => tag === undefined);
    const rethrow = complete ? [] : [`  ${this.#unwind(outside)}`];
    const handler = `H${id}`;
    this.#enter("try", type, handler);
    this.#handlers.push(`${handler}:;`, ...lines, ...rethrow);
  }

  // Calls

  #finishCall(signature: Signature, c: string, throws: boolean): void {
    const { results } = signature;
    const test = (): void => {
      if (throws) this.#emit(`if (UNLIKELY(thrown.tag)) ${this.#unwind()}`);
    };
    if (results.length === 0) {
      this.#emit(`${c};`);
      return test();
    }
    if (results.length === 1) {
      this.#pushNow(results[0]!, c);
      return test();
    }
    const id = this.#next++;
    const values = results.map((type) => this.#variable(type));
    const copies = values.map((name, i) => `${name} = r${id}.r${i};`).join(" ");
    this.#emit(`{ ${this.#names.resultType(signature)} r${id} = ${c}; ${copies} }`);
    values.forEach((name, i) => this.#push(results[i]!, name));
    test();
  }
  #call(signature: Signature, callee: string, throws: boolean, tail: boolean): void {
    const operands = this.#popMany(signature.params.length).map(({ c }) => c);
    const c = `${callee}(${operands.join(", ")})`;
    if (!tail) return this.#finishCall(signature, c, throws);
    const same = JSON.stringify(signature) === JSON.stringify(this.#signature);
    if (signature.results.length === 0) this.#emit(same ? `TAIL_CALL ${c};` : `${c}; return;`);
    else this.#emit(`${same ? "TAIL_CALL" : "return"} ${c};`);
    this.#unreachable();
  }
  #direct(tail: boolean): void {
    const index = this.#code.u32();
    const signature = this.#names.module.types[this.#names.module.functionTypes[index]!]!;
    this.#call(signature, this.#names.functionName(index), this.#names.mayThrow(index), tail);
  }
  #throughReference(type: number, c: string, tail: boolean): void {
    const reference = this.#assign("funcref", c).c;
    this.#emit(`if (UNLIKELY(${reference}.signature != ${this.#names.signatureId(type)})) trap_call(${reference});`);
    const callee = `((${this.#names.functionPointer(type)})${reference}.code)`;
    this.#call(this.#names.module.types[type]!, callee, this.#names.signatureMayThrow(type), tail);
  }
  #indirect(tail: boolean): void {
    const type = this.#code.u32();
    const table = this.#code.u32();
    this.#throughReference(type, `table_get(&table${table}, ${this.#pop().c})`, tail);
  }

  // Instructions

  #instruction(op: number): void {
    const numeric = NUMERIC_OPERATIONS.get(op);
    if (numeric) return this.#operate(numeric);
    const memory = MEMORY_OPERATIONS[op];
    if (memory) return this.#access(memory.type, memory.stored, memory.store === true);
    switch (op) {
      case 0x00:
        this.#emit('trap("unreachable");');
        return this.#unreachable();
      case 0x01:
        return;
      case 0x02:
        this.#enter("block", blockType(this.#code, this.#names.module.types));
        return;
      case 0x03: {
        const label = this.#enter("loop", blockType(this.#code, this.#names.module.types));
        return this.#emit(`${label.name}:;`);
      }
      case 0x04: {
        const type = blockType(this.#code, this.#names.module.types);
        const condition = this.#pop();
        const test = condition.locals.size ? this.#assign("i32", condition.c) : condition;
        this.#enter("if", type);
        return this.#emit(`if (${test.c}) {`);
      }
      case 0x05:
        return this.#otherwise(true);
      case 0x08: {
        const tag = this.#code.u32();
        const { params } = this.#names.module.types[this.#names.module.tags[tag]!]!;
        this.#popMany(params.length).forEach(({ type, c }, i) => this.#emit(payloadWrite(type, i, c)));
        this.#emit(`thrown.tag = ${tag + 1};`);
        this.#emit(this.#unwind());
        return this.#unreachable();
      }
      case 0x0a:
        this.#emit(`thrown = ${this.#pop().c};`);
        this.#emit('if (!thrown.tag) trap("null exception reference");');
        this.#emit(this.#unwind());
        return this.#unreachable();
      case 0x0b:
        return this.#leave(true);
      case 0x0c: {
        const target = this.#label(this.#code.u32());
        this.#emit(this.#branch(target, this.#popMany(target.carriedTypes.length)));
        return this.#unreachable();
      }
      case 0x0d: {
        const target = this.#label(this.#code.u32());
        const condition = this.#pop();
        this.#emit(`if (${condition.c}) { ${this.#branch(target, this.#kept(target))} }`);
        return;
      }
      case 0x0e: {
        const targets = this.#code.list(() => this.#code.u32()).map((depth) => this.#label(depth));
        const otherwise = this.#label(this.#code.u32());
        const selector = this.#pop().c;
        const values = this.#popMany(otherwise.carriedTypes.length);
        const cases = new Map<Label, number[]>();
        targets.forEach((target, i) => {
          if (target !== otherwise) cases.set(target, [...(cases.get(target) ?? []), i]);
        });
        this.#emit(`switch (${selector}) {`);
        for (const [target, numbers] of cases)
          this.#emit(`${numbers.map((n) => `case ${n}:`).join(" ")} ${this.#branch(target, values)}`);
        this.#emit(`default: ${this.#branch(otherwise, values)}`);
        this.#emit("}");
        return this.#unreachable();
      }
      case 0x0f:
        this.#emit(this.#returning(this.#popMany(this.#signature.results.length)));
        return this.#unreachable();
      case 0x10:
      case 0x12:
        return this.#direct(op === 0x12);
      case 0x11:
      case 0x13:
        return this.#indirect(op === 0x13);
      case 0x14:
      case 0x15:
        return this.#throughReference(this.#code.u32(), this.#pop().c, op === 0x15);
      case 0x1a:
        this.#pop();
        return;
      case 0x1c:
        this.#code.list(() => valueType(this.#code));
        return this.#select();
      case 0x1b:
        return this.#select();
      case 0x1f:
        return this.#tryTable();
      case 0x20: {
        const local = this.#code.u32();
        return this.#push(this.#localTypes[local]!, `v${local}`, new Set([local]));
      }
      case 0x21:
      case 0x22: {
        const local = this.#code.u32();
        const value = this.#pop();
        this.#settle(({ locals }) => locals.has(local));
        if (value.c !== `v${local}`) this.#emit(`v${local} = ${value.c};`);
        if (op === 0x22) this.#push(value.type, `v${local}`, new Set([local]));
        return;
      }
      case 0x23: {
        const index = this.#code.u32();
        const { type, mutable } = this.#names.module.globals[index]!;
        const c = this.#names.globalRead(index);
        return mutable ? this.#pushNow(type, c) : this.#push(type, c);
      }
      case 0x24:
        return this.#emit(`g${this.#code.u32()} = ${this.#pop().c};`);
      case 0x25: {
        const table = this.#code.u32();
        return this.#pushNow("funcref", `table_get(&table${table}, ${this.#pop().c})`);
      }
      case 0x26: {
        const table = this.#code.u32();
        const [index, value] = this.#popMany(2);
        return this.#emit(`table_set(&table${table}, ${index!.c}, ${value!.c});`);
      }
      case 0x3f:
        return this.#pushNow("i32", `memory${this.#code.u32()}.pages`);
      case 0x40:
        return this.#pushNow("i32", `memory_grow(&memory${this.#code.u32()}, ${this.#pop().c})`);
      case 0x41:
        return this.#push("i32", number("i32", BigInt.asUintN(32, this.#code.signed())));
      case 0x42:
        return this.#push("i64", number("i64", BigInt.asUintN(64, this.#code.signed())));
      case 0x43:
        return this.#push("f32", number("f32", this.#code.littleEndian(4)));
      case 0x44:
        return this.#push("f64", number("f64", this.#code.littleEndian(8)));
      case 0xd0: {
        const type = heapType(this.#code);
        return this.#push(type, zero(type));
      }
      case 0xd1: {
        const { type, c } = this.#pop();
        const isNull = { funcref: `!${c}.signature`, exnref: `!${c}.tag` }[type as string] ?? `!${c}`;
        return this.#push("i32", `(u32)(${isNull})`);
      }
      case 0xd2: {
        const index = this.#code.u32();
        return this.#push("funcref", functionReference(this.#names, index));
      }
      case 0xd4: {
        const value = this.#pop();
        const held = this.#assign(value.type, value.c);
        this.#emit(`if (!${held.c}.${value.type === "funcref" ? "signature" : "tag"}) trap("null reference");`);
        this.#stack.push(held);
        return;
      }
      case 0xfc:
        return this.#bulk(this.#code.u32());
      case 0xfd:
        return this.#vector(this.#code.u32());
    }
    throw new NativeUnsupportedError(`the instruction 0x${op.toString(16)}`);
  }

  /** The operands of a conditional branch; they stay on the stack for the case that it is not taken. */
  #kept(target: Label): Operand[] {
    const count = target.carriedTypes.length;
    if (count === 0) return [];
    const kept = this.#popMany(count).map((value) => (value.locals.size ? this.#assign(value.type, value.c) : value));
    this.#stack.push(...kept);
    return kept;
  }
  #select(): void {
    const [whenTrue, whenFalse, condition] = this.#popMany(3) as [Operand, Operand, Operand];
    const c = `(${condition.c} ? ${whenTrue.c} : ${whenFalse.c})`;
    if (whenTrue.type === "v128" || c.length > LONGEST_EXPRESSION) return this.#pushNow(whenTrue.type, c);
    this.#push(whenTrue.type, c, new Set([...whenTrue.locals, ...whenFalse.locals, ...condition.locals]));
  }
  /** The memory and the constant offset behind a memory instruction. */
  #place(): { memory: string; offset: string } {
    const flags = this.#code.u32();
    const memory = this.#memory(flags & 0x40 ? this.#code.u32() : 0);
    const offset = this.#code.u32();
    return { memory, offset: offset ? ` + ${offset}u` : "" };
  }
  #access(type: NumericType, stored: string, store: boolean): void {
    const { memory, offset } = this.#place();
    if (!store) return this.#pushNow(type, `load_${stored}(${memory} + (u64)${this.#pop().c}${offset})`);
    const [address, value] = this.#popMany(2);
    this.#emit(`store_${stored}(${memory} + (u64)${address!.c}${offset}, ${value!.c});`);
  }
  #bulk(op: number): void {
    const saturating = op < 8 && NUMERIC_OPERATIONS.get(0xfc00 + op);
    if (saturating) return this.#operate(saturating);
    const u32 = (): number => this.#code.u32();
    const three = (): string =>
      this.#popMany(3)
        .map(({ c }) => c)
        .join(", ");
    switch (op) {
      case 8: {
        const data = u32();
        return this.#emit(`memory_init(&memory${u32()}, ${three()}, data${data}, data${data}_size);`);
      }
      case 9:
        return this.#emit(`data${u32()}_size = 0;`);
      case 10: {
        const to = u32();
        return this.#emit(`memory_copy(&memory${to}, &memory${u32()}, ${three()});`);
      }
      case 11:
        return this.#emit(`memory_fill(&memory${u32()}, ${three()});`);
      case 16:
        return this.#push("i32", `table${u32()}.size`);
    }
    throw new NativeUnsupportedError(`the instruction 0xfc ${op}`);
  }
  #vector(op: number): void {
    const operation = VECTOR_OPERATIONS.get(op);
    if (operation) return this.#operate(operation);
    const lane = LANE_OPERATIONS.get(op);
    if (lane) return this.#operate(lane(this.#code.byte()));
    if (op === 0x0c) return this.#push("v128", number("v128", this.#code.littleEndian(16)));
    if (op === 0x0d) {
      const mask = number("v128", this.#code.littleEndian(16));
      return this.#operate({
        operands: ["v128", "v128"],
        result: "v128",
        c: (a, b) => `i8x16_shuffle(${a}, ${b}, ${mask})`,
      });
    }
    if (op <= 0x0b || op === 0x5c || op === 0x5d) {
      const { memory, offset } = this.#place();
      if (op === 0x0b) {
        const [address, value] = this.#popMany(2);
        return this.#emit(`store_v128(${memory} + (u64)${address!.c}${offset}, ${value!.c});`);
      }
      return this.#pushNow("v128", `${VECTOR_LOADS[op]}(${memory} + (u64)${this.#pop().c}${offset})`);
    }
    if (op >= 0x54 && op <= 0x5b) {
      const { memory, offset } = this.#place();
      const index = this.#code.byte();
      const [address, vector] = this.#popMany(2);
      const width = 8 << (op & 3);
      const at = `${memory} + (u64)${address!.c}${offset}`;
      if (op >= 0x58) return this.#emit(`store_u${width}(${at}, ((u${width}x${128 / width})${vector!.c})[${index}]);`);
      const shape = `i${width}x${128 / width}`;
      return this.#pushNow("v128", `${shape}_replace_lane(${vector!.c}, ${index}, load_u${width}(${at}))`);
    }
    throw new NativeUnsupportedError(`the vector instruction 0xfd ${op}`);
  }
}

const VECTOR_LOADS: Readonly<Record<number, string>> = {
  0: "load_v128",
  1: "load8x8_s",
  2: "load8x8_u",
  3: "load16x4_s",
  4: "load16x4_u",
  5: "load32x2_s",
  6: "load32x2_u",
  7: "load8_splat",
  8: "load16_splat",
  9: "load32_splat",
  10: "load64_splat",
  0x5c: "load32_zero",
  0x5d: "load64_zero",
};

export function functionReference(names: ModuleNames, index: number): string {
  const id = names.signatureId(names.module.functionTypes[index]!);
  return `((function_ref){(any_function)${names.functionName(index)}, ${id}})`;
}

export function zero(type: ValueType): string {
  if (type === "funcref" || type === "exnref" || type === "v128") return `(${C_TYPES[type]}){0}`;
  return "0";
}

/** A constant with exactly these bits. */
export function number(type: NumericType, bits: bigint): string {
  switch (type) {
    case "i32":
      return `${bits}u`;
    case "i64":
      return `U64(${bits})`;
    case "f32":
    case "f64":
      return float(type, bits);
    case "v128":
      return `((v128){${Array.from({ length: 16 }, (_, i) => (bits >> BigInt(8 * i)) & 255n).join(", ")}})`;
  }
}

function float(type: "f32" | "f64", bits: bigint): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, type === "f64" ? bits : bits << 32n);
  const value = type === "f64" ? view.getFloat64(0) : view.getFloat32(0);
  if (!Number.isFinite(value)) return `${type}_reinterpret_${type === "f64" ? "i64" : "i32"}(U64(${bits}))`;
  // `-0` prints as `0`; the shortest text of a double reads back as the same double, also for a widened float.
  const text = Object.is(value, -0) ? "-0" : String(value);
  const literal = /[.e]/.test(text) ? text : `${text}.0`;
  return `${text.startsWith("-") ? `(${literal}` : literal}${type === "f32" ? "f" : ""}${text.startsWith("-") ? ")" : ""}`;
}

/** An exception carries its values as 64 bit slots. */
function payloadRead(type: ValueType, slot: number): string {
  if (type === "f64" || type === "f32") {
    const bits = type === "f64" ? "i64" : "i32";
    return `${type}_reinterpret_${bits}((${C_TYPES[bits]})thrown.payload[${slot}])`;
  }
  if (type === "i32" || type === "i64" || type === "externref") return `(${C_TYPES[type]})thrown.payload[${slot}]`;
  throw new NativeUnsupportedError(`an exception that carries a ${type}`);
}
function payloadWrite(type: ValueType, slot: number, c: string): string {
  const bits = type === "f64" ? `i64_reinterpret_f64(${c})` : type === "f32" ? `i32_reinterpret_f32(${c})` : c;
  return `thrown.payload[${slot}] = ${bits};`;
}
