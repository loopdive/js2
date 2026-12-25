// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The values of a function while its blocks are written. Each is the list of numbers it consists of. One that another
 * block reads, or a `phi`, lies in slots, as the nested code of the IR does not see into its neighbour's blocks.
 */
import type { IrValueId } from "../../ir/core/nodes.js";
import { carrierOf, type Numbers } from "../rust/numbers.js";
import { type Layout, UnsupportedLlvmError } from "./layout.js";
import type { Block, Instruction, LlvmType, Operand, Value } from "./syntax.js";

export type Ids = readonly IrValueId[];

/** Every operand of an instruction. */
export function operandsOf(instruction: Instruction): readonly Value[] {
  switch (instruction.kind) {
    case "binary":
    case "compare":
      return [instruction.left, instruction.right];
    case "negate":
    case "freeze":
    case "cast":
    case "switch":
      return [instruction.value];
    case "select":
      return [instruction.condition, instruction.then, instruction.else];
    case "load":
      return [instruction.address];
    case "store":
      return [instruction.value, instruction.address];
    case "address":
      return [instruction.base, ...instruction.indexes];
    case "allocate":
      return instruction.count ? [instruction.count] : [];
    case "phi":
      return instruction.incoming.map(({ value }) => value);
    case "call":
      return [{ type: { kind: "pointer", space: 0 }, operand: instruction.callee }, ...instruction.arguments];
    case "extract":
      return [instruction.from, ...instruction.path];
    case "insert":
      return [instruction.into, instruction.value, ...instruction.path];
    case "shuffle":
      return [instruction.left, instruction.right, instruction.mask];
    case "branch":
      return [instruction.condition];
    case "return":
      return instruction.value ? [instruction.value] : [];
    default:
      return [];
  }
}

/** The names of the values that need slots. */
function sharedNames(blocks: readonly Block[]): Set<string> {
  const home = new Map<string, string>();
  const shared = new Set<string>();
  for (const { name, statements } of blocks)
    for (const { result, instruction } of statements)
      if (result !== undefined) {
        home.set(result, name);
        if (instruction.kind === "phi") shared.add(result);
      }
  for (const { name, statements } of blocks)
    for (const { instruction } of statements)
      if (instruction.kind !== "phi")
        for (const { operand } of operandsOf(instruction))
          if (operand.kind === "local" && home.has(operand.name) && home.get(operand.name) !== name)
            shared.add(operand.name);
  for (const { statements } of blocks)
    for (const { instruction } of statements)
      if (instruction.kind === "phi")
        for (const { from, value } of instruction.incoming)
          if (value.operand.kind === "local" && home.get(value.operand.name) !== from) shared.add(value.operand.name);
  return shared;
}

export class Values {
  private readonly parameters = new Map<string, Ids>();
  private readonly shared: ReadonlySet<string>;
  private readonly slots = new Map<string, readonly number[]>();
  /** What the block that is written has made or read so far. */
  private here = new Map<string, Ids>();

  constructor(
    private readonly numbers: Numbers,
    private readonly layout: Layout,
    blocks: readonly Block[],
    private readonly addressOf: (global: string) => IrValueId,
    private readonly constant: (instruction: Instruction, type: LlvmType) => Ids,
  ) {
    this.shared = sharedNames(blocks);
    for (const { statements } of blocks)
      for (const { result, instruction } of statements)
        if (instruction.kind === "phi") this.placeSlots(result!, instruction.type);
  }

  private placeSlots(name: string, type: LlvmType): readonly number[] {
    const slots = this.layout
      .leavesOf(type)
      .map(({ kind }) => this.numbers.builder.declareSlot(name, { kind: carrierOf(kind) }));
    this.slots.set(name, slots);
    return slots;
  }

  setParameter(name: string, ids: Ids): void {
    this.parameters.set(name, ids);
  }

  enterBlock(): void {
    this.here = new Map();
  }

  /** `write` writes code that runs instead of what follows it, so that what it reads is not there afterwards. */
  readonly inside = (write: () => void) => {
    const before = new Map(this.here);
    const code = this.numbers.inside(write);
    this.here = before;
    return code;
  };

  define(name: string, type: LlvmType, ids: Ids): void {
    this.here.set(name, ids);
    if (this.shared.has(name)) this.write(this.slots.get(name) ?? this.placeSlots(name, type), ids);
  }

  private write(slots: readonly number[], ids: Ids): void {
    slots.forEach((slot, index) => this.numbers.builder.emitSlotWrite(slot, ids[index]!));
  }

  /** What the `phi`s of `target` become on the way there from the block `from`. */
  passTo(target: Block, from: string): void {
    const moves = target.statements.flatMap(({ result, instruction }) => {
      if (instruction.kind !== "phi") return [];
      const { value } = instruction.incoming.find((arm) => arm.from === from)!;
      return value.operand.kind === "undefined" ? [] : [{ slots: this.slots.get(result!)!, ids: this.read(value) }];
    });
    for (const { slots, ids } of moves) this.write(slots, ids);
  }

  read({ type, operand }: Value): Ids {
    if (operand.kind === "local") return this.readLocal(operand.name, type);
    if (operand.kind === "global") return [this.addressOf(operand.name)];
    if (operand.kind === "constant") return this.constant(operand.instruction, type);
    if (operand.kind === "aggregate") return operand.items.flatMap((item) => this.read(item));
    if (operand.kind === "bytes") throw new UnsupportedLlvmError("a text as a value");
    return this.layout.leavesOf(type).map(({ kind, bits }) => {
      if (operand.kind === "floating") {
        const carrier = carrierOf(kind) as "f32" | "f64";
        return this.numbers.float(carrier, operand.value);
      }
      const value = operand.kind === "integer" ? BigInt.asUintN(bits, operand.value) : 0n;
      return this.numbers.constant(kind, value);
    });
  }

  one(value: Value): IrValueId {
    const [id, ...others] = this.read(value);
    if (id === undefined || others.length) throw new UnsupportedLlvmError("several numbers where one is expected");
    return id;
  }

  private readLocal(name: string, type: LlvmType): Ids {
    let ids = this.parameters.get(name) ?? this.here.get(name);
    if (!ids) {
      const slots = this.slots.get(name) ?? this.placeSlots(name, type);
      ids = slots.map((slot) => this.numbers.builder.emitSlotRead(slot));
      this.here.set(name, ids);
    }
    return ids;
  }
}

/** The value of an integer that is known while compiling. */
export function knownInteger({ operand }: Value): number | undefined {
  if (operand.kind === "zero") return 0;
  return operand.kind === "integer" ? Number(operand.value) : undefined;
}

export const isGlobal = (operand: Operand): operand is Operand & { readonly kind: "global"; readonly name: string } =>
  operand.kind === "global";
