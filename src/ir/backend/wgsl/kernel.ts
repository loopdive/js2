// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A function of the IR as a compute shader of WebGPU. Each thread runs the function once. All kernels see the same
 * memory of the device, in which an address is a number of bytes; the arguments lie in a small buffer of their own.
 * Who launches it sets the constants `group_size_x` and its siblings, and `group_words`, the size of the memory that
 * the threads of a group share.
 */
import { forEachInstrDeep, type IrFunction, type IrInstr } from "../../core/nodes.js";
import { DECLARATIONS, gpuFunction } from "./machine.js";
import { type WgslType, wgslTypeOf } from "./names.js";
import { Statements } from "./statements.js";

const AXES = ["x", "y", "z"];

function usesAtomics(instructions: readonly IrInstr[]): boolean {
  let found = false;
  const visit = (instruction: IrInstr) => {
    if (instruction.kind === "call") found ||= gpuFunction(instruction.target)?.isAtomic === true;
  };
  for (const instruction of instructions) forEachInstrDeep(instruction, visit);
  return found;
}

export function wgslOfKernel({ params, slots = [], blocks }: IrFunction): string {
  const { instrs } = blocks[0]!;
  const atomic = usesAtomics(instrs);
  const slotTypes = slots.map(({ type }): WgslType => wgslTypeOf({ kind: "val", val: type }));
  const statements = new Statements(slotTypes, atomic);
  const parameterTypes = params.map(({ type }) => wgslTypeOf(type));
  params.forEach(({ value }, index) => statements.names.set(value, `arguments.p${index}`, parameterTypes[index]!));
  statements.write(instrs);

  // How many groups there are, and which of them is the first of this launch.
  const launch = ["groups", "first_group"].flatMap((name) => AXES.map((axis) => `${name}_${axis}: u32,`));
  return [
    "struct Arguments {",
    ...launch,
    ...parameterTypes.map((type, index) => `p${index}: ${type},`),
    "}",
    `@group(0) @binding(0) var<storage, read_write> memory: array<${atomic ? "atomic<u32>" : "u32"}>;`,
    "@group(0) @binding(1) var<uniform> arguments: Arguments;",
    ...AXES.map((axis) => `override group_size_${axis}: u32 = 1u;`),
    "override group_threads: u32 = group_size_x * group_size_y * group_size_z;",
    "var<private> no_bits: u32 = 0u;",
    "var<private> thread_index: u32;",
    ...(statements.jumps.usesVariable ? ["var<private> leaving: u32 = 0u;"] : []),
    ...(statements.usesGroupMemory
      ? ["override group_words: u32 = 1u;", "var<workgroup> group_memory: array<u32, group_words>;"]
      : []),
    ...[...statements.needs].map((name) => DECLARATIONS[name]),
    `@compute @workgroup_size(${AXES.map((axis) => `group_size_${axis}`).join(", ")})`,
    "fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,",
    "        @builtin(local_invocation_index) index: u32) {",
    "thread_index = index;",
    ...slotTypes.map((type, index) => `var s${index}: ${type};`),
    statements.text,
    "}",
    "",
  ].join("\n");
}
