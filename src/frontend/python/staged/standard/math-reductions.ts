// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython mathmodule.c owns the algorithms. Python values stay on the evaluator heap. */
import { MATH_DATA } from "../../../../stdlib/generated/python-math.js";
import type { Node } from "../../syntax.js";
import { refuse } from "../../diagnostics.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { iteratorOf, MAX_PASSES } from "../iteration.js";
import { operated } from "../operators.js";
import { accepts, type checkArguments } from "../signatures.js";
import { float, int, tuple, type Value } from "../values.js";
import { kernelModule } from "./standalone-kernel.js";

const compiled = kernelModule(MATH_DATA);
export type Reduction = "hypot" | "dist" | "sumprod" | "fsum";
type Special = "ulp" | "erf" | "erfc" | "gamma" | "lgamma";
type Kernel = Record<Special, (x: number) => number> & {
  readonly memory: WebAssembly.Memory;
  nextafter(x: number, y: number, count: bigint, given: number): number;
  frexp(x: number): number;
  exponent(): number;
  inv(p: number, mu: number, sigma: number): number;
  fsum(): number;
  sumprod(): number;
  hypot(length: number): number;
  dist(left: number, right: number): number;
  code(): number;
  detail(): number;
};

class Frame {
  private values: (Value | undefined)[] = [undefined, undefined, undefined];
  private free: number[] = [];
  private input?: {
    pull(index: number): Value | undefined;
    number(v: Value): number;
    operate(op: "+" | "*", a: Value, b: Value): Value;
  };

  private hold(value: Value): number {
    const index = this.free.pop() ?? this.values.length;
    this.values[index] = value;
    return index;
  }

  readonly kernel = new WebAssembly.Instance(compiled(), {
    python: {
      pull: (i: number) => {
        const value = this.input!.pull(i - 1);
        return value ? this.hold(value) : 0;
      },
      release: (i: number) => {
        if (i < 3) return;
        this.values[i] = undefined;
        this.free.push(i);
      },
      kind: (i: number) => {
        switch (this.values[i]!.kind) {
          case "int":
          case "wide":
            return 1;
          case "float":
            return 2;
          case "bool":
            return 3;
          default:
            return 0;
        }
      },
      number: (i: number, integer: number) => {
        const value = this.values[i]!;
        // Let CPython distinguish C long overflow from double overflow.
        if (integer && value.kind === "wide") return Number(value.value);
        return this.input!.number(value);
      },
      box: (x: number, integer: number) => this.hold(integer ? int(x) : float(x)),
      add: (a: number, b: number) => this.hold(this.input!.operate("+", this.values[a]!, this.values[b]!)),
      multiply: (a: number, b: number) => this.hold(this.input!.operate("*", this.values[a]!, this.values[b]!)),
    },
  }).exports as unknown as Kernel;

  failure(at: Node): never {
    const exception = ["", "OverflowError", "ValueError", "MemoryError"][this.kernel.code()];
    if (!exception) return refuse("unexpected CPython math kernel failure", at);
    const start = this.kernel.detail();
    const bytes = new Uint8Array(this.kernel.memory.buffer);
    return raise(exception, new TextDecoder().decode(bytes.subarray(start, bytes.indexOf(0, start))), at);
  }

  evaluate(run: Evaluator, name: Reduction, args: readonly Value[], at: Node, number: (v: Value) => number): Value {
    const vectors = name === "hypot" ? [args] : name === "dist" ? args.map((v) => run.iterate(v, at)) : [];
    const streams = vectors.length ? [] : args.map((v) => iteratorOf(run, v, at));
    let steps = 0;
    this.input = {
      number,
      pull(index) {
        if (!index && !run.live && steps++ >= MAX_PASSES)
          return refuse("math." + name + " exceeds the iteration limit", at);
        return streams[index]!.next(at);
      },
      operate: (op, a, b) => operated(run, op, a, b, at),
    };
    for (const vector of vectors) for (const v of vector) this.values.push(v);
    const result = this.kernel[name](vectors[0]?.length ?? 0, vectors[1]?.length ?? 0);
    return this.finish(result, at);
  }

  finish(result: number, at: Node): Value {
    if (!result) return this.failure(at);
    const value = this.values[result]!;
    this.input = undefined;
    this.values.length = 3;
    this.free.length = 0;
    return value;
  }
}

// A nested Python conversion can call math again. Borrow only a clean frame.
// A callback exception can unwind the Wasm stack, so never reuse that instance.
let idle: Frame | undefined;
export const special =
  (name: Special) =>
  (x: number): number =>
    (idle ??= new Frame()).kernel[name](x);

export function nextAfter(x: number, y: number, count: bigint | undefined, at: Node): Value {
  if (count !== undefined && count < 0n) return raise("ValueError", "steps must be a non-negative integer", at);
  const max = (1n << 64n) - 1n;
  const frame = (idle ??= new Frame());
  const steps = count ?? 1n;
  return frame.finish(frame.kernel.nextafter(x, y, steps > max ? max : steps, Number(count !== undefined)), at);
}

export function decompose(x: number): Value {
  const { kernel } = (idle ??= new Frame());
  return tuple([float(kernel.frexp(x)), int(kernel.exponent())]);
}

export function quantile(p: number, mu: number, sigma: number, at: Node): Value {
  const frame = (idle ??= new Frame());
  const result = frame.kernel.inv(p, mu, sigma);
  if (!frame.kernel.code()) return float(result);
  idle = undefined;
  return frame.failure(at);
}

export function reduceMath(
  run: Evaluator,
  name: Reduction,
  args: readonly Value[],
  at: Node,
  number: (v: Value) => number,
): Value {
  const frame = idle ?? new Frame();
  idle = undefined;
  const result = frame.evaluate(run, name, args, at, number);
  idle = frame;
  return result;
}

export const mathArguments: typeof checkArguments = (name, signature, args, at) => {
  if (accepts(signature, args)) return;
  const n = args.values.length;
  if (args.keywords.size && !signature.keywords.length)
    return raise("TypeError", "math." + name + "() takes no keyword arguments", at);
  if (n < signature.least || n > signature.most) {
    if (signature.least === signature.most && signature.most === 1)
      return raise("TypeError", "math." + name + "() takes exactly one argument (" + n + " given)", at);
    const count =
      signature.least === signature.most
        ? String(signature.least)
        : n < signature.least
          ? "at least " + signature.least
          : "at most " + signature.most;
    return raise("TypeError", name + " expected " + count + " arguments, got " + n, at);
  }
  const key = [...args.keywords.keys()].find((k) => !signature.keywords.includes(k));
  return raise("TypeError", name + "() got an unexpected keyword argument '" + key + "'", at);
};
