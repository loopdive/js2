// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The state of an evaluation, and the calls of what the program defines. */
import { PythonCompileError, type PythonPosition, refuse } from "../diagnostics.js";
import { RAISED } from "../exceptions.js";
import type { ClassDefinition, Node, StatementOf } from "../syntax.js";
import { attributeOf, instanceCall, metaclassMethod } from "./attributes.js";
import { branched, Joiner } from "./branches.js";
import { type Completion, returned } from "./completions.js";
import { Ended, raise, Raised } from "./errors.js";
import { exceptionOf, isException, raiseInstance, recursionError } from "./exceptions.js";
import { intrinsicType } from "./function-attributes.js";
import { noteCaller } from "./tracebacks.js";
import { forCall } from "./closures.js";
import { bindArguments } from "./functions.js";
import { allocated } from "./finalizers.js";
import { generatorOf } from "./generators.js";
import { memberType } from "./slots.js";
import { Heap } from "./heap.js";
import { elementsOfView, iteratorOf, valuesOf } from "./iteration.js";
import { itemsOf } from "./lists.js";
import { Identities } from "./identity.js";
import { booleanClass, hasClass, newObject, objectClass, scalarClass, typeClass } from "./objects.js";
import { descriptorBases, descriptorOf } from "./descriptors.js";
import { complexClass } from "./complex.js";
import { containerBase } from "./container-class.js";
import { enumerateClass } from "./enumeration.js";
import { tupleClass } from "./tuple-class.js";
import { Residual } from "./residual.js";
import type { FileScope } from "./scope.js";
import { Scope } from "./scope.js";
import { requireIndex, ssize } from "./indices.js";
import { runStatements } from "./statements.js";
import {
  type Arguments,
  Cells,
  DictObject,
  DictCells,
  type Dynamic,
  type ClassObject,
  type FunctionObject,
  int,
  NONE,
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
  /** The live module namespace after bootstrap, distinct from intrinsic identities. */
  builtinNamespace?: ModuleObject;
  /** Current statement scopes, including callers that may still hold buffer views. */
  readonly frames: Scope[] = [];
  candidates?: Set<Value>;
  weakCallbacks?: Cells;
  monitorLine?: (scope: Scope, at: Node) => void;
  inCallback = false;
  finalizers?: Cells;
  /** Retain unfinished expressions while buffer exports or object lifetimes are observable. */
  operands?: Value[];
  readonly residual = new Residual();
  private readonly intrinsicTypes = new Map<string, Value>();
  intrinsicType(name: string): Value {
    let type = this.intrinsicTypes.get(name);
    if (!type) {
      type = intrinsicType(this, name);
      this.intrinsicTypes.set(name, type);
    }
    return type;
  }
  /** A metaclass can copy the mapping before forwarding it to type.__new__. */
  buildingClass?: { name: string; statement: ClassDefinition; isLibrary: boolean };
  readonly identities = new Identities();
  readonly object = objectClass(this);
  readonly type = typeClass(this);
  private getsetDescriptor?: ClassObject;
  get getsetType(): ClassObject {
    return (this.getsetDescriptor ??= memberType(this, "getset_descriptor"));
  }
  private memberDescriptor?: ClassObject;
  get memberType(): ClassObject {
    return (this.memberDescriptor ??= memberType(this));
  }
  readonly tupleBase: ClassObject;
  readonly builtinBases: ReadonlyMap<Value, ClassObject>;
  /** Of each library with memory that the program has loaded. */
  readonly memories: LoopMemory[] = [];
  /** The methods of `str` that are written in Python. */
  textMethods!: () => Cells;
  /** The exceptions whose handlers run, the innermost last. */
  readonly handled: Raised[] = [];
  private depth = 0;
  /** Unlike the evaluator's safety budget, the Python limit is mutable and rolls back with speculative writes. */
  readonly settings = new Cells();
  trace?: (scope: Scope, at: Node, event: "call" | "line" | "return" | "exception", arg?: Value | Raised) => void;
  get tracing(): boolean {
    return !!this.trace && (this.settings.get("trace") ?? NONE) !== NONE;
  }
  get recursionLimit(): number {
    const limit = this.settings.size ? this.settings.get("recursion") : undefined;
    return limit?.kind === "int" ? limit.value : 1000;
  }
  get digitLimit(): number {
    const limit = this.settings.get("digits");
    return limit?.kind === "int" ? limit.value : 4300;
  }
  configure(name: "gc" | "trace" | "recursion" | "digits", value: Value): Value {
    this.heap.set(this.settings, name, value);
    return NONE;
  }
  /** Whether the code that runs belongs to a library. */
  get isInLibrary(): boolean {
    return this.files.at(-1)?.isLibrary ?? false;
  }
  private readonly files: FileScope[] = [];
  frameModule(depth: number): Value {
    const value = this.files.at(-1 - Math.max(depth, 0))?.cells.get("__name__");
    return value?.kind === "str" ? value : NONE;
  }
  private readonly sites: Node[] = [];
  private readonly callbackErrors = new WeakSet<Raised>();

  /** A warning names the calling frame, even when warn() is imported under an alias. */
  warningSite([level, prefixes]: readonly Value[], at: Node): Value {
    if (level?.kind !== "int" || prefixes?.kind !== "tuple")
      return raise("TypeError", "expected an integer stacklevel and a tuple of prefixes", at);
    let remaining = Math.max(1, level.value);
    for (let i = this.files.length - 2; i >= 0; i--) {
      const file = this.files[i]!;
      if (
        i < this.files.length - 2 &&
        prefixes.items.some((p) => p.kind === "str" && file.fileName.startsWith(p.value))
      )
        continue;
      if (--remaining) continue;
      return tuple([new DictObject("dict", file.cells), str(file.fileName), int(this.sites[i + 1]!.position.line)]);
    }
    return tuple([this.importModule("sys", at).dict, str("<sys>"), int(0)]);
  }

  // Before sys publishes the table, imports only affect the private compiler cache.
  // Once visible, changes to its keys and order participate in dictionary joins.
  private readonly published = new Cells();
  get modules(): Cells {
    const table = this.published.get("modules");
    return table?.kind === "dict" ? table.cells : this.initialModules;
  }
  publishModules(): Value {
    const known = this.published.get("modules");
    if (known) return known;
    const table = new DictObject("dict", new DictCells(this.initialModules));
    this.heap.set(this.published, "modules", table);
    return table;
  }

  constructor(
    /** Whether a list whose length only the run knows can become one of the residual program. */
    readonly hasLaterLists: boolean,
    readonly builtins: ReadonlyMap<string, Value>,
    private readonly initialModules: Cells,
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
    const integerBase = scalarClass(this, "int");
    for (const base of [
      enumerateClass(this),
      scalarClass(this, "float"),
      integerBase,
      booleanClass(this, integerBase),
      complexClass(this),
      scalarClass(this, "str"),
      scalarClass(this, "bytes"),
      containerBase(this, "list"),
      containerBase(this, "dict"),
      containerBase(this, "set"),
      containerBase(this, "frozenset"),
    ])
      bases.set(base.builtin!, base);
    this.builtinBases = bases;
  }

  /** The module `name` and, before it, the packages that it is in. */
  importModule(name: string, at: Node): ModuleObject {
    return (
      this.findModule(name, at) ??
      raiseInstance(this, "ModuleNotFoundError", `No module named '${name}'`, at, { name: str(name), path: NONE })
    );
  }

  call(callee: Value, args: Arguments, at: Node, discard = false): Value {
    switch (callee.kind) {
      case "generic":
        return this.call(callee.origin, args, at, discard);
      case "function":
        return this.callFunction(callee, args, at, discard);
      case "method":
        return this.call(callee.callee, { ...args, values: [callee.self, ...args.values] }, at, discard);
      case "builtin":
        return callee.call(args, at);
      case "class": {
        const hook = callee.metaclass && metaclassMethod(this, callee, "__call__", at);
        return hook ? this.call(hook, args, at, discard) : this.construct(callee, args, at);
      }
      case "descriptor":
      case "instance": {
        const hook = instanceCall(this, callee, at);
        if (hook) return this.call(hook, args, at, discard);
        const descriptor = descriptorOf(callee);
        if (descriptor?.role === "staticmethod") return this.call(descriptor.callee, args, at);
        break;
      }
      case "module":
        if (callee.origin === "absent") return refuse(`the module '${callee.name}' is not supported`, at);
        break;
      case "annotation":
        return refuse(`'${typeName(callee)}' object is not callable`, at);
    }
    return raise("TypeError", `'${typeName(callee)}' object is not callable`, at);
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
    if (self.kind === "class" && self.metaclass) {
      const hook = metaclassMethod(this, self, name, at);
      return hook && this.call(hook, { values, keywords: NO_KEYWORDS }, at);
    }
    const method = self.kind === "instance" ? self.type.find(name) : undefined;
    if (!method) return;
    const result = this.call(method, { values: [self, ...values], keywords: NO_KEYWORDS }, at);
    // Python checks these slots when invoked implicitly, never on a direct method call.
    if (name === "__bool__" && result.kind !== "bool" && !(result.kind === "dynamic" && result.type === "bool"))
      return raise("TypeError", "__bool__ should return bool, returned " + typeName(result), at);
    if (name !== "__len__") return result;
    const n = requireIndex(this, result, at);
    if (n.kind === "dynamic") return n;
    const length = ssize(Number(n.value), at);
    return length < 0 ? raise("ValueError", "__len__() should return >= 0", at) : int(length);
  }

  construct(type: ClassObject, args: Arguments, at: Node): Value {
    const maker = type.find("__new__");
    const made = maker
      ? this.call(maker, { ...args, values: [type, ...args.values] }, at)
      : type === this.object
        ? refuse("object() is not supported", at)
        : newObject(this, type, at);
    if (!hasClass(made, type)) return made;
    if (made.kind === "instance") {
      if (maker) allocated(this, made);
      if (isException(this, type) && !made.cells.has("args")) made.cells.set("args", tuple(args.values));
    } else if (made.kind !== "class") return made;
    const initializer = type.find("__init__");
    if (initializer) {
      const result = this.call(initializer, { ...args, values: [made, ...args.values] }, at);
      if (result.kind !== "none") raise("TypeError", `__init__() should return None, not '${typeName(result)}'`, at);
    } else if (!maker && (args.values.length || args.keywords.size)) refuse(`${type.name}() takes no arguments`, at);
    return made;
  }

  private callFunction(callee: FunctionObject, args: Arguments, at: Node, discard: boolean): Value {
    callee = forCall(callee);
    const { body, scope: outer } = callee;
    // Argument errors belong to the call site, before the library frame starts.
    const bindings = bindArguments(callee, args, at);
    return this.within(callee, at, () => {
      const running = {
        callee,
        self: args.values[0],
        discard: discard && !this.tracing && !callee.isAsync && !callee.facts.isGenerator,
      };
      const scope = new Scope(bindings, outer, outer.module, running);
      scope.declare(body);
      if (callee.isAsync || callee.facts.isGenerator)
        return generatorOf(this, scope, callee, (node, step) => this.within(callee, node, step));
      const interpret = (): Value => returned(new Joiner(this), runStatements(this, scope, body), at);
      const tier = !this.tracing && this.live?.tier;
      return tier ? tier.call(callee, scope, this.callsLeft, at, interpret) : interpret();
    });
  }

  /** How many calls can still be nested in a session. */
  get callsLeft(): number {
    return Math.min((this.live?.maxDepth ?? MAX_DEPTH) - this.depth, this.recursionLimit - this.frames.length);
  }

  /** Run code of `callee`, which `at` asks for. */
  within<T>(callee: FunctionObject | "eval" | "exec", at: Node, code: () => T): T {
    const { live } = this;
    live?.proceed(at);
    if (this.frames.length >= this.recursionLimit || (live && this.depth >= live.maxDepth)) recursionError(this, at);
    if (!live && this.depth === MAX_DEPTH)
      refuse(`${typeof callee === "string" ? callee : callee.name}() calls itself too often at compile time`, at);
    const { position } = this.residual;
    this.depth++;
    try {
      return typeof callee === "string" ? code() : this.inFile(callee.scope.module, at, code);
    } catch (error) {
      if (error instanceof Raised) noteCaller(error, at);
      // JavaScript's own stack can end first.
      if (live && isStackOverflow(error)) recursionError(this, at);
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
    this.emitRaise(exception, error.describe?.() ?? str(text), at, value);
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
    this.files.push(file);
    this.sites.push(at);
    try {
      return run();
    } catch (error) {
      // A Python exception may carry constructor arguments until its first handler
      // materializes it (e.g. a codec error inside os.stat). Keep rejecting bare
      // evaluator diagnostics unless they came from a user callback.
      if (error instanceof Raised && !error.value && !error.args) {
        if (!file.isLibrary && this.files.at(-2)?.isLibrary) this.callbackErrors.add(error);
        if (file.isLibrary && !this.callbackErrors.has(error)) refuse(error.text, at);
      }
      if (!(error instanceof PythonCompileError) || error.file) throw error;
      throw file.isLibrary ? new PythonCompileError(error.detail, at.position) : error.in(file.fileName);
    } finally {
      this.files.pop();
      this.sites.pop();
    }
  }
}

const NO_KEYWORDS: Arguments["keywords"] = new Map();
export const positional = (...values: readonly Value[]): Arguments => ({ values, keywords: NO_KEYWORDS });
