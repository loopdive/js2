// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Lowering of one function body: control flow, variables and calls. The walk keeps the declared type of every
// operand, because the same object operation becomes different code for a `JSValue` and for an address.

import {
  type BlockType,
  type Instr,
  type LocalDef,
  SOURCE_POS,
  type TryTableCatch,
  type ValType,
} from "../../wasm/model/instructions.js";
import type { FuncTypeDef } from "../../wasm/model/module-records.js";
import type { Loop, NestedInstr, NeutralInstr, PlainInstr } from "../../wasm/model/neutral-instructions.js";
import { memorySignature, numericSignature } from "../../wasm/physical/numeric-signatures.js";
import type { AllocatingCode } from "./allocating-code.js";
import { checkedElement } from "./checked-element.js";
import { byteRead } from "./byte-reads.js";
import { withNull } from "./declared-types.js";
import { call, get, I32, i64, op, set, when, writeGlobal } from "./emit.js";
import { liveAtLoops } from "./live-variables.js";
import { joinKnown, type Known, NOTHING_YET, NULL } from "./known.js";
import { LocalFacts, outcomeOf, type State } from "./local-facts.js";
import { type FieldOfLocal, keyOfField, type LoopFields } from "./loop-fields.js";
import { PAGE_SIZE } from "./memory-image.js";
import type { MemoryAtEnd } from "./memory-at-end.js";
import type { PassVariables } from "./memory-regions.js";
import {
  type CoreKind,
  type FunctionLocals,
  ObjectLowering,
  type ObjectModule,
  type StoredObjectOperation,
} from "./object-lowering.js";
import { OperandStack, type Proof } from "./operand-stack.js";
import { type FieldLayout, load } from "./record-layout.js";
import { canonicalNan, hostNumber, plainNan } from "./value-code.js";

export interface LoweredGlobal {
  readonly type: ValType;
  readonly mutable: boolean;
  readonly known?: Known;
  readonly initial: number | bigint;
  /** Reads the global; an immutable one is its value. */
  readonly read: Instr;
  readonly index: number;
}
/** What one module's functions share. */
export interface FunctionModule extends ObjectModule {
  readonly allocating: AllocatingCode;
  readonly loopFields: LoopFields;
  global(index: number): LoweredGlobal;
  /** The index a call names, and the declared signature of its function. */
  callee(handle: number): { readonly index: number; readonly signature: FuncTypeDef };
  /** The function type of the output that carries a declared signature. */
  signature(declared: FuncTypeDef): number;
  /** What an exception of the tag carries. */
  payload(tag: number): readonly ValType[];
}
export interface NeutralBody {
  readonly index: number;
  readonly signature: FuncTypeDef;
  readonly locals: readonly LocalDef[];
  readonly body: readonly NeutralInstr[];
  /** A host can call it. */
  readonly exported: boolean;
  readonly memoryAtEnd: MemoryAtEnd | undefined;
}

export interface LoweredBody {
  readonly locals: ValType[];
  readonly body: Instr[];
}

/** What a call leaves. */
interface Result {
  readonly type: ValType;
  readonly known: Known;
}
interface Label {
  /** The declared types a branch to the label carries. */
  readonly types: readonly ValType[];
  /** The facts of every branch to it. */
  readonly states: State[];
  /** What is known of the values that branches and the end of the block carry, by position. */
  readonly carried: Known[];
  /** (#8531) For a loop whose passes give back what they allocate. */
  readonly region?: PassVariables;
}
export const isObjectOperation = (instr: NeutralInstr): instr is StoredObjectOperation =>
  /^(?:record|sequence|object|value|integer)\.|^function\.(?:null|value)$/.test(instr.op);
type FunctionCall = Extract<NeutralInstr, { op: "function.call" | "function.tail_call" }>;
const isNested = (instr: NeutralInstr): instr is NestedInstr => /^(?:block|loop|if|try_table)$/.test(instr.op);

export function lowerFunction(module: FunctionModule, fn: NeutralBody): LoweredBody {
  return new FunctionLowering(module, fn).lower();
}

