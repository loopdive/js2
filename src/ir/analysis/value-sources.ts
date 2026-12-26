// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9647) Where each value of a function comes from. What a value holds follows from the values it is taken from
 * unchanged, or from the instruction that makes it; every analysis of values asks here, and none walks the control flow
 * or the local variables itself.
 */
import {
  asValueId,
  forEachInstrDeep,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrInstrSlotRead,
  type IrValueId,
} from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { type SlotDef, type SlotSsa, slotSsaOf } from "./slot-ssa.js";
import { irValueTypes } from "./value-types.js";

export type ValueSource =
  | { readonly kind: "parameter"; readonly index: number }
  /** It is one of `values`, as it is; none: no code that runs gives it a value. */
  | { readonly kind: "either"; readonly values: readonly IrValueId[] }
  | { readonly kind: "result"; readonly instr: IrInstr }
  /** Anything. */
  | { readonly kind: "open" };

const OPEN: ValueSource = { kind: "open" };

/** Undefined where the value is not in sight on one of the ways. */
type Incoming = (IrValueId | undefined)[];

const isExternref = (type: IrType | undefined): boolean => type?.kind === "val" && type.val.kind === "externref";

export class ValueSources {
  readonly types: ReadonlyMap<IrValueId, IrType>;
  /** Stands for what a call of the function answers. */
  readonly returned: IrValueId;
  /** Code that the IR does not show may write any local, or the function answers before it is done. */
  readonly isOpaque: boolean;
  readonly #fn: IrFunction;
  readonly #definitions = new Map<IrValueId, IrInstr>();
  readonly #incoming = new Map<IrValueId, Incoming>();
  readonly #sources = new Map<IrValueId, ValueSource>();
  #slots: SlotSsa | undefined;

  constructor(fn: IrFunction) {
    this.#fn = fn;
    this.types = irValueTypes(fn);
    this.returned = asValueId(fn.valueCount);
    const returns: Incoming = [];
    let hasRawCode = false;
    const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
    for (const { blockArgs } of fn.blocks) for (const value of blockArgs) this.#incoming.set(value, []);
    const pass = ({ target, args }: IrBranch): void =>
      blocks.get(target)?.blockArgs.forEach((value, index) => this.#incoming.get(value)!.push(args[index]));
    for (const { instrs, terminator } of fn.blocks) {
      for (const root of instrs)
        forEachInstrDeep(root, (instr) => {
          if (instr.kind === "early.return") returns.push(instr.value ?? undefined);
          hasRawCode ||= instr.kind === "raw.wasm";
          if (instr.result !== null) this.#definitions.set(instr.result, instr);
        });
      if (terminator.kind === "return") returns.push(terminator.values.length === 1 ? terminator.values[0] : undefined);
      if (terminator.kind === "br") pass(terminator.branch);
      if (terminator.kind === "br_if") [terminator.ifTrue, terminator.ifFalse].forEach(pass);
    }
    this.isOpaque = hasRawCode || !!fn.asyncPlan || fn.funcKind === "generator" || fn.funcKind === "async";
    fn.params.forEach(({ value }, index) => this.#sources.set(value, { kind: "parameter", index }));
    this.#sources.set(this.returned, this.isOpaque || fn.resultTypes.length !== 1 ? OPEN : either(returns));
  }

  /** The instructions that give a value. */
  get instructions(): Iterable<IrInstr> {
    return this.#definitions.values();
  }

  of(value: IrValueId): ValueSource {
    let source = this.#sources.get(value);
    if (source === undefined) {
      source = this.#sourceOf(value);
      this.#sources.set(value, source);
    }
    return source;
  }

  #sourceOf(value: IrValueId): ValueSource {
    const incoming = this.#incoming.get(value);
    if (incoming) return either(incoming);
    const instr = this.#definitions.get(value);
    if (!instr) return OPEN;
    switch (instr.kind) {
      case "if":
        return either([instr.thenValue, instr.elseValue]);
      case "select":
        return either([instr.whenTrue, instr.whenFalse]);
      case "slot.read":
        return this.#stored(instr);
      case "coerce.to_externref":
        if (isExternref(this.types.get(instr.value))) return either([instr.value]);
    }
    return { kind: "result", instr };
  }

  /** What the writes that reach the read left in the local; its start value is no value of the function. */
  #stored({ result }: IrInstrSlotRead): ValueSource {
    this.#slots ??= slotSsaOf(this.#fn) ?? { reaching: new Map() };
    const reaching = this.#slots.reaching.get(result!);
    const met = new Set<SlotDef | undefined>([reaching]);
    const written: Incoming = [];
    for (const def of met) {
      if (def?.kind === "merge") for (const input of def.inputs) met.add(input);
      else if (def?.kind === "guarded") met.add(def.def);
      else written.push(def?.kind === "write" ? def.write.value : undefined);
    }
    return either(written);
  }
}

const either = (values: Incoming): ValueSource =>
  values.every((value) => value !== undefined) ? { kind: "either", values } : OPEN;
