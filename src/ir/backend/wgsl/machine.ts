// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a kernel calls with a name that begins with `gpu.`: its place, functions on numbers, and what the threads of
 * a group do together. Those with code of their own in WGSL are declared where a kernel uses them.
 */
import type { WgslType } from "./names.js";

interface GpuFunction {
  readonly parameters: readonly WgslType[];
  readonly result: WgslType | undefined;
  readonly text: (args: readonly string[]) => string;
  /** The parts of `DECLARATIONS` that it needs. */
  readonly needs?: readonly Declaration[];
}

const onFloats = (name: string, count = 1): GpuFunction => ({
  parameters: Array.from({ length: count }, () => "f32" as const),
  result: "f32",
  text: (args) => `${name}(${args.join(", ")})`,
});
const called = (
  name: string,
  parameters: readonly WgslType[],
  result: WgslType | undefined,
  needs: readonly Declaration[],
): GpuFunction => ({ parameters, result, text: (args) => `${name}(${args.join(", ")})`, needs });
const place = (text: string): GpuFunction => ({ parameters: [], result: "u32", text: () => text });

/** The threads whose values are exchanged. */
const NEIGHBOURS = 32;

export const DECLARATIONS = {
  /** Values that threads show each other. Those of a round and the next lie apart, so that nobody overwrites them. */
  shown: `var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % ${NEIGHBOURS}u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}`,
  exchange: `fn exchange(value: f32, other: u32) -> f32 {
  shown[thread_index] = value;
  workgroupBarrier();
  let found = shown[other];
  workgroupBarrier();
  return found;
}`,
  /** 0: all threads have ended; 1: nobody waits for neighbours, so the barrier opens; 2: only the neighbours go on. */
  wait: `var<workgroup> waiting: atomic<u32>;
fn wait(for_whom: i32) -> i32 {
  if (for_whom != 0i) { atomicOr(&waiting, u32(for_whom)); }
  let found = workgroupUniformLoad(&waiting);
  if (thread_index == 0u) { atomicStore(&waiting, 0u); }
  workgroupBarrier();
  round = round ^ 1u;
  return select(select(1i, 2i, (found & 2u) != 0u), 0i, found == 0u);
}`,
  tanh: `fn tanh_of(value: f32) -> f32 { return tanh(clamp(value, -20f, 20f)); }`,
  atomicAddFloat: `fn atomic_add_float(address: u32, value: f32) -> f32 {
  var old = atomicLoad(&memory[address >> 2u]);
  loop {
    let answer = atomicCompareExchangeWeak(&memory[address >> 2u], old, bitcast<u32>(bitcast<f32>(old) + value));
    if (answer.exchanged) { return bitcast<f32>(old); }
    old = answer.old_value;
  }
}`,
  atomicIncrement: `fn atomic_increment(address: u32, most: u32) -> u32 {
  var old = atomicLoad(&memory[address >> 2u]);
  loop {
    let answer = atomicCompareExchangeWeak(&memory[address >> 2u], old, select(old + 1u, 0u, old >= most));
    if (answer.exchanged) { return old; }
    old = answer.old_value;
  }
}`,
} as const;

export type Declaration = keyof typeof DECLARATIONS;

const axes = (name: string, text: (axis: string) => string) =>
  ["x", "y", "z"].map((axis) => [`${name}.${axis}`, place(text(axis))] as const);

export const GPU_FUNCTIONS: Readonly<Record<string, GpuFunction>> = {
  ...Object.fromEntries([
    ...axes("thread", (axis) => `thread.${axis}`),
    ...axes("group", (axis) => `(group.${axis} + arguments.first_group_${axis})`),
    ...axes("groupSize", (axis) => `group_size_${axis}`),
    ...axes("groups", (axis) => `arguments.groups_${axis}`),
  ]),
  exp: onFloats("exp"),
  log: onFloats("log"),
  sqrt: onFloats("sqrt"),
  inverseSqrt: onFloats("inverseSqrt"),
  tanh: { ...onFloats("tanh_of"), needs: ["tanh"] },
  cosh: onFloats("cosh"),
  max: onFloats("max", 2),
  min: onFloats("min", 2),
  pow: onFloats("pow", 2),
  fma: onFloats("fma", 3),
  barrier: { parameters: [], result: undefined, text: () => "workgroupBarrier()" },
  exchange_xor: {
    parameters: ["f32", "u32"],
    result: "f32",
    text: ([value, by]) => `exchange(${value}, neighbour_xor(${by}))`,
    needs: ["shown", "exchange"],
  },
  exchange_down: {
    parameters: ["f32", "u32", "u32"],
    result: "f32",
    text: ([value, by, width]) => `exchange(${value}, neighbour_down(${by}, ${width}))`,
    needs: ["shown", "exchange"],
  },
  offer: {
    parameters: ["f32"],
    result: undefined,
    text: ([value]) => `shown[round * group_threads + thread_index] = ${value}`,
    needs: ["shown"],
  },
  take_xor: {
    parameters: ["u32"],
    result: "f32",
    text: ([by]) => `shown[(round ^ 1u) * group_threads + neighbour_xor(${by})]`,
    needs: ["shown"],
  },
  take_down: {
    parameters: ["u32", "u32"],
    result: "f32",
    text: ([by, width]) => `shown[(round ^ 1u) * group_threads + neighbour_down(${by}, ${width})]`,
    needs: ["shown"],
  },
  wait: called("wait", ["i32"], "i32", ["shown", "wait"]),
  atomicAddFloat: called("atomic_add_float", ["u32", "f32"], "f32", ["atomicAddFloat"]),
  atomicIncrement: called("atomic_increment", ["u32", "u32"], "u32", ["atomicIncrement"]),
};