class FunctionLowering implements FunctionLocals {
  readonly #module: FunctionModule;
  readonly #fn: NeutralBody;
  /** The declared type of every parameter and local. A local starts as null: that it no longer is, only a fact says. */
  readonly #locals: ValType[];
  readonly #scratches = new Map<string, number>();
  readonly facts: LocalFacts;
  readonly #objects: ObjectLowering;
  /** The innermost label last. The first is the end of the function. */
  readonly #labels: Label[];
  /** The variables with the fields that the loops around keep. */
  readonly #kept = new Map<string, number>();
  #live: ReturnType<typeof liveAtLoops> | undefined;
  /** How many loops are around the code. */
  #loops = 0;
  /** (#9205) The code that gives back each temporary record, whose address is in a local that is 0 until it is made. */
  readonly #temporaries: Instr[][] = [];

  constructor(module: FunctionModule, fn: NeutralBody) {
    this.#module = module;
    this.#fn = fn;
    this.#locals = [...fn.signature.params, ...fn.locals.map((local) => withNull(local.type))];
    this.#labels = [{ types: fn.signature.results, states: [], carried: [] }];
    this.facts = new LocalFacts(module.types);
    const { facts, places } = module;
    fn.signature.params.forEach((type, index) =>
      this.facts.assign(index, facts.read(places.parameter(fn.index, index), type)),
    );
    fn.locals.forEach((_, index) => this.facts.assign(fn.signature.params.length + index, NULL));
    this.#objects = new ObjectLowering(module, this);
  }

  scratch(kind: CoreKind, slot = 0): number {
    const key = `${kind}:${slot}`;
    let index = this.#scratches.get(key);
    if (index === undefined) this.#scratches.set(key, (index = this.fresh(kind)));
    return index;
  }
  fresh(kind: CoreKind): number {
    return this.#locals.push({ kind }) - 1;
  }

  /** Code in a loop can make several, and one local holds only the last. */
  temporary(giveBack: (address: number) => Instr[]): number | undefined {
    if (this.#loops > 0) return undefined;
    const local = this.fresh("i32");
    this.#temporaries.push(giveBack(local));
    return local;
  }
  /** A return leads behind the function's code, where something is given back. */
  get #hasEnd(): boolean {
    return this.#fn.memoryAtEnd !== undefined || this.#temporaries.length > 0;
  }
  /** Every way out that is no exception and no tail call leads behind the block. */
  #withEnd(body: Instr[]): Instr[] {
    const { memoryAtEnd, signature } = this.#fn;
    const { heap, regions } = this.#module;
    const typeIdx = this.#module.signature({ kind: "func", params: [], results: signature.results });
    const block: Instr = { op: "block", blockType: { kind: "type", typeIdx }, body };
    if (memoryAtEnd === "gives back") return heap.leavingNothing(block, this.fresh("i32"));
    const code = [block, ...this.#temporaries.flat()];
    if (memoryAtEnd === undefined) return code;
    return regions.collectingAtEnd(code, this.fresh("i32"), signature.results, memoryAtEnd);
  }

