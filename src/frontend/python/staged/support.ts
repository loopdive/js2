// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules that only the library in Python can import: the kernels in C, and questions to the evaluation. */
import { dictOf } from "./dicts.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { libraryCode } from "../library.js";
import { readExpression } from "./lists.js";
import { calculated } from "./scalars.js";
import {
  type Arguments,
  Cells,
  bool,
  type ClassObject,
  type Instance,
  int,
  isNumber,
  isScalar,
  ListObject,
  ModuleObject,
  NONE,
  type Scalar,
  type ScalarType,
  str,
  type Tuple,
  typeName,
  type Value,
} from "./values.js";

/** The module that the kernels are in for the residual program. */
export const KERNELS = "_kernels";
const KERNEL = /^(int |float |double |void \*)(\w+)\(/gm;

/**
 * The kernels whose names in C begin with `prefix`. Any name is one: the translation of the program that is left finds
 * out whether it exists.
 */
export function kernelModule(
  prefix: "kernel_" | "webgpu_",
  run: () => Evaluator,
  texts: ReadonlySet<string>,
): ModuleObject {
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
      const kernel = prefix + name;
      return { kind: "builtin", name, call: ({ values }, at) => called(run(), kernel, resultOf(kernel), values, at) };
    }
  })();
  return new ModuleObject(prefix, cells, "library");
}

const called = (
  run: Evaluator,
  name: string,
  type: "int" | "float" | undefined,
  values: readonly Value[],
  at: Node,
): Value => {
  const { residual } = run;
  const args = values.map((value) =>
    residual.of(
      isScalar(value) && isNumber(value) ? value : refuse(`a kernel takes numbers, not ${typeName(value)}`, at),
    ),
  );
  const call = residual.callIn(KERNELS, name, args);
  if (type) return residual.hold(type, call);
  residual.emit({ kind: "expression", value: call });
  return NONE;
};

/** The functions of a module that the typed frontend translates (`library.ts`), which the residual program calls. */
export function typedModule(name: string, run: () => Evaluator): ModuleObject {
  const functions = libraryCode(name)!.filter((statement) => statement.kind === "function");
  const cells = functions.map(({ name: own, returns }): [string, Value] => {
    const call = ({ values }: Arguments, at: Node): Value => {
      const { residual } = run();
      const args = values.map((value) => {
        if (value.kind === "list") return readExpression(run(), value, at);
        return isScalar(value) ? residual.of(value) : refuse(`this takes no ${typeName(value)}`, at);
      });
      const result = residual.callIn(name, own, args);
      if (returns?.kind === "list" && returns.element.kind === "name")
        return new ListObject(residual.holdList(returns.element.name as ScalarType, result));
      if (returns?.kind === "name") return residual.hold(returns.name as ScalarType, result);
      residual.emit({ kind: "expression", value: result });
      return NONE;
    };
    return [own, { kind: "builtin", name: own, call }];
  });
  return new ModuleObject(name, new Cells(cells), "library");
}

/** What `torch.accelerator` can stand for. */
export type Accelerator = "webgpu";

const nameIn = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("this takes a name", at);

export function stagedModule(run: () => Evaluator, accelerator: Accelerator | undefined): ModuleObject {
  const calls: Readonly<Record<string, (args: Arguments, at: Node) => Value>> = {
    /** The decorator of a class whose instances never change: see `ClassObject.isValue`. */
    value: ({ values: [type] }) => {
      (type as ClassObject).isValue = true;
      return type!;
    },
    /** What the object itself has, without its class. */
    attributes: ({ values: [object] }) => dictOf((object as Instance).cells),
    /** What the program can calculate on besides the processor; None if there is nothing. */
    accelerator: () => (accelerator === undefined ? NONE : str(accelerator)),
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
    /** 0, 1, 2 and so on: a list of the program that is left where the number is known only there. */
    indices: ({ values: [count] }, at) => {
      const { residual } = run();
      const number = count as Scalar;
      if (number.kind !== "dynamic") return { kind: "range", start: int(0), stop: number, step: int(1) };
      const values = residual.call("range", [residual.of(number)]);
      return new ListObject(
        residual.once(`indices ${number.name}`, () => residual.holdList("int", residual.call("list", [values]))),
      );
    },
  };
  const cells: Cells = new Cells(Object.entries(calls).map(([name, call]) => [name, { kind: "builtin", name, call }]));
  cells.set("float", { kind: "builtin", name: "float", call: () => NONE });
  return new ModuleObject("_staged", cells, "library");
}
