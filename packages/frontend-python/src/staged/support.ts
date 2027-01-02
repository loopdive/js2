// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules that only the library in Python can import: the kernels in C, and questions to the evaluation. */
import { groupby } from "./standard/groupby.js";
import { islice, zipLongest } from "./standard/iterator-adapters.js";
import { pathOperation } from "./standard/fileutils.js";
import { monitoringModule } from "./standard/monitoring.js";
import { binascii } from "./standard/binascii.js";
import { normalQuantile } from "./math.js";
import { resolveAddress } from "./standard/resolver.js";
import { SRE_CALLS } from "./standard/sre.js";
import { sreMatch, sreParts } from "./standard/sre-parts.js";
import { opcodeTest, opcodeEffect, opcodeExecutor } from "./standard/opcode.js";
import { suspensionType, machineOf } from "./suspension.js";
import { dereference, refsTo, weakReference } from "./weak-references.js";
import { statFields, statTuple } from "./standard/stat-result.js";
import { requireIndex } from "./indices.js";
import { instanceCall } from "./attributes.js";
import { KERNELS } from "./residual.js";
import { dictOf, enter, enterAll } from "./dicts.js";
import { raise } from "./errors.js";
import { restoreException } from "./exceptions.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { checkTwisterCall } from "./standard/random.js";
import { libraryCode, RANDOM_MODULE } from "../library.js";
import { elementOf, readExpression } from "./lists.js";
import { supportsMethod } from "./standard/typing.js";
import { calculated } from "./scalars.js";
import {
  type Arguments,
  Cells,
  bool,
  ClassObject,
  DictObject,
  Instance,
  type Dynamic,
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
      if (name === RANDOM_MODULE) checkTwisterCall(residual, own, args, result);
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
    statistics_normal: () => normalQuantile(run()),
    resolve_address: resolveAddress,
    ...SRE_CALLS,
    sre_match: sreMatch,
    sre_parts: (args, at) => sreParts(run(), args, at),
    opcode_test: (args, at) => opcodeTest(run(), args, at),
    opcode_effect: (args, at) => opcodeEffect(run(), args, at),
    opcode_executor: (args, at) => opcodeExecutor(run(), args, at),
    stat_fields: statFields,
    stat_tuple: statTuple,
    binascii: (args, at) => binascii(run(), args, at),
    monitoring: (_, at) => monitoringModule(run(), at),
    index: ({ values: [value] }, at) => requireIndex(run(), value!, at),
    weak_reference: ({ values: [cls, target, callback] }, at) => weakReference(run(), cls!, target!, callback!, at),
    weak_target: ({ values: [ref] }, at) => dereference(run(), ref!, at),
    weak_refs: ({ values: [target] }, at) => new ListObject(refsTo(run(), target!, at)),
    awaitable: ({ values: [value] }) => {
      const machine = machineOf(value!);
      return bool(
        !!machine &&
          (machine.flavor === "async_generator_asend" ||
            machine.flavor === "async_generator_athrow" ||
            !!machine.fn?.properties.has("iterable_coroutine")),
      );
    },
    _path_normpath: (args, at) => pathOperation(run(), args, at, false),
    _path_splitroot_ex: (args, at) => pathOperation(run(), args, at, true),
    islice: (args, at) => islice(run(), args, at),
    zip_longest: (args, at) => zipLongest(run(), args, at),
    groupby: (args, at) => groupby(run(), args, at),
    suspension_type: ({ values: [name] }, at) => suspensionType(run(), nameIn(name, at)),
    instance_call: ({ values: [obj] }, at) => instanceCall(run(), obj!, at) ?? NONE,
    is_async: ({ values: [fn] }) => bool(fn?.kind === "function" && fn.isAsync && !fn.facts.isGenerator),
    is_async_gen: ({ values: [fn] }) => bool(fn?.kind === "function" && fn.isAsync && fn.facts.isGenerator),
    iterable_coroutine: ({ values: [fn] }, at) => {
      if (fn?.kind !== "function") return refuse("types.coroutine requires a function", at);
      if (!fn.isAsync && fn.facts.isGenerator) run().heap.set(fn.properties, "iterable_coroutine", bool(true));
      return fn;
    },
    /** The decorator of a class whose instances never change: see `ClassObject.isValue`. */
    value: ({ values: [type] }) => {
      (type as ClassObject).isValue = true;
      return type!;
    },
    /** What the object itself has, without its class. */
    attributes: ({ values: [object] }) => dictOf((object as Instance).cells),
    restore_exception: ({ values: [self, state] }, at) => restoreException(run(), self!, state!, at),
    defaultdict: ({ values, keywords }, at) => {
      const [factory = NONE, items] = values;
      if (values.length > 2)
        return raise("TypeError", `dict expected at most 1 argument, got ${values.length - 1}`, at);
      if (factory !== NONE) {
        const callable = run().call(run().builtins.get("callable")!, { values: [factory], keywords: new Map() }, at);
        if (callable.kind === "bool" && !callable.value)
          return raise("TypeError", "first argument must be callable or None", at);
      }
      const result = new DictObject("dict", undefined, undefined, new Cells([["default_factory", factory]]));
      if (items) enterAll(run(), result, items, at);
      for (const [name, value] of keywords) enter(result, str(name), value, at);
      return result;
    },
    OrderedDict: ({ values, keywords }, at) => {
      const dict = new DictObject("dict", undefined, new Cells());
      if (values[0]) enterAll(run(), dict, values[0], at);
      for (const [name, value] of keywords) enter(dict, str(name), value, at);
      return dict;
    },
    // Publishing sys.modules here would make internal imports observable writes
    // in every loop that uses a library with a global enum, including warnings.
    defining_module: ({ values: [name] }, at) => {
      const module = run().modules.get(nameIn(name, at));
      return module?.kind === "module" ? module : refuse("missing defining module", at);
    },
    enum_member: ({ values: [type, value] }, at) => {
      if (type?.kind !== "class") return refuse("enum member needs an enum type", at);
      if (!type.order.some((base) => base.builtin === run().builtins.get("int"))) return new Instance(type);
      if (value?.kind !== "int") return refuse("integer enum requires an integer value", at);
      return new Instance(type, undefined, undefined, value);
    },
    supports_method: ({ values: [type, name, obj] }, at) => bool(supportsMethod(type!, nameIn(name, at), obj)),
    typing_type: ({ values: [name] }, at) => run().intrinsicType(nameIn(name, at)),
    type_origin: ({ values: [tp] }, at) =>
      tp?.kind === "generic"
        ? tp.origin
        : tp?.kind === "annotation" && tp.union
          ? run().importModule("types", at).cells.get("UnionType")!
          : NONE,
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
    /** Each staged evaluation runs on a single thread. */
    _find_and_load: ({ values: [name] }, at) => run().importModule(nameIn(name, at), at),
    split_integer: ({ values: [hi, lo] }, at) => {
      if (!hi || !lo || !isScalar(hi) || !isScalar(lo) || typeName(hi) !== "int" || typeName(lo) !== "int")
        return refuse("expected two integer limbs", at);
      return { kind: "split integer", hi, lo };
    },
    _wait_for_lock: (_, at) => refuse("waiting for a held lock is not supported during staging", at),
    get_ident: ({ values, keywords }, at) => {
      if (values.length || keywords.size) return raise("TypeError", "get_ident() takes no arguments", at);
      return run().identities.id(run().object, at);
    },
    iterates: ({ values: [value] }) =>
      bool(
        value!.kind === "iterator" ||
          (value?.kind === "instance" && !!value.type.find("__next__") && !!value.type.find("__iter__")),
      ),
    iterable: ({ values: [value] }) =>
      bool(value!.kind === "instance" ? value!.type.find("__iter__") !== undefined : isIterable(value!)),
    /** What the program can calculate on besides the processor; None if there is nothing. */
    accelerator: () => (accelerator === undefined ? NONE : str(accelerator)),
    annotations: ({ values: [type] }) => new ListObject((type as ClassObject).annotated.map(str)),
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
  cells.set("exit_callbacks", new ListObject([]));
  return new ModuleObject("_staged", cells, "library");
}
