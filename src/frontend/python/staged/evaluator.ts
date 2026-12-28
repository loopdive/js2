// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The state of an evaluation, and the calls of what the program defines. */
import { PythonCompileError, type PythonPosition, refuse } from "../diagnostics.js";
import { RAISED } from "../exceptions.js";
import type { Node, StatementOf } from "../syntax.js";
import { attributeOf } from "./attributes.js";
import { branched, Joiner } from "./branches.js";
import { type Completion, returned } from "./completions.js";
import { Ended, raise, Raised } from "./errors.js";
import { exceptionOf, isException } from "./exceptions.js";
import { bindArguments } from "./functions.js";
import { generatorOf } from "./generators.js";
import { Heap } from "./heap.js";
import { elementsOfView, iteratorOf, valuesOf } from "./iteration.js";
import { itemsOf } from "./lists.js";
import { classWith, hasClass, newObject, objectClass, typeClass } from "./objects.js";
import { descriptorBases, descriptorOf } from "./descriptors.js";
import { tupleClass } from "./tuple-class.js";
import { Residual } from "./residual.js";
import type { FileScope } from "./scope.js";
import { Scope } from "./scope.js";
import { runStatements } from "./statements.js";
import {
  type Arguments,
  type Cells,
  type Dynamic,
  type ClassObject,
  type FunctionObject,
  type Instance,
  type ListObject,
  type ModuleObject,
  type Scalar,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

const MAX_DEPTH = 200;
const TOO_DEEP = "maximum recursion depth exceeded";

/** What the library does around a loop, so that its body can use the same memory again. */
export interface LoopMemory {
  /** Whether it is the memory of this value. */
  owns(value: Instance): boolean;
  begin(at: Node): Value;
  /** The variable with the address that all views of the same elements have in common. */
  readonly storageOf: (tensor: Instance) => Dynamic;
  /** Move `kept` to the start of the loop's memory and give the rest back. */
  settle(start: Value, kept: readonly Instance[], at: Node): readonly Instance[];
}

/** What a loop goes over that compiled code can take over; neither for a `while`. */
export interface LoopSource {
  readonly items?: ListObject;
  readonly range?: { readonly start: number; readonly step: number; readonly length: number };
}

/** The passes up to `index` have run; `over`: the loop has ended, with `end`. */
export interface Skipped {
  readonly index: number;
  readonly over?: { readonly end: Completion };
}

export interface LoopWatch {
  /** Asked in front of the pass `index`, which the interpreter runs if this answers nothing. */
  skip(index: number): Skipped | undefined;
}

/** Runs parts of a session with compiled code, with the same results. `depth`: how many calls can still be nested. */
export interface Tier {
  watch(at: StatementOf<"for" | "while">, scope: Scope, source: LoopSource, depth: number): LoopWatch | undefined;
  /** A call of `callee`, whose arguments are in `scope`. */
  call(callee: FunctionObject, scope: Scope, depth: number, at: Node, interpret: () => Value): Value;
}

/** Somebody waits for what the code does: every value is known, and no program is left. */
export interface Live {
  readonly heap: Heap;
  readonly maxDepth: number;
  print(text: string): void;
  /** What Python writes for an object without a text of its own, if that is known. */
  describe(value: Value): string | undefined;
  /** `value` is what a statement that is only an expression gives. */
  show(scope: Scope, value: Value, at: Node): void;
  /** What a function of the host gives, which a compiled program would call. */
  kernel(name: string, at: Node): Value;
  readonly tier?: Tier;
  /** Called again and again while code runs; raises if it has to stop. */
  proceed(at: Node): void;
}

export const isStackOverflow = (error: unknown): boolean =>
  error instanceof RangeError && error.message.includes("call stack");

export class Evaluator {
  readonly heap: Heap;
  readonly residual = new Residual();
  readonly object = objectClass(this);
  readonly type = typeClass(this);
  readonly tupleBase: ClassObject;
  readonly builtinBases: ReadonlyMap<Value, ClassObject>;
  /** Of each library with memory that the program has loaded. */
  readonly memories: LoopMemory[] = [];
  /** The methods of `str` that are written in Python. */
  textMethods!: () => Cells;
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
    /** The loops that set something in their first pass which is needed behind them. */
    readonly firstPassAhead: ReadonlySet<Node>,
    readonly live?: Live,
  ) {
    this.heap = live?.heap ?? new Heap();
    this.tupleBase = tupleClass(this);
    this.type.builtin = builtins.get("type");
    const bases = new Map(descriptorBases(this));
    bases.set(this.type.builtin!, this.type);
    bases.set(this.tupleBase.builtin!, this.tupleBase);
    // Their inheritance is known even before we can represent an instance
    // with an integer or string payload and a Python attribute dictionary.
    for (const name of ["int", "str"]) {
      const base = classWith(this, name, {}, [this.object]);
      base.builtin = builtins.get(name);
      bases.set(base.builtin!, base);
    }
    this.builtinBases = bases;
  }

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
      case "descriptor":
      case "instance": {
        if (callee.kind === "instance" && callee.type.find("__call__"))
          return this.callMethod(callee, "__call__", args.values, at, args.keywords);
        const descriptor = descriptorOf(callee);
        if (descriptor?.role === "staticmethod") return this.call(descriptor.callee, args, at);
        return raise("TypeError", `'${typeName(callee)}' object is not callable`, at);
      }
      case "module":
        return callee.origin === "absent"
          ? refuse(`the module '${callee.name}' is not supported`, at)
          : raise("TypeError", "'module' object is not callable", at);
      case "none":
        return raise("TypeError", "'NoneType' object is not callable", at);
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
    const scalar = type.order.find((base) => base.builtin && (base.name === "int" || base.name === "str"));
    if (scalar) return refuse(`instances of ${scalar.name} subclasses are not supported`, at);
    const maker = type.find("__new__");
    const made = maker
      ? this.call(maker, { ...args, values: [type, ...args.values] }, at)
      : type === this.object
        ? refuse("object() is not supported", at)
        : newObject(type, at);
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
      const interpret = (): Value => returned(new Joiner(this), runStatements(this, scope, body), at);
      const tier = this.live?.tier;
      return tier ? tier.call(callee, scope, this.callsLeft, at, interpret) : interpret();
    });
  }

  /** How many calls can still be nested in a session. */
  get callsLeft(): number {
    return (this.live?.maxDepth ?? MAX_DEPTH) - this.depth;
  }

  /** Run code of `callee`, which `at` asks for. */
  private within<T>(callee: FunctionObject, at: Node, code: () => T): T {
    const { live } = this;
    live?.proceed(at);
    if (live && this.depth >= live.maxDepth) raise("RecursionError", TOO_DEEP, at);
    if (!live && this.depth === MAX_DEPTH) refuse(`${callee.name}() calls itself too often at compile time`, at);
    const { position } = this.residual;
    this.depth++;
    try {
      return this.inFile(callee.scope.module, at, code);
    } catch (error) {
      // JavaScript's own stack can end first.
      if (live && isStackOverflow(error)) raise("RecursionError", TOO_DEEP, at);
      throw error;
    } finally {
      this.depth--;
      this.residual.position = position;
    }
  }

  /** The values that a loop over `value` or an unpacking takes one after the other. */
  iterate(value: Value, at: Node): readonly Value[] {
    switch (value.kind) {
      case "tuple":
        return value.items;
      case "list":
        // A session changes the items in place.
        return this.live ? [...itemsOf(value, at)] : itemsOf(value, at);
      case "str":
        return [...value.value].map(str);
      case "dict":
        return value.inOrder();
      case "view":
        return elementsOfView(value);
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

  raiseLater(error: Raised): void {
    const { exception, text, at, args } = error;
    // Exceptions with structured arguments, such as a UnicodeDecodeError, already have a complete report.
    const value = args && !RAISED.includes(exception) ? exceptionOf(this, error) : error.value;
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