  lower(): LoweredBody {
    const { types } = this.#module;
    const { signature, locals, exported } = this.#fn;
    const parameters = signature.params.length;
    const code = this.#sequence(this.#fn.body, this.#labels[0]!);
    this.#labels[0]!.carried.forEach((known, index) =>
      this.#module.facts.write(this.#module.places.result(this.#fn.index, index), signature.results[index]!, known),
    );
    const body = this.#hasEnd ? this.#withEnd(code) : code;
    // Wasm initializes locals to zero. Only the public encoding needs explicit nulls.
    const nulls =
      types.encoding.nil === 0n
        ? []
        : locals.flatMap(({ type }, index) =>
            types.isValue(type) ? [i64(types.encoding.nil), set(parameters + index)] : [],
          );
    const numbers = signature.params.flatMap(({ kind }, index) =>
      exported && kind === "f64" ? hostNumber(index) : [],
    );
    return {
      locals: this.#locals.slice(parameters).map((type) => types.carrier(type)),
      body: [...numbers, ...nulls, ...body],
    };
  }

  /** Lower a sequence whose end is at `end`. What follows an instruction that never completes is unreachable. */
  #sequence(body: readonly NeutralInstr[], end: Pick<Label, "types" | "carried">): Instr[] {
    const stack = new OperandStack();
    let reachable = true;
    for (let at = 0; at < body.length; ) {
      let instr = body[at]!;
      stack.position = instr[SOURCE_POS] ?? stack.position;
      if (instr.op === "sequence.get_unsigned") {
        const word = byteRead(body, at, instr.type);
        if (word && this.#module.layouts.sequence(instr.type).elements.storage === "i8") {
          this.#objects.readElement(instr, stack, word.width);
          at = word.lastOr;
          continue;
        }
      }
      if (
        (instr.op === "sequence.get" || instr.op === "sequence.get_unsigned") &&
        !instr.inBounds &&
        checkedElement(body, at)
      )
        instr = { ...instr, inBounds: true };
      at++;
      if (!this.#instruction(instr, stack)) {
        this.facts.resume(undefined);
        reachable = false;
        break;
      }
    }
    if (reachable) this.#carry(stack, end);
    return this.#module.heap.adjacent.combine(stack.finish(), this.#loops > 0);
  }
  /** The operands go to the label. */
  #carry(stack: OperandStack, label: Pick<Label, "types" | "carried">): void {
    for (let index = label.types.length - 1; index >= 0; index--)
      this.#arrive(label, index, this.#objects.popAs(stack, label.types[index]!).known);
  }
  #arrive({ carried }: Pick<Label, "carried">, index: number, known: Known): void {
    carried[index] = joinKnown(this.#module.types, carried[index] ?? NOTHING_YET, known);
  }
  #popAll(stack: OperandStack, types: readonly ValType[]): void {
    for (const type of [...types].reverse()) this.#objects.popAs(stack, type);
  }

  /** Whether control goes on behind the instruction. */
  #instruction(instr: NeutralInstr, stack: OperandStack): boolean {
    if (isObjectOperation(instr)) this.#objects.lower(instr, stack);
    else if (isNested(instr)) this.#nested(instr, stack);
    else if (instr.op === "function.call" || instr.op === "function.tail_call") {
      const results = this.#callValue(instr, stack).results.map((type) => ({ type, known: {} }));
      if (instr.op === "function.call") this.#pushResults(results, stack);
      else return this.#returnResults(results);
    } else return this.#plain(instr, stack);
    return true;
  }

  #nested(instr: NestedInstr, stack: OperandStack): void {
    const { results, blockType } = this.#blockType(instr.blockType);
    const label: Label = { types: results, states: [], carried: [] };
    const { states } = label;
    if (instr.op === "loop") {
      this.facts.forgetAssigned(instr.body);
      this.#loops++;
      const allocates = instr.ofProgram && this.#module.allocating.has(instr.body);
      const fields = this.#fieldsToKeep(instr);
      stack.emit(this.#keep(fields));
      stack.emit(allocates ? this.#region(instr, blockType, label) : [this.#loop(instr, blockType, label)]);
      for (const field of fields) this.#kept.delete(keyOfField(field));
      this.#loops--;
    } else if (instr.op === "if") {
      const { whenTrue, whenFalse } = this.#objects.popAs(stack, I32).outcome;
      const before = this.facts.snapshot();
      this.facts.learn(whenFalse);
      const otherwise = this.facts.snapshot();
      this.facts.resume(before);
      const arm = (body: readonly NeutralInstr[] = []): Instr[] => this.#labelled(body, label, label);
      this.facts.learn(whenTrue);
      const then = arm(instr.then);
      states.push(this.facts.snapshot());
      this.facts.resume(otherwise);
      const { op, rare } = instr;
      stack.emit([{ op, blockType, then, ...(instr.else && { else: arm(instr.else) }), ...(rare && { rare }) }]);
    } else {
      if (instr.op === "try_table") for (const clause of instr.catches) this.#catch(clause, instr.body);
      const body = this.#labelled(instr.body, label, label);
      stack.emit([instr.op === "try_table" ? { ...instr, blockType, body } : { op: instr.op, blockType, body }]);
    }
    if (states.length) this.facts.join([...states, this.facts.snapshot()]);
    results.forEach((type, index) => stack.push(type, { known: label.carried[index] }));
  }
  /** (#9379) The reads that move in front of a loop. A string or a number has no address to read from. */
  #fieldsToKeep(loop: Loop<NeutralInstr>): readonly FieldOfLocal[] {
    const { types, loopFields } = this.#module;
    return loopFields
      .constant(loop.body)
      .filter(
        (field) =>
          !this.#kept.has(keyOfField(field)) &&
          !types.isValue(this.#locals[field.local]!) &&
          this.#layout(field).offset + 8 <= PAGE_SIZE,
      );
  }
  /** The variable may be null: its address is zero, and the first page is always there. The loop's reads still trap. */
  #keep(fields: readonly FieldOfLocal[]): Instr[] {
    const { types } = this.#module;
    return fields.flatMap((field) => {
      const kept = this.fresh(types.carrier(types.record(field.type).fields[field.field]!.type).kind as CoreKind);
      this.#kept.set(keyOfField(field), kept);
      return [get(field.local), ...load(this.#layout(field)), set(kept)];
    });
  }
  #layout({ type, field }: FieldOfLocal): FieldLayout {
    return this.#module.layouts.record(type).fields[field]!;
  }
  kept(field: FieldOfLocal): number | undefined {
    return this.#kept.get(keyOfField(field));
  }
  /** A branch to a loop repeats it and carries nothing. `head` runs before each pass. */
  #loop(loop: Loop<NeutralInstr>, blockType: BlockType, end: Label, region?: PassVariables, head: Instr[] = []): Instr {
    const body = this.#labelled(loop.body, end, { types: [], states: [], carried: [], region });
    return { op: "loop", blockType, body: [...head, ...body] };
  }
  /** (#8531) Each pass gives back what it allocated. */
  #region(loop: Loop<NeutralInstr>, blockType: BlockType, end: Label): Instr[] {
    const { regions, types } = this.#module;
    const region = regions.passVariables(loop, () => this.fresh("i32"));
    const references = this.#locals.flatMap((type, local) => (types.isReference(type) ? [local] : []));
    this.#live ??= liveAtLoops(this.#fn.body, new Set(references));
    const live = [...this.#live.get(loop)!].map((local) => ({
      type: this.#locals[local]!,
      read: get(local),
      write: set(local),
    }));
    const passes = this.#loop(loop, blockType, end, region, regions.pass(region, live));
    return [...regions.beforePasses(region), passes, ...regions.afterPasses(region)];
  }
  /** What a branch out of the innermost `labels` does first: it ends the region of the outermost loop it leaves. */
  #leave(labels: number): Instr[] {
    const left = this.#labels.slice(this.#labels.length - labels).find(({ region }) => region !== undefined);
    return left ? this.#module.regions.afterPasses(left.region!) : [];
  }
  /** What a catch delivers goes straight to its label: no code can convert it on the way. It may come from anywhere. */
  #catch({ kind, tagIdx, depth }: TryTableCatch, body: readonly NeutralInstr[]): void {
    const { types } = this.#module;
    const payload = tagIdx === undefined ? [] : this.#module.payload(tagIdx);
    const target = this.#label(depth);
    const { types: label, states } = target;
    const fits = (type: ValType, index: number): boolean =>
      types.carrier(type).kind === types.carrier(label[index]!).kind;
    if (kind.endsWith("_ref") || payload.length !== label.length || !payload.every(fits))
      throw new Error(`linear backend: a ${kind} does not deliver what its label takes`);
    payload.forEach((_, index) => this.#arrive(target, index, {}));
    const before = this.facts.snapshot();
    this.facts.forgetAssigned(body);
    states.push(this.facts.snapshot());
    this.facts.resume(before);
  }
  #blockType(type: BlockType): { results: readonly ValType[]; blockType: BlockType } {
    if (type.kind === "type") throw new Error("linear backend: a block has parameters");
    if (type.kind === "empty") return { results: [], blockType: type };
    return { results: [type.type], blockType: { kind: "val", type: this.#module.types.carrier(type.type) } };
  }
  #labelled(body: readonly NeutralInstr[], end: Label, label: Label): Instr[] {
    this.#labels.push(label);
    const lowered = this.#sequence(body, end);
    this.#labels.pop();
    return lowered;
  }
  #label(depth: number): Label {
    return this.#labels[this.#labels.length - 1 - depth]!;
  }

  /** The two instructions that can yield any NaN yield one that no `JSValue` is. */
  #numeric(instr: PlainInstr): Instr[] {
    if (instr.op === "f64.reinterpret_i64")
      return [...canonicalNan(this.#module.types.encoding, this.scratch("i64")), instr];
    if (instr.op !== "f64.promote_f32") return [instr];
    return [instr, ...plainNan(this.scratch("f64"))];
  }

  #plain(instr: PlainInstr, stack: OperandStack): boolean {
    const numeric = numericSignature(instr.op);
    if (numeric) {
      const outcomes = [...numeric.params].reverse().map((type) => this.#objects.popAs(stack, type).outcome);
      stack.emit(this.#numeric(instr));
      stack.push(numeric.result, { outcome: outcomeOf(instr.op, outcomes) });
      return true;
    }
    const memory = memorySignature(instr.op);
    if (memory) {
      this.#popAll(stack, memory.params);
      stack.emit([instr]);
      if (memory.result) stack.push(memory.result);
      return true;
    }
    switch (instr.op) {
      case "i32.const":
      case "i64.const":
      case "f32.const":
      case "f64.const":
        stack.emit([instr]);
        stack.push({ kind: instr.op.slice(0, 3) as CoreKind });
        return true;
      case "local.get":
        stack.emit([instr]);
        stack.push(this.#locals[instr.index]!, this.#proof(instr.index));
        return true;
      case "local.set":
      case "local.tee": {
        const type = this.#locals[instr.index]!;
        const value = this.#objects.popAs(stack, type);
        this.facts.assign(instr.index, this.#objects.known(value));
        stack.emit([instr]);
        if (instr.op === "local.tee") stack.push(type, this.#proof(instr.index));
        return true;
      }
      case "global.get": {
        const { read, type, known } = this.#module.global(instr.index);
        stack.emit([read]);
        if (known) stack.push(type, { known });
        else this.#objects.pushFrom(this.#module.places.global(instr.index), stack, type);
        return true;
      }
      case "global.set": {
        const { index, type } = this.#module.global(instr.index);
        this.#objects.popTo(this.#module.places.global(instr.index), stack, type);
        const { regions, types } = this.#module;
        if (types.isReference(type)) {
          const value = this.scratch(types.carrier(type).kind as CoreKind);
          stack.emit([set(value), ...regions.writtenToGlobal({ type, read: get(value) }), get(value)]);
        }
        stack.emit([writeGlobal(index)]);
        return true;
      }
      case "nop":
        return true;
      case "drop":
        stack.pop();
        stack.emit([instr]);
        return true;
      case "select": {
        this.#objects.popAs(stack, I32);
        const { type } = stack.pop();
        this.#objects.popAs(stack, type);
        stack.emit([instr]);
        stack.push(type);
        return true;
      }
      case "call": {
        const { index, results } = this.#callFunction(instr.funcIdx, stack);
        stack.emit([call(index)]);
        this.#pushResults(results, stack);
        return true;
      }
      default:
        return this.#exit(instr, stack);
    }
  }

  #proof(local: number): Required<Pick<Proof, "of" | "known">> {
    return { of: this.facts.read(local), known: this.facts.known(local) };
  }

  #callFunction(handle: number, stack: OperandStack): { readonly index: number; readonly results: readonly Result[] } {
    const { facts, places } = this.#module;
    const { index, signature } = this.#module.callee(handle);
    facts.reach(index);
    for (let at = signature.params.length - 1; at >= 0; at--)
      this.#objects.popTo(places.parameter(index, at), stack, signature.params[at]!);
    const results = signature.results.map((type, at) => ({ type, known: facts.read(places.result(index, at), type) }));
    return { index, results };
  }
  /** What a tail call gets is what this function returns. Control does not come back. */
  #returnResults(results: readonly Result[]): false {
    results.forEach(({ known }, index) => this.#arrive(this.#labels[0]!, index, known));
    return false;
  }
  /** The function's type is checked at the call, as the cast that produced the value has already done. */
  #callValue({ op, type }: FunctionCall, stack: OperandStack): FuncTypeDef {
    const signature = this.#module.types.signature(type);
    stack.pop();
    this.#popAll(stack, signature.params);
    const typeIdx = this.#module.signature(signature);
    stack.emit([{ op: op === "function.call" ? "call_indirect" : "return_call_indirect", typeIdx, tableIdx: 0 }]);
    return signature;
  }
  /** Several results go through locals, because only the last of them has its producer directly before it. */
  #pushResults(results: readonly Result[], stack: OperandStack): void {
    if (results.length === 1) {
      stack.push(results[0]!.type, results[0]);
      return;
    }
    const held = results.map(({ type }) => this.fresh(this.#module.types.carrier(type).kind as CoreKind));
    stack.emit([...held].reverse().map(set));
    results.forEach(({ type, known }, index) => {
      stack.emit([get(held[index]!)]);
      stack.push(type, { known });
    });
  }

  #branch(depth: number): void {
    this.#label(depth).states.push(this.facts.snapshot());
  }
  /** A branch, a return, a throw or a trap. Only a conditional branch goes on. */
  #exit(instr: PlainInstr, stack: OperandStack): boolean {
    switch (instr.op) {
      case "br_if": {
        const { whenTrue, whenFalse } = this.#objects.popAs(stack, I32).outcome;
        const label = this.#label(instr.depth);
        const { types } = label;
        if (types.length === 1) {
          this.#objects.convert(stack.peek(), types[0]!);
          this.#arrive(label, 0, stack.peek().known);
        }
        const before = this.facts.snapshot();
        this.facts.learn(whenTrue);
        this.#branch(instr.depth);
        this.facts.resume(before);
        this.facts.learn(whenFalse);
        const left = types.length ? [] : this.#leave(instr.depth);
        stack.emit(left.length ? [when([...left, { op: "br", depth: instr.depth + 1 }])] : [instr]);
        return true;
      }
      case "br_on_non_null": {
        // The branch takes the reference along; behind it nothing is left of the null.
        const held = this.#locals.push(withNull(this.#label(instr.depth).types.at(-1)!)) - 1;
        const steps: NeutralInstr[] = [
          { op: "local.tee", index: held },
          { op: "local.get", index: held },
          { op: "object.is_null" },
          { op: "i32.eqz" },
          { op: "br_if", depth: instr.depth },
          { op: "drop" },
        ];
        return steps.every((step) => this.#instruction(step, stack));
      }
      case "br":
        this.#carry(stack, this.#label(instr.depth));
        this.#branch(instr.depth);
        stack.emit(this.#leave(instr.depth));
        break;
      case "br_table":
        this.#objects.popAs(stack, I32);
        // One value cannot get the carrier of each label it may go to.
        if (this.#label(instr.defaultDepth).types.length)
          throw new Error("linear backend: a branch table carries a value");
        for (const depth of new Set([...instr.targets, instr.defaultDepth])) this.#branch(depth);
        break;
      case "return":
        this.#carry(stack, this.#labels[0]!);
        stack.emit(this.#leave(this.#labels.length));
        if (!this.#hasEnd) break;
        stack.emit([{ op: "br", depth: this.#labels.length - 1 }]);
        return false;
      case "return_call": {
        const { index, results } = this.#callFunction(instr.funcIdx, stack);
        stack.emit([{ op: "return_call", funcIdx: index }]);
        return this.#returnResults(results);
      }
      case "throw":
        this.#popAll(stack, this.#module.payload(instr.tagIdx));
        break;
      case "unreachable":
        break;
      default:
        throw new Error(`linear backend: ${instr.op} is not supported`);
    }
    stack.emit([instr]);
    return false;
  }
}
