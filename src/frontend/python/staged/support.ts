// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules that only the library in Python can import: the kernels in C, and questions to the evaluation. */
import { dictOf, enter, enterAll } from "./dicts.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { libraryCode } from "../library.js";
import { elementOf, readExpression } from "./lists.js";
import { calculated } from "./scalars.js";
import {
  type Arguments,
  Cells,
  bool,
  ClassObject,
  DictObject,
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
  const { residual, live } = run;
  if (live) return live.kernel(name, at);
  const args = values.map((value) => {
    if (!isScalar(value) || !isNumber(value)) return refuse(`a kernel takes numbers, not ${typeName(value)}`, at);
    if (isConstant(value)) return residual.of(value.kind === "bool" ? int(Number(value.value)) : value);
    const given = residual.of(value);
    return typeName(value) === "bool"
      ? residual.make({ kind: "arithmetic", operator: "+", left: residual.of(int(0)), right: given })
      : given;
  });
  const call = residual.callIn(KERNELS, name, args);
  if (type) {
    const held = residual.hold(type, call);
    if (name === "kernel_allocate") residual.allocated.add(held.name);
    return held;
  }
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

/** How many elements of a tensor get code of their own; more become a loop. */
const MAX_COPIES = 256;

const isIterable = ({ kind }: Value): boolean =>
  ["dict", "frozenset", "iterator", "list", "range", "set", "str", "tuple", "view"].includes(kind);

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
    OrderedDict: ({ values, keywords }, at) => {
      const dict = new DictObject("dict", undefined, new Cells());
      if (values[0]) enterAll(run(), dict, values[0], at);
      for (const [name, value] of keywords) enter(dict, str(name), value, at);
      return dict;
    },
    annotation: ({ values: [name] }, at) => ({ kind: "annotation", name: nameIn(name, at) }),
    /** What the original has under this name, for code that only mentions it. */
    absent: ({ values: [name] }, at) => {
      const known = nameIn(name, at);
      return {
        kind: "builtin",
        name: known,
        isAbsent: true,
        call: (_, node) => refuse(`'${known}' is not supported`, node),
      };
    },
    type_name: ({ values: [value] }, at) =>
      value!.kind === "instance" ? refuse("the full name of this class is not supported", at) : str(typeName(value!)),
    /** The class under another name. */
    renamed: ({ values: [type, name] }, at) =>
      new ClassObject(nameIn(name, at), [type as ClassObject], undefined, true),
    iterates: ({ values: [value] }) => bool(value!.kind === "iterator"),
    iterable: ({ values: [value] }) =>
      bool(value!.kind === "instance" ? value!.type.find("__iter__") !== undefined : isIterable(value!)),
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
      value!.kind === "list" && !value!.known ? run().builtins.get(elementOf(value!)!)! : NONE,
    /** Of two whole numbers where the first is a multiple of the second. */
    quotient: ({ values: [all, part] }, at) => calculated(run().residual, "//", all as Scalar, part as Scalar, at)!,
    /** 0, 1, 2 and so on: a list of the program that is left where the number is known only there, or is great. */
    indices: ({ values: [count] }, at) => {
      const { residual } = run();
      const number = count as Scalar;
      if (number.kind === "int" && number.value <= MAX_COPIES)
        return { kind: "range", start: int(0), stop: number, step: int(1) };
      const key = number.kind === "dynamic" ? number.name : number.value;
      const values = residual.call("range", [residual.of(number)]);
      return new ListObject(
        residual.once(`indices ${key}`, () => residual.holdList("int", residual.call("list", [values]))),
      );
    },
  };
  const cells: Cells = new Cells(Object.entries(calls).map(([name, call]) => [name, { kind: "builtin", name, call }]));
  cells.set("float", { kind: "builtin", name: "float", call: () => NONE });
  return new ModuleObject("_staged", cells, "library");
}
