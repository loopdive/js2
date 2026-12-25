// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The two modules that only the library in Python can import: the kernels in C, and questions to the evaluation. */
import { refuse } from "../diagnostics.js";
import type { Evaluator } from "./evaluator.js";
import { calculated } from "./scalars.js";
import {
  type Arguments,
  type Builtin,
  Cells,
  type ClassObject,
  int,
  isNumber,
  isScalar,
  ModuleObject,
  NONE,
  type Scalar,
  type Tuple,
  typeName,
  type Value,
} from "./values.js";

/** The kernels with a result; the others write into the memory they are given. */
export const KERNEL_RESULTS: Readonly<Record<string, "int" | "float">> = {
  allocate: "int",
  cross_entropy: "int",
  embedding: "int",
  mark: "int",
  load: "float",
  load_int: "int",
};

/** Any name is a kernel: the translation of the program that is left finds out whether there is one. */
export function kernelModule(run: () => Evaluator): ModuleObject {
  const cells = new (class extends Cells {
    override get(name: string): Value {
      return { kind: "builtin", name, call: ({ values }, at) => called(run(), name, values, at) };
    }
  })();
  return new ModuleObject("_kernels", cells, "library");
}

/** The name of a kernel in the program that is left. */
const KERNEL_PREFIX = "kernel_";

const called = (run: Evaluator, name: string, values: readonly Value[], at: Parameters<Builtin["call"]>[1]): Value => {
  const { residual } = run;
  const args = values.map((value) =>
    residual.of(
      isScalar(value) && isNumber(value) ? value : refuse(`a kernel takes numbers, not ${typeName(value)}`, at),
    ),
  );
  residual.kernels.add(KERNEL_PREFIX + name);
  const call = residual.call(KERNEL_PREFIX + name, args);
  const type = KERNEL_RESULTS[name];
  if (type) return residual.hold(type, call);
  residual.emit({ kind: "expression", value: call });
  return NONE;
};

export function stagedModule(run: () => Evaluator): ModuleObject {
  const calls: Readonly<Record<string, (args: Arguments, at: Parameters<Builtin["call"]>[1]) => Value>> = {
    /** The decorator of a class whose instances never change: see `ClassObject.isValue`. */
    value: ({ values: [type] }) => {
      (type as ClassObject).isValue = true;
      return type!;
    },
    /** The tuple as a `torch.Size`. */
    size: ({ values: [sizes] }) => ({ ...(sizes as Tuple), shownAs: "torch.Size" }),
    /** A product that is the same variable for the same factors in any order. */
    product: ({ values: [factors] }, at) => {
      const all = run().iterate(factors!, at) as readonly Scalar[];
      const constants = all.reduce((total, factor) => (factor.kind === "int" ? total * factor.value : total), 1);
      const others = all.flatMap((factor) => (factor.kind === "dynamic" ? [factor] : []));
      others.sort((left, right) => (left.name < right.name ? -1 : 1));
      return others.reduce<Scalar>(
        (total, factor) => calculated(run().residual, "*", total, factor, at)!,
        int(constants),
      );
    },
    /** 0, 1, 2 and so on: a list of the program that is left where the number is known only there. */
    indices: ({ values: [count] }) => {
      const { residual } = run();
      const number = count as Scalar;
      if (number.kind !== "dynamic") return { kind: "range", start: int(0), stop: number, step: int(1) };
      return residual.once(`indices ${number.name}`, () => {
        const list = residual.hold("list[int]", residual.make({ kind: "list", elements: [] }));
        const index = residual.fresh("int");
        const append = residual.make({ kind: "attribute", object: residual.of(list), name: "append" });
        const value = residual.make({ kind: "call", callee: append, args: [residual.of(index)], keywords: [] });
        residual.emit({
          kind: "for",
          target: residual.of(index),
          iterable: residual.call("range", [residual.of(number)]),
          body: residual.inside(() => residual.emit({ kind: "expression", value })),
        });
        return list;
      });
    },
  };
  const cells: Cells = new Cells(Object.entries(calls).map(([name, call]) => [name, { kind: "builtin", name, call }]));
  cells.set("float", { kind: "builtin", name: "float", call: () => NONE });
  return new ModuleObject("_staged", cells, "library");
}
