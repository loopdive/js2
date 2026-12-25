// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Writes the instructions of a kernel as WGSL. */
import type { MemorySpace } from "../../core/memory-access.js";
import type { IrInstr, IrValueId } from "../../core/nodes.js";
import { completes, isEndless } from "./completion.js";
import { Jumps } from "./jumps.js";
import { type Declaration, gpuFunction } from "./machine.js";
import { Names, numberText, UnsupportedOnGpuError, type WgslType, wgslTypeOf } from "./names.js";
import { binaryExpression, type Expression, unaryExpression } from "./operators.js";

type Of<K extends IrInstr["kind"]> = Extract<IrInstr, { kind: K }>;

export class Statements {
  readonly names = new Names();
  readonly jumps = new Jumps();
  readonly needs = new Set<Declaration>();
  usesGroupMemory = false;
  private readonly lines: string[] = [];

  /** `atomic`: another instruction of the kernel changes the memory in one step, so each access has to say so. */
  constructor(
    private readonly slotTypes: readonly WgslType[],
    private readonly atomic: boolean,
  ) {}

  get text(): string {
    return this.lines.join("\n");
  }

  write(instructions: readonly IrInstr[]): void {
    for (const instruction of instructions) this.instruction(instruction);
  }

  private define(id: IrValueId | null, text: string, type: WgslType): void {
    if (id === null) return;
    this.lines.push(`let v${id} = ${text};`);
    this.names.set(id, `v${id}`, type);
  }

  private express(id: IrValueId | null, { text, type, needs = [] }: Expression): void {
    for (const name of needs) this.needs.add(name);
    this.define(id, text, type);
  }

  private instruction(instruction: IrInstr): void {
    const { names, lines } = this;
    switch (instruction.kind) {
      case "const":
        this.constant(instruction);
        return;
      case "binary": {
        this.express(instruction.result, binaryExpression(names, instruction.op, instruction.lhs, instruction.rhs));
        return;
      }
      case "unary": {
        this.express(instruction.result, unaryExpression(names, instruction.op, instruction.rand));
        return;
      }
      case "select": {
        const type = wgslTypeOf(instruction.resultType!);
        const [whenTrue, whenFalse] = [names.as(instruction.whenTrue, type), names.as(instruction.whenFalse, type)];
        this.define(
          instruction.result,
          `select(${whenFalse}, ${whenTrue}, ${names.as(instruction.condition, "bool")})`,
          type,
        );
        return;
      }
      case "slot.read":
        this.define(instruction.result, `s${instruction.slotIndex}`, this.slotTypes[instruction.slotIndex]!);
        return;
      case "slot.write": {
        const { slotIndex, value } = instruction;
        lines.push(`s${slotIndex} = ${names.as(value, this.slotTypes[slotIndex]!)};`);
        return;
      }
      case "memory.load": {
        const place = this.place(instruction.address, instruction.offset, instruction.space);
        const word = this.atomic && !instruction.space ? `atomicLoad(&${place})` : place;
        const type = accessedType(instruction.access);
        this.define(instruction.result, type === "u32" ? word : `bitcast<${type}>(${word})`, type);
        return;
      }
      case "memory.store": {
        accessedType(instruction.access);
        const place = this.place(instruction.address, instruction.offset, instruction.space);
        const word = names.as(instruction.newValue, "u32");
        lines.push(this.atomic && !instruction.space ? `atomicStore(&${place}, ${word});` : `${place} = ${word};`);
        return;
      }
      case "call":
        this.call(instruction);
        return;
      case "if.stmt":
        lines.push(`if (${names.as(instruction.cond, "bool")}) {`);
        this.write(instruction.then);
        if (instruction.else.length) lines.push("} else {");
        this.write(instruction.else);
        lines.push("}");
        return;
      case "while.loop":
        this.loop(instruction);
        return;
      case "labeled.block":
        lines.push("switch (0i) { default: {");
        this.nested(instruction.label, false, () => this.write(instruction.body), "} }");
        return;
      case "switch":
        this.switch(instruction);
        return;
      case "br.label":
        lines.push(this.jumps.jump(instruction.label, instruction.mode));
        return;
      case "early.return":
        lines.push("return;");
        return;
      default:
        throw new UnsupportedOnGpuError(`instruction ${instruction.kind}`);
    }
  }

  private nested(label: Of<"br.label">["label"] | undefined, isLoop: boolean, write: () => void, end: string): void {
    const behind = this.jumps.within(label, isLoop, write);
    this.lines.push(end, ...behind);
  }

  private constant({ value, result }: Of<"const">): void {
    if (value.kind === "f64" && Object.is(Math.fround(value.value), value.value))
      this.names.set(result!, numberText("f32", value.value), "f32");
    else if (value.kind === "i32" || value.kind === "f32")
      this.names.set(result!, numberText(value.kind, value.value), value.kind);
    else throw new UnsupportedOnGpuError(`constant of the type ${value.kind}`);
  }

  private place(address: IrValueId, offset: number, space: MemorySpace | undefined): string {
    const behind = offset ? ` + ${offset}u` : "";
    if (space) this.usesGroupMemory = true;
    return `${space ? "group_memory" : "memory"}[(${this.names.as(address, "u32")}${behind}) >> 2u]`;
  }

  private call({ target, args, result }: Of<"call">): void {
    const known = gpuFunction(target);
    if (!known) throw new UnsupportedOnGpuError(`function ${target.name}`);
    known.needs?.forEach((name) => this.needs.add(name));
    const text = known.text(args.map((id, index) => this.names.as(id, known.parameters[index]!)));
    if (known.result && result !== null) this.define(result, text, known.result);
    else this.lines.push(known.result ? `_ = ${text};` : `${text};`);
  }

  private loop(loop: Of<"while.loop">): void {
    const { cond, condValue, body, loopLabel, postCond } = loop;
    if (postCond) throw new UnsupportedOnGpuError("loop with its condition at the end");
    this.lines.push("loop {");
    const write = () => {
      if (!isEndless(loop)) {
        this.write(cond);
        this.lines.push(`if (!${this.names.as(condValue, "bool")}) { break; }`);
      }
      this.write(body);
    };
    this.nested(loopLabel, true, write, "}");
  }

  private switch({ disc, tests, bodies, breakLabel }: Of<"switch">): void {
    this.lines.push(`switch (${this.names.as(disc, "i32")}) {`);
    const write = () => {
      let together: string[] = [];
      tests.forEach((test, index) => {
        together.push(test === null ? "default" : numberText("i32", test));
        const body = bodies[index]!;
        const isLast = index === tests.length - 1;
        if (body.length === 0 && !isLast) return;
        if (!isLast && completes(body)) throw new UnsupportedOnGpuError("switch whose arms go on into each other");
        this.lines.push(`case ${together.join(", ")}: {`);
        this.write(body);
        this.lines.push("}");
        together = [];
      });
      if (!tests.includes(null)) this.lines.push("default: {}");
    };
    this.nested(breakLabel, false, write, "}");
  }
}

/** The memory consists of words of 32 bits. */
function accessedType(access: Of<"memory.load">["access"]): WgslType {
  if (access === "int32") return "i32";
  if (access === "float32") return "f32";
  throw new UnsupportedOnGpuError(`access to memory as ${access}`);
}
