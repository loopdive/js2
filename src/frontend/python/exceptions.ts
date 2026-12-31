// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The exceptions of Python and of the program. */
import type { PythonBody } from "./body.js";
import type { ClassDefinition, Expression } from "./syntax.js";
import { refuse } from "./diagnostics.js";

const ROOT = "BaseException";

/** The bases of the others, with what is derived from each directly. */
const DERIVED: Readonly<Record<string, string>> = {
  [ROOT]: "Exception GeneratorExit KeyboardInterrupt SystemExit",
  Exception:
    "ArithmeticError AssertionError AttributeError BufferError EOFError ImportError LookupError MemoryError NameError OSError ReferenceError RuntimeError StopAsyncIteration StopIteration SyntaxError SystemError TypeError ValueError Warning",
  AttributeError: "dataclasses.FrozenInstanceError",
  ArithmeticError: "FloatingPointError OverflowError ZeroDivisionError",
  ImportError: "ModuleNotFoundError",
  LookupError: "IndexError KeyError",
  NameError: "UnboundLocalError",
  OSError:
    "BlockingIOError ChildProcessError ConnectionError FileExistsError FileNotFoundError InterruptedError IsADirectoryError NotADirectoryError PermissionError ProcessLookupError TimeoutError",
  ConnectionError: "BrokenPipeError ConnectionAbortedError ConnectionRefusedError ConnectionResetError",
  RuntimeError: "NotImplementedError RecursionError",
  SyntaxError: "IndentationError",
  IndentationError: "TabError",
  ValueError: "UnicodeError json.decoder.JSONDecodeError",
  UnicodeError: "UnicodeDecodeError UnicodeEncodeError UnicodeTranslateError",
  Warning:
    "BytesWarning DeprecationWarning EncodingWarning FutureWarning ImportWarning PendingDeprecationWarning ResourceWarning RuntimeWarning SyntaxWarning UnicodeWarning UserWarning",
};

/** The built-in exceptions that no class here can extend: more than their text is special about them. */
const CLOSED: ReadonlySet<string> = new Set(
  "GeneratorExit StopAsyncIteration StopIteration SystemExit UnicodeDecodeError UnicodeEncodeError UnicodeTranslateError dataclasses.FrozenInstanceError json.decoder.JSONDecodeError".split(
    " ",
  ),
);

/** The exceptions of modules, by module and name, with the names in Python's own reports. */
const OF_MODULES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  dataclasses: { FrozenInstanceError: "dataclasses.FrozenInstanceError" },
  json: { JSONDecodeError: "json.decoder.JSONDecodeError" },
};

/** The names of the exceptions of our own module `module`, with their full names. */
export const exceptionsOf = (module: string): readonly (readonly [string, string])[] =>
  Object.hasOwn(OF_MODULES, module) ? Object.entries(OF_MODULES[module]!) : [];

/** The built-in exceptions a program can raise: those whose message is the text they are raised with. */
export const RAISED: readonly string[] =
  "ArithmeticError AssertionError AttributeError dataclasses.FrozenInstanceError Exception IndexError KeyError LookupError json.decoder.JSONDecodeError NameError NotImplementedError OverflowError RuntimeError StopIteration TypeError ValueError ZeroDivisionError".split(
    " ",
  );

/** The exceptions that a program knows, by their full names. */
export class Exceptions {
  private readonly derived = new Map(Object.entries(DERIVED).map(([name, others]) => [name, others.split(" ")]));
  /** What the program can raise. */
  private readonly raised: Set<string>;
  private readonly own = new Set<string>();

  /** `raisesAll`: the program runs code of CPython, which can raise every one. */
  constructor(raisesAll: boolean) {
    this.raised = new Set(raisesAll ? this.family("Exception") : RAISED);
  }

  /** `name` and all that is derived from it. */
  family(name: string): readonly string[] {
    return [name, ...(this.derived.get(name) ?? []).flatMap((each) => this.family(each))];
  }

  /** Whether `name` is an exception of Python itself. */
  isBuiltin(name: string): boolean {
    return !this.own.has(name) && this.family(ROOT).includes(name);
  }

  /** Whether a class of the program or of the library makes it. */
  isOwn(name: string): boolean {
    return this.own.has(name);
  }

  /** `class name(base): pass` */
  define(name: string, base: string, at: ClassDefinition): void {
    if (CLOSED.has(base)) refuse(`a class that extends ${base} is not supported`, at);
    if (this.derived.has(name) || this.family(ROOT).includes(name))
      refuse(`another exception ${name} is not supported`, at);
    this.derived.set(base, [...(this.derived.get(base) ?? []), name]);
    for (const names of [this.raised, this.own]) names.add(name);
  }

  /** Those among `names` and what is derived from them that the program can raise; undefined: all that it can raise. */
  raisedOf(names: readonly string[]): readonly string[] | undefined {
    const taken = new Set(names.flatMap((name) => this.family(name)));
    const raised = [...this.raised].filter((name) => taken.has(name));
    return raised.length === this.raised.size ? undefined : raised;
  }
}

/** The names under which the prelude raises what stands for a limit of this frontend, and what the program gets to see. */
export const LIMITS: ReadonlyMap<string, string> = new Map([
  ["_IntLimit", "OverflowError"],
  ["_UnionLimit", "TypeError"],
]);

/** The full name of the exception that `expression` stands for. */
function nameOf(body: PythonBody, expression: Expression): string | undefined {
  const { module } = body;
  if (expression.kind === "attribute") return body.libraryNamed(expression.object)?.exception(expression.name);
  if (expression.kind !== "name" || body.isOwnName(expression.name)) return undefined;
  const { name } = expression;
  const own = module.exception(name);
  if (own) body.useOfModule(name, expression);
  return own ?? (module.exceptionTypes.isBuiltin(name) ? name : undefined);
}

/** The exceptions a program can raise that `except type` handles; undefined: all of them. */
export function handledBy(body: PythonBody, type: Expression | undefined): readonly string[] | undefined {
  if (!type) return undefined;
  const names = (type.kind === "tuple" ? type.elements : [type]).map(
    (each) => nameOf(body, each) ?? refuse("only an exception can be handled", each),
  );
  return body.module.exceptionTypes.raisedOf(names);
}
