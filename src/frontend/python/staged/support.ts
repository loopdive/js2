// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The two modules that only the library in Python can import: the kernels in C, and questions to the evaluation. */
import { dictOf } from "./dicts.js";
import { collected, elementType } from "./loops.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { calculated } from "./scalars.js";
import {
  type Arguments,
  Cells,
  bool,
  type ClassObject,
  type Dynamic,
  type Instance,
  int,
  isConstant,
  isNumber,
  isScalar,
  ListObject,
  ModuleObject,
  NONE,
  type Scalar,
  str,
  type Tuple,
  typeName,
  type Value,
} from "./values.js";

const KERNEL = /^(int |float |double |void \*)kernel_(\w+)/gm;

/** Any name is a kernel: the translation of the program that is left finds out whether there is one. */
export function kernelModule(run: () => Evaluator, texts: ReadonlySet<string>): ModuleObject {
  /** What each kernel gives, as its declaration in C says: an address is an integer here. */
  const results = new Map<string, "int" | "float">();
  const read = new Set<string>();
  const resultOf = (name: string) => {
    for (const text of texts) {
      if (read.has(text)) continue;
      read.add(text);
      for (const [, type, kernel] of text.matchAll(KERNEL))
        results.set(kernel!, type === "float " || type === "double " ? "float" : "int");
    }
    return results.get(name);
  };
  const cells = new (class extends Cells {
    override get(name: string): Value {
      return { kind: "builtin", name, call: ({ values }, at) => called(run(), name, resultOf(name), values, at) };
    }
  })();
  return new ModuleObject("_kernels", cells, "library");
}

/** The name of a kernel in the program that is left. */
const KERNEL_PREFIX = "kernel_";

const called = (
  run: Evaluator,
  name: string,
  type: "int" | "float" | undefined,
  values: readonly Value[],
  at: Node,
): Value => {
  const { residual } = run;
  const args = values.map((value) => {
    if (!isScalar(value) || !isNumber(value)) return refuse(`a kernel takes numbers, not ${typeName(value)}`, at);
    if (isConstant(value)) return residual.of(value.kind === "bool" ? int(Number(value.value)) : value);
    const given = residual.of(value);
    return typeName(value) === "bool"
      ? residual.make({ kind: "arithmetic", operator: "+", left: residual.of(int(0)), right: given })
      : given;
  });
  residual.kernels.add(KERNEL_PREFIX + name);
  const call = residual.call(KERNEL_PREFIX + name, args);
  if (type) {
    const held = residual.hold(type, call);
    if (name === "allocate") residual.allocated.add(held.name);
    return held;
  }
  residual.emit({ kind: "expression", value: call });
  return NONE;
};

const nameIn = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("this takes a name", at);

export function stagedModule(run: () => Evaluator): ModuleObject {
  const calls: Readonly<Record<string, (args: Arguments, at: Node) => Value>> = {
    /** The decorator of a class whose instances never change: see `ClassObject.isValue`. */
    value: ({ values: [type] }) => {
      (type as ClassObject).isValue = true;
      return type!;
    },
    /** What the object itself has, without its class. */
    attributes: ({ values: [object] }) => dictOf((object as Instance).cells),
    annotations: ({ values: [type] }) => new ListObject((type as ClassObject).annotated.map(str)),
    defines: ({ values: [type, name] }, at) => bool((type as ClassObject).cells.has(nameIn(name, at))),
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
    /** Whether memory at the one address surely is no part of that at the other: the newer one was just allocated. */
    apart: ({ values }) => {
      const { residual } = run();
      const [left, right] = values as readonly [Dynamic, Dynamic];
      return bool(
        left.name !== right.name && residual.allocated.has((residual.isNewer(left, right) ? left : right).name),
      );
    },
    is_constant: ({ values: [value] }) => bool(isConstant(value!)),
    /** The type of the items of a list whose length is known only at run time; None for other values. */
    element: ({ values: [value] }) =>
      value!.kind === "dynamic" && value!.type.startsWith("list") ? run().builtins.get(elementType(value!))! : NONE,
    /** 0, 1, 2 and so on: a list of the program that is left where the number is known only there. */
    indices: ({ values: [count] }, at) => {
      const { residual } = run();
      const number = count as Scalar;
      if (number.kind !== "dynamic") return { kind: "range", start: int(0), stop: number, step: int(1) };
      return residual.once(`indices ${number.name}`, () =>
        collected(run(), residual.call("range", [residual.of(number)]), residual.fresh("int"), at, (index) => index),
      );
    },
  };
  const cells: Cells = new Cells(Object.entries(calls).map(([name, call]) => [name, { kind: "builtin", name, call }]));
  cells.set("float", { kind: "builtin", name: "float", call: () => NONE });
  return new ModuleObject("_staged", cells, "library");
}
