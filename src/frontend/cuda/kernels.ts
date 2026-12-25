// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The kernels of a CUDA program as functions of our IR. An address is one of the device's memory, or of that of the
 * group. What only a GPU has is a call of a function whose name begins with `gpu.`.
 */
import { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrFunction, IrValueId } from "../../ir/core/nodes.js";
import type { IrFuncRef } from "../../ir/core/value-references.js";
import { createIrSourceId } from "../../shared/contracts/identity-values.js";
import { irTypeOf } from "../addressed-module.js";
import { calledIntrinsic } from "../llvm/intrinsics.js";
import { alignedTo, Layout, UnsupportedLlvmError } from "../llvm/layout.js";
import { FunctionBody, type FunctionHome } from "../llvm/lower-function.js";
import { parseLlvm } from "../llvm/parse-module.js";
import { withoutImpossibleWays } from "../llvm/reachable.js";
import type { LlvmFunction, LlvmModule } from "../llvm/syntax.js";
import { type Ids, isGlobal, knownInteger } from "../llvm/values.js";
import { sourceUnitId } from "../program-input.js";
import { carrierOf, Numbers } from "../rust/numbers.js";
import { BARRIER, inPhases, OFFER, TAKE, WAIT } from "./phases.js";

export interface Kernel {
  readonly name: string;
  readonly code: IrFunction;
  /** How many bytes the variables take that the threads of a group share. Those whose size the launch says follow. */
  readonly groupMemory: number;
}

/** Of `__gpu_index`, in the order of its first argument. */
const PLACES = ["thread", "group", "groupSize", "groups"] as const;
const AXES = ["x", "y", "z"] as const;

/** The functions that CUDA programs call, by their names in C++. */
const FUNCTIONS: Readonly<Record<string, string>> = {
  expf: "exp",
  logf: "log",
  sqrtf: "sqrt",
  rsqrtf: "inverseSqrt",
  tanhf: "tanh",
  coshf: "cosh",
  fmaxf: "max",
  fminf: "min",
  powf: "pow",
  "llvm.fma.f32": "fma",
  __gpu_shuffle_xor: "exchange_xor",
  __gpu_shuffle_down: "exchange_down",
  [`${TAKE}_xor`]: "take_xor",
  [`${TAKE}_down`]: "take_down",
  [OFFER]: "offer",
  [WAIT]: "wait",
  [BARRIER]: "barrier",
  __gpu_atomic_add: "atomicAddFloat",
  __gpu_atomic_inc: "atomicIncrement",
};

/** `_Z4expff` is `expf`. */
function plainName(name: string): string {
  const [, length, rest] = /^_Z(\d+)(.*)$/.exec(name) ?? [];
  return length ? rest!.slice(0, Number(length)) : name;
}

const gpuFunction = (name: string): IrFuncRef => ({
  kind: "func",
  name: `gpu.${name}`,
  binding: { kind: "intrinsic", symbol: `gpu.${name}` },
});

class KernelHome implements FunctionHome {
  groupMemory = 0;
  private readonly places = new Map<string, number>();

  constructor(
    private readonly module: LlvmModule,
    readonly layout: Layout,
    names: ReadonlySet<string>,
  ) {
    const own = [...module.globals.values()].filter(({ name, space }) => space === 3 && names.has(name));
    const isOpen = (size: number) => size === 0;
    const sized = own.map((variable) => ({ ...variable, size: layout.sizeOf(variable.type) }));
    // Those without a size begin where the others end, all at the same place.
    for (const { name, size } of sized.sort((a, b) => Number(isOpen(a.size)) - Number(isOpen(b.size)))) {
      this.places.set(name, this.groupMemory);
      this.groupMemory = alignedTo(this.groupMemory + size, 16);
    }
  }

  addressOf(name: string, numbers: Numbers): IrValueId {
    const place = this.places.get(name);
    if (place === undefined) throw new UnsupportedLlvmError(`the variable ${name} on the GPU`);
    return numbers.word(place);
  }

  call(body: FunctionBody, call: Parameters<FunctionHome["call"]>[1]): Ids {
    if (!isGlobal(call.callee)) throw new UnsupportedLlvmError("a call of a pointer on the GPU");
    const { name } = call.callee;
    const { builder } = body.numbers;
    const result = call.returns.kind === "void" ? null : irTypeOf(carrierOf(body.leaf(call.returns).kind));
    if (name === "__gpu_index") {
      const [place, axis] = call.arguments.map((argument) => knownInteger(argument)!);
      return [builder.emitCall(gpuFunction(`${PLACES[place!]}.${AXES[axis!]}`), [], result!)];
    }
    const known = FUNCTIONS[plainName(name)];
    if (!known) {
      const ids = calledIntrinsic(body, name, call);
      if (ids) return ids;
      throw new UnsupportedLlvmError(`the function ${name} on the GPU`);
    }
    const passed = call.arguments.flatMap((argument) => body.values.read(argument));
    const id = builder.emitCall(gpuFunction(known), passed, result);
    return id === null ? [] : [id];
  }

  allocate(): never {
    throw new UnsupportedLlvmError("a variable with an address on the GPU");
  }

  leave({ numbers }: FunctionBody): void {
    numbers.builder.emitEarlyReturn(null);
  }

  trap(body: FunctionBody): void {
    this.leave(body);
  }
}

function globalNames({ blocks }: LlvmFunction): Set<string> {
  const names = new Set<string>();
  JSON.stringify(blocks, (_, value: unknown) => {
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "object" && value && "kind" in value && value.kind === "global" && "name" in value)
      names.add(String(value.name));
    return value;
  });
  return names;
}

function kernelOf(module: LlvmModule, layout: Layout, definition: LlvmFunction, ordinal: number): Kernel {
  const { name } = definition;
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: "<kernels>" });
  const id = { unitId: sourceUnitId(sourceId, "top-level-function", ordinal), name };
  const builder = new IrFunctionBuilder(id, [], false, new AllocSiteRegistry());
  const home = new KernelHome(module, layout, globalNames(definition));
  const blocks = inPhases(withoutImpossibleWays(definition.blocks!));
  const body = new FunctionBody(home, definition, blocks, new Numbers(builder));
  for (const parameter of definition.parameters) {
    const { kind } = body.leaf(parameter.type);
    body.values.setParameter(parameter.name, [builder.addParam(`arg${parameter.name}`, irTypeOf(carrierOf(kind)))]);
  }
  builder.openBlock();
  body.write();
  builder.terminate({ kind: "unreachable" });
  return { name, code: builder.finish(), groupMemory: home.groupMemory };
}

/** `text`: what clang writes for the device. */
export function kernelsOf(text: string): Kernel[] {
  const module = parseLlvm(text);
  const layout = Layout.of(text);
  return [...module.kernels].map((name, ordinal) => kernelOf(module, layout, module.functions.get(name)!, ordinal));
}
