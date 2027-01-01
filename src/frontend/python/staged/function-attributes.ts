// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Function metadata is separate from the attributes delegated by a bound method. */
import { annotationProvider, annotationsOf } from "./deferred.js";
import { createModule } from "./module-attributes.js";
import { typingConstructor } from "./type-parameters.js";
import { expressionsIn } from "../names.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { closureTuple, codeOf } from "./closures.js";
import { suspensionType } from "./suspension.js";
import { setNext } from "./tracebacks.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import {
  type Builtin,
  Cells,
  type FunctionObject,
  ListObject,
  type Method,
  NONE,
  tuple,
  docstring,
  str,
  type Value,
} from "./values.js";

export function intrinsicType(run: Evaluator, name: string): Builtin {
  return {
    intrinsicType: true,
    kind: "builtin",
    name,
    call: ({ values, keywords }, at) => {
      if (["TypeVar", "TypeVarTuple", "ParamSpec", "TypeAliasType"].includes(name))
        return typingConstructor(run, name, { values, keywords }, at);
      if (name === "range_iterator" || name === "longrange_iterator")
        return raise("TypeError", `cannot create '${name}' instances`, at);
      if (name === "function" && !values.length && !keywords.has("code"))
        return raise("TypeError", "function() missing required argument 'code' (pos 1)", at);
      if (name === "cell") {
        if (keywords.size || values.length > 1) return raise("TypeError", "cell expected at most 1 argument", at);
        const bindings = new Cells();
        const key = "cell_contents";
        if (values[0]) bindings.set(key, values[0]);
        return { kind: "cell", bindings, key };
      }
      if (name === "method") {
        if (keywords.size || values.length !== 2) return raise("TypeError", "method expected 2 arguments", at);
        const callee = values[0]!,
          self = values[1]!;
        const callable = run.call(run.builtins.get("callable")!, { values: [callee], keywords }, at);
        if (callable.kind === "bool" && !callable.value)
          return raise("TypeError", "first argument must be callable", at);
        if (self.kind === "none") return raise("TypeError", "instance must not be None", at);
        return { kind: "method", callee, self };
      }
      if (name === "module") return createModule(run, { values, keywords }, at);
      return refuse(`${name} construction is not supported`, at);
    },
  };
}

export function ofFunction(run: Evaluator, fn: FunctionObject, name: string, at: Node): Value | undefined {
  const { scope } = fn;
  switch (name) {
    case "__annotations__":
      return annotationsOf(run, fn, at);
    case "__annotate__":
      return annotationProvider(run, fn);
    case "__type_params__":
      return fn.properties.get(name) ?? tuple([]);
    case "__code__":
      return codeOf(fn);
    case "__kwdefaults__":
      return fn.keywordDefaults;
    case "__closure__":
      return closureTuple(fn);
    case "__globals__":
      return scope.module.namespace;
    case "__dict__":
      return fn.dict;
    case "__defaults__":
      return fn.positionalDefaults;
    case "__module__":
      return fn.properties.get(name);
    case "__name__":
      return fn.properties.get(name) ?? str(fn.name);
    case "__qualname__":
      return fn.properties.get(name) ?? str(fn.qualifiedName);
    case "__doc__":
      return fn.properties.get(name) ?? docstring(fn.body[0]) ?? NONE;
    default:
      return undefined;
  }
}

