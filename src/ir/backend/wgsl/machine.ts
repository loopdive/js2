// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a kernel calls with a name that begins with `gpu.`: its place, functions on numbers, and what the threads of
 * a group do together. Those with code of their own in WGSL are declared where a kernel uses them.
 */
import type { IrInstr } from "../../core/nodes.js";
import type { WgslType } from "./names.js";

interface GpuFunction {
  readonly parameters: readonly WgslType[];
  readonly result: WgslType | undefined;
  readonly text: (args: readonly string[]) => string;
  /** The parts of `DECLARATIONS` that it needs. */
  readonly needs?: readonly Declaration[];
  /** It changes the memory of the device in one step. */
  readonly isAtomic?: true;
}

const called = (
  name: string,
  parameters: readonly WgslType[],
  result: WgslType | undefined,
  needs: readonly Declaration[] = [],
): GpuFunction => ({ parameters, result, text: (args) => `${name}(${args.join(", ")})`, needs });
const onFloats = (name: string, count = 1, needs?: readonly Declaration[]): GpuFunction =>
  called(
    name,
    Array.from({ length: count }, () => "f32" as const),
    "f32",
    needs,
  );
const atomic = (name: "atomic_add_float" | "atomic_increment", value: WgslType): GpuFunction => ({
  ...called(name, ["u32", value], value, [name]),
  isAtomic: true,
});
const place = (text: string): GpuFunction => ({ parameters: [], result: "u32", text: () => text });

/** A change of the device's memory in one step. `next` is the new word, made of the `old` one and `given`. */
const atomicChange = (
  name: string,
  type: WgslType,
  next: string,
): string => `fn ${name}(address: u32, given: ${type}) -> ${type} {
  var old = atomicLoad(&memory[address >> 2u]);
  loop {
    let answer = atomicCompareExchangeWeak(&memory[address >> 2u], old, ${next});
    if (answer.exchanged) { return bitcast<${type}>(old); }
    old = answer.old_value;
  }
}`;

/** CUDA's barrier is one for both kinds of memory. */
const BARRIER = "storageBarrier(); workgroupBarrier();";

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
  ${BARRIER}
  round = round ^ 1u;
  return select(select(1i, 2i, (found & 2u) != 0u), 0i, found == 0u);
}`,
  barrier: `fn barrier() { ${BARRIER} }`,
  isNan: `fn is_nan(value: f32) -> bool { return (bitcast<u32>(value) & 0x7fffffffu) > 0x7f800000u; }`,
  /** WGSL does not say what becomes of a NaN, nor that the largest integers are those of 32 bits. */
  toInt: `fn to_i32(value: f32) -> i32 {
  if (is_nan(value)) { return 0i; }
  return select(i32(value), 2147483647i, value >= 2147483648f);
}
fn to_u32(value: f32) -> u32 {
  if (is_nan(value)) { return 0u; }
  return select(u32(value), 4294967295u, value >= 4294967296f);
}`,
  /** WGSL's own is only defined for a positive base. */
  pow: `fn pow_of(base: f32, exponent: f32) -> f32 {
  if (exponent == 0f) { return 1f; }
  if (!(base < 0f)) { return pow(base, exponent); }
  if (trunc(exponent) != exponent) { return bitcast<f32>(no_bits | 2143289344u); }
  let size = pow(-base, exponent);
  return select(size, -size, fract(abs(exponent) * 0.5f) != 0f);
}`,
  tanh: `fn tanh_of(value: f32) -> f32 { return tanh(clamp(value, -20f, 20f)); }`,
  atomic_add_float: atomicChange("atomic_add_float", "f32", "bitcast<u32>(bitcast<f32>(old) + given)"),
  atomic_increment: atomicChange("atomic_increment", "u32", "select(old + 1u, 0u, old >= given)"),
} as const;

export type Declaration = keyof typeof DECLARATIONS;

const axes = (name: string, text: (axis: string) => string) =>
  ["x", "y", "z"].map((axis) => [`${name}.${axis}`, place(text(axis))] as const);

const GPU_FUNCTIONS: Readonly<Record<string, GpuFunction>> = {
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
  tanh: onFloats("tanh_of", 1, ["tanh"]),
  cosh: onFloats("cosh"),
  max: onFloats("max", 2),
  min: onFloats("min", 2),
  pow: onFloats("pow_of", 2, ["pow"]),
  fma: onFloats("fma", 3),
  barrier: { parameters: [], result: undefined, text: () => "barrier()", needs: ["barrier"] },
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
  atomicAddFloat: atomic("atomic_add_float", "f32"),
  atomicIncrement: atomic("atomic_increment", "u32"),
};

/** What a call means here, if it is one of these. */
export function gpuFunction({ binding }: Extract<IrInstr, { kind: "call" }>["target"]): GpuFunction | undefined {
  return binding.kind === "intrinsic" ? GPU_FUNCTIONS[binding.symbol.replace(/^gpu\./, "")] : undefined;
}
