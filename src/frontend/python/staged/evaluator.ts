// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The state of an evaluation, and the calls of what the program defines. */
import { PythonCompileError, type PythonPosition, refuse } from "../diagnostics.js";
import { EXCEPTIONS } from "../exceptions.js";
import type { Node } from "../syntax.js";
import { attributeOf } from "./attributes.js";
import { branched } from "./branches.js";
import { Ended, raise, type Raised } from "./errors.js";
import { bindArguments } from "./functions.js";
import { Heap } from "./heap.js";
import { Residual } from "./residual.js";
import type { FileScope } from "./scope.js";
import { Scope } from "./scope.js";
import { runStatements } from "./statements.js";
import {
  type Arguments,
  type ClassObject,
  type FunctionObject,
  Instance,
  int,
  type ModuleObject,
  NONE,
  type Scalar,
  str,
  typeName,
  type Value,
} from "./values.js";

const MAX_DEPTH = 200;

/** What the library does around a loop, so that its body can use the same memory again. */
export interface LoopMemory {
  begin(at: Node): Value;
  /** Move `kept` to the start of the loop's memory and give the rest back. */
  settle(start: Value, kept: readonly Instance[], at: Node): readonly Instance[];
}

export class Evaluator {
  readonly heap = new Heap();
  readonly residual = new Residual();
  /** The library's, once the program has loaded it. */
  memory: LoopMemory | undefined;
  private depth = 0;

  constructor(
    readonly builtins: ReadonlyMap<string, Value>,
    /** The module `name`, which runs when it is first asked for. */
    readonly importModule: (name: string, at: Node) => ModuleObject,
  ) {}

  call(callee: Value, args: Arguments, at: Node): Value {
    switch (callee.kind) {
      case "function":
        return this.callFunction(callee, args, at);
      case "method":
        return this.call(callee.callee, { ...args, values: [callee.self, ...args.values] }, at);
      case "builtin":
        return callee.call(args, at);
      case "class":
        return this.construct(callee, args, at);
      case "instance":
        return this.callMethod(callee, "__call__", args.values, at, args.keywords);
      default:
        return refuse(`'${typeName(callee)}' object is not callable`, at);
    }
  }

  callMethod(
    self: Value,
    name: string,
    values: readonly Value[],
    at: Node,
    keywords: Arguments["keywords"] = NO_KEYWORDS,
  ): Value {
    return this.call(attributeOf(this, self, name, at), { values, keywords }, at);
  }

  /** The result of the special method `name`, if the class of `self` has it. */
  special(self: Value, name: string, values: readonly Value[], at: Node): Value | undefined {
    const method = self.kind === "instance" ? self.type.find(name) : undefined;
    return method && this.call(method, { values: [self, ...values], keywords: NO_KEYWORDS }, at);
  }

  construct(type: ClassObject, args: Arguments, at: Node): Value {
    const made = new Instance(type);
    const initializer = type.find("__init__");
    if (initializer) this.call(initializer, { ...args, values: [made, ...args.values] }, at);
    else if (args.values.length || args.keywords.size) refuse(`${type.name}() takes no arguments`, at);
    return made;
  }

  private callFunction(callee: FunctionObject, args: Arguments, at: Node): Value {
    if (this.depth === MAX_DEPTH) refuse(`${callee.name}() calls itself too often at compile time`, at);
    const { module } = callee.scope;
    const scope = new Scope(bindArguments(callee, args, at), callee.scope, module, { callee, self: args.values[0] });
    const { position } = this.residual;
    this.depth++;
    try {
      const end = this.inFile(module, at, () => runStatements(this, scope, callee.body));
      return typeof end === "object" ? end.value : NONE;
    } finally {
      this.depth--;
      this.residual.position = position;
    }
  }

  /** The values that a loop over `value` or an unpacking takes one after the other. */
  iterate(value: Value, at: Node): readonly Value[] {
    switch (value.kind) {
      case "tuple":
      case "list":
        return value.items;
      case "str":
        return [...value.value].map(str);
      case "dict":
        return [...value.cells.keys()].map((key) => value.keys.get(key)!);
      case "set":
        return [...value.keys.values()];
      case "range": {
        const { start, stop, step } = value;
        if (start.kind !== "int" || stop.kind !== "int" || step.kind !== "int") break;
        const length = Math.max(0, Math.ceil((stop.value - start.value) / step.value));
        return Array.from({ length }, (_, index) => int(start.value + index * step.value));
      }
      case "instance": {
        const own = this.special(value, "__iter__", [], at);
        if (own) return this.iterate(own, at);
        break;
      }
      case "dynamic":
        if (value.type.startsWith("list")) break;
        return raise("TypeError", `'${value.type}' object is not iterable`, at);
    }
    return value.kind === "range" || value.kind === "dynamic"
      ? refuse("values whose number is known only at run time are not supported here", at)
      : raise("TypeError", `'${typeName(value)}' object is not iterable`, at);
  }

  /** Raise unless `condition` holds. */
  assert(condition: Scalar, exception: string, text: Scalar | (() => Scalar), at: Node): void {
    const fail = (): void => {
      const message = typeof text === "function" ? text() : text;
      if (message.kind === "str") raise(exception, message.value, at);
      this.raiseText(exception, message, at);
    };
    branched(
      this,
      condition,
      () => {},
      fail,
      at,
      () => undefined,
    );
  }

  raiseLater({ exception, text, at }: Raised): void {
    this.emitRaise(exception, str(text), at);
  }

  /** The residual program raises, where control gets to. */
  raiseText(exception: string, text: Scalar, at: Node): never {
    this.emitRaise(exception, text, at);
    throw new Ended();
  }

  private emitRaise(exception: string, text: Scalar, at: Node): void {
    if (!EXCEPTIONS.has(exception))
      refuse(`Python raises ${exception} here${text.kind === "str" ? `: ${text.value}` : ""}`, at);
    const { residual } = this;
    residual.emit({ kind: "raise", error: residual.call(exception, [residual.of(text)]) });
  }

  /** The line that the residual program names for `at`: the program's own, also while the library runs. */
  lineOf({ module }: Scope, { position }: Node): PythonPosition {
    return module.isLibrary ? this.residual.position : position;
  }

  /** `run`, with messages that name a line of the program, and its file if that is another one than the caller's. */
  inFile<T>(file: FileScope, at: Node, run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (!(error instanceof PythonCompileError) || error.file) throw error;
      throw file.isLibrary ? new PythonCompileError(error.detail, at.position) : error.in(file.fileName);
    }
  }
}

const NO_KEYWORDS: Arguments["keywords"] = new Map();
export const positional = (...values: readonly Value[]): Arguments => ({ values, keywords: NO_KEYWORDS });