export function changeSpecial(
  run: Evaluator,
  object: Value,
  name: string,
  value: Value | undefined,
  at: Node,
): boolean {
  if (name === "__annotate__" && (object.kind === "module" || object.kind === "function")) {
    const cells = object.kind === "module" ? object.cells : object.properties;
    if (!value)
      return raise(
        "TypeError",
        object.kind === "module" ? "cannot delete __annotate__ attribute" : "__annotate__ cannot be deleted",
        at,
      );
    if (value.kind !== "none") {
      const callable = run.call(run.builtins.get("callable")!, { values: [value], keywords: new Map() }, at);
      if (callable.kind !== "bool" || !callable.value)
        return raise("TypeError", "__annotate__ must be callable or None", at);
      if (cells.has("__annotations__")) run.heap.delete(cells, "__annotations__");
    }
    run.heap.set(cells, name, value);
    return true;
  }
  if (object.kind === "module" && name === "__annotations__") {
    if (!value && !object.cells.has(name)) return raise("AttributeError", name, at);
    run.heap.delete(object.cells, "__annotate__");
    if (value) run.heap.set(object.cells, name, value);
    else run.heap.delete(object.cells, name);
    return true;
  }
  if (name.startsWith("f_") && object.kind === "instance" && object.type === suspensionType(run, "frame")) {
    if (name === "f_lineno") return refuse("jumping to another line in a trace callback is not supported", at);
    if (name === "f_trace_lines" || name === "f_trace_opcodes") {
      if (!value) return raise("TypeError", "can't delete numeric/char attribute", at);
      if (value.kind !== "bool") return raise("TypeError", "attribute value type must be bool", at);
      if (name === "f_trace_opcodes" && value.value) return refuse("opcode tracing is not supported", at);
    } else if (name !== "f_trace") return raise("AttributeError", "readonly attribute", at);
    run.heap.set(object.cells, name, value ?? NONE);
    return true;
  }
  if (name.startsWith("tb_") && object.kind === "instance" && object.type === suspensionType(run, "traceback")) {
    if (name !== "tb_next") return raise("AttributeError", "readonly attribute", at);
    setNext(run, object, value, at);
    return true;
  }
  if (object.kind === "dict" && object.factory && name === "default_factory") {
    run.heap.set(object.factory, name, value ?? NONE);
    return true;
  }
  if (object.kind === "cell" && name === "cell_contents") {
    if (value) run.heap.set(object.bindings, object.key, value);
    else run.heap.delete(object.bindings, object.key);
    return true;
  }
  if (object.kind === "method" || object.kind === "cell") {
    if (name === "__class__") return raise("TypeError", "__class__ assignment only supported for mutable types", at);
    return raise("AttributeError", `'${object.kind}' object has no writable attribute '${name}'`, at);
  }
  if (object.kind !== "function") return false;
  switch (name) {
    case "__type_params__":
      if (value?.kind !== "tuple") return raise("TypeError", "__type_params__ must be set to a tuple", at);
      break;
    case "__code__": {
      if (value?.kind !== "code") return raise("TypeError", "__code__ must be set to a code object", at);
      const old = codeOf(object);
      if (old.free.length !== value.free.length)
        return raise(
          "ValueError",
          `${object.name}() requires a code object with ${old.free.length} free vars, not ${value.free.length}`,
          at,
        );
      if (!!expressionsIn(old.body, "yield").length !== !!expressionsIn(value.body, "yield").length)
        return refuse("changing a function between generator and regular code is not supported", at);
      break;
    }
    case "__kwdefaults__":
      if (value && value.kind !== "none" && value.kind !== "dict")
        return raise("TypeError", "__kwdefaults__ must be set to a dict object", at);
      break;
    case "__closure__":
    case "__globals__":
    case "__builtins__":
      return raise("AttributeError", "readonly attribute", at);
    case "__name__":
    case "__qualname__":
      if (value?.kind !== "str") return raise("TypeError", `${name} must be set to a string object`, at);
      break;
    case "__dict__":
      if (value?.kind !== "dict") return raise("TypeError", "__dict__ must be set to a dictionary", at);
      break;
    case "__defaults__":
      if (value && value.kind !== "none" && value.kind !== "tuple")
        return raise("TypeError", "__defaults__ must be set to a tuple object", at);
      break;
    case "__doc__":
    case "__module__":
      break;
    default:
      return false;
  }
  run.heap.set(object.properties, name, value ?? NONE);
  return true;
}

const common =
  "call class delattr dir doc eq format ge get getattribute getstate gt hash init init_subclass le lt ne new reduce reduce_ex repr setattr sizeof str subclasshook";
const specific =
  "annotate annotations builtins closure code defaults dict globals kwdefaults module name qualname type_params";

export const objectNames = common
  .split(" ")
  .filter((n) => n !== "get" && n !== "call")
  .map((n) => "__" + n + "__");
const codeFields =
  "__replace__ _co_code_adaptive _varname_from_oparg co_argcount co_branches co_cellvars co_code co_consts co_exceptiontable co_filename co_firstlineno co_flags co_freevars co_kwonlyargcount co_lines co_linetable co_lnotab co_name co_names co_nlocals co_positions co_posonlyargcount co_qualname co_stacksize co_varnames replace";
export function codeDirectory(): ListObject {
  return new ListObject([...objectNames, ...codeFields.split(" ")].sort().map(str));
}

export function suspensionNames(name: string): string[] {
  const metadata = "__class_getitem__ __del__ __name__ __qualname__ ";
  const sync = "__iter__ __next__ close send throw";
  const fields =
    name === "coroutine"
      ? metadata + "__await__ close send throw cr_await cr_code cr_frame cr_origin cr_running cr_suspended"
      : name === "async_generator"
        ? metadata + "__aiter__ __anext__ aclose ag_await ag_code ag_frame ag_running ag_suspended asend athrow"
        : name === "generator"
          ? metadata + sync + " gi_code gi_frame gi_running gi_suspended gi_yieldfrom"
          : name === "coroutine_wrapper"
            ? sync
            : sync + " __await__";
  return [...objectNames, ...fields.split(" ")];
}
export function suspensionDirectory(name: string): ListObject {
  return new ListObject(suspensionNames(name).sort().map(str));
}

export function functionDirectory(value: FunctionObject | Method, at: Node): ListObject {
  const fn = value.kind === "function" ? value : value.callee;
  if (fn.kind !== "function") return refuse("dir requires a Python function or method", at);
  const fields = value.kind === "method" ? "func self" : specific;
  const names = new Set((common + " " + fields).split(" ").map((name) => "__" + name + "__"));
  for (const key of fn.dict.inOrder()) {
    if (key.kind !== "str") return raise("TypeError", "attribute names must be strings", at);
    names.add(key.value);
  }
  return new ListObject([...names].sort().map(str));
}
