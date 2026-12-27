// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The state of an evaluation, and the calls of what the program defines. */
import { PythonCompileError, type PythonPosition, refuse } from "../diagnostics.js";
import { RAISED } from "../exceptions.js";
import type { Node } from "../syntax.js";
import { attributeOf } from "./attributes.js";
import { branched, Joiner } from "./branches.js";
import { returned } from "./completions.js";
import { Ended, raise, Raised } from "./errors.js";
import { isException } from "./exceptions.js";
import { bindArguments } from "./functions.js";
import { generatorOf } from "./generators.js";
import { Heap } from "./heap.js";
import { iteratorOf, valuesOf } from "./iteration.js";
import { itemsOf } from "./lists.js";
import { hasClass, objectClass, typeClass } from "./objects.js";
import { Residual } from "./residual.js";
import type { FileScope } from "./scope.js";
import { Scope } from "./scope.js";
import { runStatements } from "./statements.js";
import {
  type Arguments,
  type Dynamic,
  type ClassObject,
  type FunctionObject,
  Instance,
  type ModuleObject,
  type Scalar,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

const MAX_DEPTH = 200;

/** What the library does around a loop, so that its body can use the same memory again. */
export interface LoopMemory {
  begin(at: Node): Value;
  /** The variable with the address that all views of the same elements have in common. */
  readonly storageOf: (tensor: Instance) => Dynamic;
  /** Move `kept` to the start of the loop's memory and give the rest back. */
  settle(start: Value, kept: readonly Instance[], at: Node): readonly Instance[];
}

export class Evaluator {
  readonly heap = new Heap();
  readonly residual = new Residual();
  readonly object = objectClass(this);
  readonly type = typeClass(this);
  /** The library's, once the program has loaded it. */
  memory: LoopMemory | undefined;
  /** The exceptions whose handlers run, the innermost last. */
  readonly handled: Raised[] = [];
  private depth = 0;
  /** Whether the code that runs belongs to a library. */
  isInLibrary = false;

  constructor(
    /** Whether a list whose length only the run knows can become one of the residual program. */
    readonly hasLaterLists: boolean,
    readonly builtins: ReadonlyMap<string, Value>,
    /** The module `name`, which runs when it is first asked for; undefined: there is none. */
    readonly findModule: (name: string, at: Node) => ModuleObject | undefined,
    /** The module `name` in a library, which the library imports itself. */
    readonly partOf: (library: ModuleObject, name: string, at: Node) => ModuleObject | undefined,
  ) {}

  /** The module `name` and, before it, the packages that it is in. */
  importModule(name: string, at: Node): ModuleObject {
    return this.findModule(name, at) ?? raise("ModuleNotFoundError", `No module named '${name}'`, at);
  }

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
        if (callee.type.find("__call__")) return this.callMethod(callee, "__call__", args.values, at, args.keywords);
        return raise("TypeError", `'${typeName(callee)}' object is not callable`, at);
      case "module":
        return callee.origin === "absent"
          ? refuse(`the module '${callee.name}' is not supported`, at)
          : raise("TypeError", "'module' object is not callable", at);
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
    const maker = type.find("__new__");
    const made = maker
      ? this.call(maker, { ...args, values: [type, ...args.values] }, at)
      : type === this.object
        ? refuse("object() is not supported", at)
        : new Instance(type);
    if (made.kind !== "instance" || !hasClass(made, type)) return made;
    if (isException(type)) made.cells.set("args", tuple(args.values));
    const initializer = type.find("__init__");
    if (initializer) {
      const result = this.call(initializer, { ...args, values: [made, ...args.values] }, at);
      if (result.kind !== "none") raise("TypeError", `__init__() should return None, not '${typeName(result)}'`, at);
    } else if (!maker && (args.values.length || args.keywords.size)) refuse(`${type.name}() takes no arguments`, at);
    return made;
  }

  private callFunction(callee: FunctionObject, args: Arguments, at: Node): Value {
    const { body, scope: outer } = callee;
    return this.within(callee, at, () => {
      const running = { callee, self: args.values[0] };
      const scope = new Scope(bindArguments(callee, args, at), outer, outer.module, running);
      if (callee.facts.isGenerator)
        return generatorOf(this, scope, body, (node, step) => this.within(callee, node, step));
      return returned(new Joiner(this), runStatements(this, scope, body), at);
    });
  }

  /** Run code of `callee`, which `at` asks for. */
  private within<T>(callee: FunctionObject, at: Node, code: () => T): T {
    if (this.depth === MAX_DEPTH) refuse(`${callee.name}() calls itself too often at compile time`, at);
    const { position } = this.residual;
    this.depth++;
    try {
      return this.inFile(callee.scope.module, at, code);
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
        return itemsOf(value, at);
      case "str":
        return [...value.value].map(str);
      case "dict":
        return value.inOrder();
      case "view":
        return value.read();
      default:
        return [...valuesOf(iteratorOf(this, value, at), at)];
    }
  }

  /** Raise unless `condition` holds. */
  assert(condition: Scalar, exception: string, text: Scalar | (() => Scalar), at: Node): void {
    const fail = (): void => {
      this.raiseText(exception, typeof text === "function" ? text() : text, at);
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

  raiseLater({ exception, text, at, value }: Raised): void {
    this.emitRaise(exception, str(text), at, value);
  }

  /** Where the text is known only at run time, the residual program raises, if control gets there. */
  raiseText(exception: string, text: Scalar, at: Node, { value, args }: Pick<Raised, "value" | "args"> = {}): never {
    if (text.kind === "str") throw new Raised(exception, text.value, at, value, args);
    this.emitRaise(exception, text, at, value);
    throw new Ended();
  }

  private emitRaise(exception: string, text: Scalar, at: Node, value?: Instance): void {
    if (!value && !RAISED.includes(exception))
      refuse(`Python raises ${exception} here${text.kind === "str" ? `: ${text.value}` : ""}`, at);
    const { residual } = this;
    residual.emit({ kind: "raise", isWhole: true, error: residual.call(exception, [residual.of(text)]) });
  }

  /** The line that the residual program names for `at`: the program's own, also while the library runs. */
  lineOf({ module }: Scope, { position }: Node): PythonPosition {
    return module.isLibrary ? this.residual.position : position;
  }

  /** `run`, with messages that name a line of the program, and its file if that is another one than the caller's. */
  inFile<T>(file: FileScope, at: Node, run: () => T): T {
    const caller = this.isInLibrary;
    this.isInLibrary = file.isLibrary;
    try {
      return run();
    } catch (error) {
      // The library met its own limits, or values that it does not expect.
      if (error instanceof Raised && file.isLibrary && !error.value) refuse(error.text, at);
      if (!(error instanceof PythonCompileError) || error.file) throw error;
      throw file.isLibrary ? new PythonCompileError(error.detail, at.position) : error.in(file.fileName);
    } finally {
      this.isInLibrary = caller;
    }
  }
}

const NO_KEYWORDS: Arguments["keywords"] = new Map();
export const positional = (...values: readonly Value[]): Arguments => ({ values, keywords: NO_KEYWORDS });
