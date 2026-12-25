// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A function of the IR as a compute shader of WebGPU. Each thread runs the function once. All kernels see the same
 * memory of the device, in which an address is a number of bytes; the arguments lie in a small buffer of their own.
 */
import type { IrFunction, IrInstr } from "../../core/nodes.js";
import { DECLARATIONS } from "./machine.js";
import { type WgslType, wgslTypeOf } from "./names.js";
import { Statements } from "./statements.js";

export type Triple = readonly [x: number, y: number, z: number];

export interface GroupShape {
  /** How many threads a group has in each direction. */
  readonly size: Triple;
  /** The bytes that the threads of a group share. */
  readonly memory: number;
}

const AXES = ["x", "y", "z"];
/** What the launch says stands before the arguments: how many groups there are, and which of them is the first here. */
export const LAUNCH_WORDS = 6;

const usesAtomics = (instructions: readonly IrInstr[]): boolean =>
  JSON.stringify(instructions, (_, value: unknown) => (typeof value === "bigint" ? 0 : value)).includes('"gpu.atomic');

export function wgslOfKernel({ params, slots = [], blocks }: IrFunction, { size, memory }: GroupShape): string {
  const { instrs } = blocks[0]!;
  const atomic = usesAtomics(instrs);
  const slotTypes = slots.map(({ type }): WgslType => wgslTypeOf({ kind: "val", val: type }));
  const statements = new Statements(slotTypes, atomic);
  const parameterTypes = params.map(({ type }) => wgslTypeOf(type));
  params.forEach(({ value }, index) => statements.names.set(value, `arguments.p${index}`, parameterTypes[index]!));
  statements.write(instrs);

  const launch = ["groups", "first_group"].flatMap((name) => AXES.map((axis) => `${name}_${axis}: u32,`));
  return [
    "struct Arguments {",
    ...launch,
    ...parameterTypes.map((type, index) => `p${index}: ${type},`),
    "}",
    `@group(0) @binding(0) var<storage, read_write> memory: array<${atomic ? "atomic<u32>" : "u32"}>;`,
    "@group(0) @binding(1) var<uniform> arguments: Arguments;",
    ...size.map((threads, index) => `const group_size_${AXES[index]}: u32 = ${threads}u;`),
    `const group_threads: u32 = ${size[0] * size[1] * size[2]}u;`,
    "var<private> no_bits: u32 = 0u;",
    "var<private> thread_index: u32;",
    ...(statements.jumps.usesVariable ? ["var<private> leaving: u32 = 0u;"] : []),
    ...(memory ? [`var<workgroup> group_memory: array<u32, ${Math.ceil(memory / 4)}>;`] : []),
    ...[...statements.needs].map((name) => DECLARATIONS[name]),
    `@compute @workgroup_size(${size.join(", ")})`,
    "fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,",
    "        @builtin(local_invocation_index) index: u32) {",
    "thread_index = index;",
    ...slotTypes.map((type, index) => `var s${index}: ${type};`),
    statements.text,
    "}",
    "",
  ].join("\n");
}
