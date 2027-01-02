// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python suspension points. Yield gives the caller an item, await passes a pending request outwards. */
import { PythonCompileError, refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { deprecate } from "./standard/warnings.js";
import { isInstanceOf } from "./attributes.js";
import { tracebackNew } from "./tracebacks.js";
import { codeOf } from "./closures.js";
import { SuspensionCells } from "./heap.js";
import type { Scope } from "./scope.js";
import { dictOf } from "./dicts.js";
import { Raised, raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { exceptionOf, isException, raiseInstance, linkContext } from "./exceptions.js";

import {
  bool,
  ClassObject,
  type FunctionObject,
  Instance,
  int,
  IteratorObject,
  type ListObject,
  tuple,
  NONE,
  str,
  typeName,
  type Value,
} from "./values.js";

export type Steps<T = Value> = Generator<{ kind: "yield" | "await"; value: Value }, T, Value>;
type Flavor =
  | "generator"
  | "coroutine"
  | "async_generator"
  | "async_generator_asend"
  | "async_generator_athrow"
  | "anext_awaitable";
export type Within = <T>(at: Node, step: () => T) => T;
type Output = IteratorResult<{ kind: "yield" | "await"; value: Value }, Value>;

const types = new WeakMap<Evaluator, Map<string, ClassObject>>();
export function suspensionType(run: Evaluator, name: string): ClassObject {
  let classes = types.get(run);
  if (!classes) types.set(run, (classes = new Map()));
  let cls = classes.get(name);
  if (!cls) {
    cls = new ClassObject(name, []);
    cls.slots = new Set(["__name__", "__qualname__"]);
    cls.cells.set("__module__", str("builtins"));
    classes.set(name, cls);
    if (name === "traceback") cls.cells.set("__new__", tracebackNew(run, cls));
  }
  return cls;
}

const machines = new WeakMap<Value, Machine>();
export const machineOf = (value: Value) => machines.get(value);

export class Machine {
  private readonly progress = new SuspensionCells([["step", int(0)]]);
  private count = 0;
  private refused?: PythonCompileError;
  private handled: Raised[] = [];
  /** Active iterators and bound exit methods on the suspended value stack. */
  readonly retained: Value[] = [];
  standaloneYield?: Node;
  running = false;
  finished = false;
  delegate?: Value;
  active = false;
  get started() {
    return this.count > 0;
  }
  initialThrow?: Raised;
  private snapshot?: Instance;
  frame(): Value {
    if (this.finished || !this.fn || !this.scope) return NONE;
    if (!this.snapshot) {
      this.snapshot = new Instance(suspensionType(this.run, "frame"));
      this.snapshot.cells.set("f_code", codeOf(this.fn));
      this.snapshot.cells.set("f_globals", this.scope.module.namespace);
      this.snapshot.cells.set("f_locals", dictOf(this.scope.cells));
    }
    return this.snapshot;
  }
  constructor(
    readonly run: Evaluator,
    readonly flavor: Flavor,
    private readonly steps: Steps,
    private readonly within: Within,
    readonly fn?: FunctionObject,
    readonly scope?: Scope,
    private readonly parent?: Machine,
  ) {}
  object(): Value {
    if (this.flavor === "coroutine" || this.flavor === "async_generator") {
      const obj = new Instance(suspensionType(this.run, this.flavor));
      machines.set(obj, this);
      return obj;
    }
    return this.iterator(this.flavor);
  }
  iterator(name: string, all?: (at: Node) => ListObject, freshTuple = false): IteratorObject {
    let scratch: Value[] | undefined;
    let borrowedTuple: Value | undefined;
    const obj = new IteratorObject(
      name,
      (at, borrowed) => {
        const result = this.advance(at, NONE);
        if (result.done) return;
        const item = result.value.value;
        if (!borrowed || !freshTuple || item.kind !== "tuple") return item;
        if (!scratch || scratch.length !== item.items.length) {
          scratch = [...item.items];
          borrowedTuple = tuple(scratch);
        } else for (let i = 0; i < scratch.length; i++) scratch[i] = item.items[i]!;
        return borrowedTuple;
      },
      undefined,
      all,
    );
    machines.set(obj, this);
    return obj;
  }
  advance(at: Node, send: Value, error?: Raised, collect?: () => ListObject): Output {
    const { run, flavor } = this;
    const pos = this.progress.get("step");
    if (pos?.kind !== "int" || pos.value !== this.count)
      refuse("resuming a suspended function across a runtime branch is not supported", at);
    if (this.refused) throw this.refused;
    if (this.running) raise("ValueError", flavor + " already executing", at);
    if (this.finished) {
      if (flavor === "coroutine") raise("RuntimeError", "cannot reuse already awaited coroutine", at);
      if (flavor === "async_generator_asend" || flavor === "async_generator_athrow")
        raise(
          "RuntimeError",
          flavor === "async_generator_asend"
            ? "cannot reuse already awaited __anext__()/asend()"
            : "cannot reuse already awaited aclose()/athrow()",
          at,
        );
      if (error) throw error;
      return { done: true, value: NONE };
    }
    if (!this.started && send.kind !== "none" && !error)
      raise("TypeError", "can't send non-None value to a just-started " + flavor.replace("_", " "), at);
    this.standaloneYield = undefined;
    this.running = true;
    const base = run.handled.length;
    run.handled.push(...this.handled);
    try {
      if (this.parent?.active && !this.started)
        return raise(
          "RuntimeError",
          (flavor === "async_generator_asend" ? "anext" : "athrow") + "(): asynchronous generator is already running",
          at,
        );
      if (!this.started && this.parent && error && error.exception !== "GeneratorExit") {
        this.initialThrow = error;
        error = undefined;
      }
      const result = this.within<Output>(at, () =>
        collect ? { done: true, value: collect() } : error ? this.steps.throw(error) : this.steps.next(send),
      );
      this.finished = !!result.done;
      return result;
    } catch (e) {
      this.finished = true;
      if (e instanceof PythonCompileError) this.refused = e;
      if (
        e instanceof Raised &&
        (e.exception === "StopIteration" || (e.exception === "StopAsyncIteration" && flavor === "async_generator"))
      )
        throw chained(run, new Raised("RuntimeError", flavor.replace("_", " ") + " raised " + e.exception, at), e);
      throw e;
    } finally {
      this.handled = run.handled.splice(base);
      this.running = false;
      run.heap.set(this.progress, "step", int(++this.count));
    }
  }
  send(at: Node, value: Value, error?: Raised, otherwise?: Value): Value {
    const result = this.advance(at, value, error);
    if (!result.done) return result.value.value;
    if (otherwise) return otherwise;
    throw new Raised(
      "StopIteration",
      "",
      at,
      undefined,
      result.value.kind === "none" && !this.parent ? [] : [result.value],
    );
  }
  close(at: Node): Value {
    if (this.finished) return NONE;
    try {
      const result = this.advance(at, NONE, new Raised("GeneratorExit", "", at, undefined, []));
      if (!result.done)
        return raise("RuntimeError", (this.parent ? "coroutine" : this.flavor) + " ignored GeneratorExit", at);
      return this.flavor === "generator" ? result.value : NONE;
    } catch (e) {
      if (e instanceof Raised && e.exception === "GeneratorExit") return NONE;
      throw e;
    }
  }
}

function thrown(run: Evaluator, value: Value, at: Node, extra: readonly Value[] = []): Raised {
  if (value.kind === "class" && !isException(run, value))
    return raise("TypeError", "exceptions must be classes or instances deriving from BaseException", at);
  const [detail = NONE, trace = NONE] = extra;
  if (trace !== NONE) return raise("TypeError", "throw() third argument must be a traceback object", at);
  if (value.kind === "instance" && detail !== NONE)
    return raise("TypeError", "instance exception may not have a separate value", at);
  const values = detail === NONE ? [] : detail.kind === "tuple" ? [...detail.items] : [detail];
  const instance =
    value.kind !== "class"
      ? value
      : detail.kind === "instance" && isInstanceOf(run, detail, value, at)
        ? detail
        : run.call(value, { values, keywords: new Map() }, at);
  if (instance.kind !== "instance" || !isException(run, instance.type))
    return raise("TypeError", "exceptions must be classes or instances deriving from BaseException", at);
  return new Raised(instance.type.name, "", at, instance);
}

function asyncRequest(machine: Machine, at: Node, name: string, arg: Value): Value {
  const closing = name === "aclose";
  const operation = name === "asend" || name === "__anext__" ? "async_generator_asend" : "async_generator_athrow";
  function* drive(): Steps {
    if (machine.active)
      return raise(
        "RuntimeError",
        (name === "asend" ? "anext" : name.replaceAll("_", "")) + "(): asynchronous generator is already running",
        at,
      );
    if (machine.finished && operation === "async_generator_athrow") return NONE;
    machine.active = true;
    try {
      let pending: Raised | undefined =
        operationState.initialThrow ??
        (closing
          ? new Raised("GeneratorExit", "", at, undefined, [])
          : name === "athrow"
            ? thrown(machine.run, arg, at)
            : undefined);
      let sent = name === "asend" ? arg : NONE;
      for (;;) {
        const result = machine.advance(at, sent, pending);
        if (result.done) {
          if (closing) return NONE;
          throw new Raised("StopAsyncIteration", "", at, undefined, []);
        }
        if (result.value.kind === "yield") {
          if (closing) return raise("RuntimeError", "async generator ignored GeneratorExit", at);
          return result.value.value;
        }
        pending = undefined;
        try {
          sent = yield result.value;
        } catch (e) {
          if (!(e instanceof Raised)) throw e;
          pending = e;
          sent = NONE;
        }
      }
    } catch (e) {
      if (closing && e instanceof Raised && e.exception === "GeneratorExit") return NONE;
      throw e;
    } finally {
      machine.active = false;
    }
  }
  const operationState = new Machine(machine.run, operation, drive(), (_, f) => f(), undefined, undefined, machine);
  return operationState.object();
}

export function suspensionAttribute(machine: Machine, self: Value, name: string): Value | undefined {
  const { flavor, fn, run } = machine;
  if (name === "__reduce__" || name === "__reduce_ex__")
    return {
      kind: "builtin",
      name,
      self,
      call: (_, at) => raiseInstance(run, "TypeError", "cannot pickle '" + typeName(self) + "' object", at),
    };
  const wrapper = self.kind === "iterator" && self.name === "coroutine_wrapper";
  if (!wrapper && name === "cr_origin" && flavor === "coroutine") return NONE;
  const prefix = flavor === "coroutine" ? "cr_" : flavor === "async_generator" ? "ag_" : "gi_";
  if (fn && !wrapper) {
    if (name === "__name__") return (self.kind === "instance" && self.slotValues?.get(name)) || str(fn.name);
    if (name === "__qualname__")
      return (self.kind === "instance" && self.slotValues?.get(name)) || str(fn.qualifiedName);
    if (name === prefix + "code") return codeOf(fn);
    if (name === prefix + "running") return bool(machine.running || machine.active);
    if (name === prefix + "suspended") return bool(machine.started && !machine.running && !machine.finished);
    if (name === prefix + (flavor === "generator" ? "yieldfrom" : "await")) return machine.delegate ?? NONE;
    if (name === prefix + "frame") return machine.frame();
  }
  const asynchronous = flavor === "async_generator";
  const awaiting =
    flavor === "anext_awaitable" ||
    flavor === "coroutine" ||
    flavor === "async_generator_asend" ||
    flavor === "async_generator_athrow";
  if (name === "__iter__" && self.kind === "iterator") return { kind: "builtin", name, self, call: () => self };
  if (name === "__await__" && (!awaiting || wrapper)) return;
  if (
    !(
      asynchronous ? ["__anext__", "__aiter__", "asend", "aclose", "athrow"] : ["send", "close", "throw", "__await__"]
    ).includes(name)
  )
    return;
  return {
    kind: "builtin",
    name,
    self,
    call: ({ values, keywords }, at) => {
      const count = ["send", "throw", "asend", "athrow"].includes(name) ? 1 : 0;
      const legacy = name === "throw" && values.length > 1 && values.length <= 3;
      if (legacy && !keywords.size)
        deprecate(
          run,
          "the (type, exc, tb) signature of throw() is deprecated, use the single-arg signature instead.",
          at,
        );
      if (keywords.size || (!legacy && values.length !== count))
        return raise("TypeError", name + "() takes exactly " + count + " arguments", at);
      const arg = values[0] ?? NONE;
      if (asynchronous) return name === "__aiter__" ? self : asyncRequest(machine, at, name, arg);
      if (name === "__await__") return flavor === "coroutine" ? machine.iterator("coroutine_wrapper") : self;
      if (name === "close") return machine.close(at);
      return name === "send" ? machine.send(at, arg) : machine.send(at, NONE, thrown(run, arg, at, values.slice(1)));
    },
  };
}

export function chained(run: Evaluator, error: Raised, cause: Raised): Raised {
  const current = exceptionOf(run, error);
  const prior = exceptionOf(run, cause);
  if (current !== prior) {
    linkContext(run, current, prior);
    run.heap.set(current.cells, "__cause__", prior);
    run.heap.set(current.cells, "__suppress_context__", bool(true));
  }
  return error;
}
