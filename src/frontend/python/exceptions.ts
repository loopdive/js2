// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in exceptions. */
import type { PythonBody } from "./body.js";
import type { Expression } from "./syntax.js";
import { refuse } from "./diagnostics.js";

const ROOT = "BaseException";

/** The bases of the others, with what is derived from each directly. */
const DERIVED: Readonly<Record<string, string>> = {
  [ROOT]: "Exception GeneratorExit KeyboardInterrupt SystemExit",
  Exception:
    "ArithmeticError AssertionError AttributeError BufferError EOFError ImportError LookupError MemoryError NameError OSError ReferenceError RuntimeError StopAsyncIteration StopIteration SyntaxError SystemError TypeError ValueError Warning",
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

/** `name` and all that is derived from it. */
const family = (name: string): readonly string[] => [
  name,
  ...(Object.hasOwn(DERIVED, name) ? DERIVED[name]!.split(" ").flatMap(family) : []),
];

const ALL: ReadonlySet<string> = new Set(family(ROOT));

/** The exceptions of modules, by module and name, with the names in Python's own reports. */
const OF_MODULES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  json: { JSONDecodeError: "json.decoder.JSONDecodeError" },
};

/** The full name of the exception `name` of `module`. */
export const moduleException = (module: string, name: string): string | undefined =>
  Object.hasOwn(OF_MODULES, module) && Object.hasOwn(OF_MODULES[module]!, name) ? OF_MODULES[module]![name] : undefined;

/** The exceptions a program can raise: those whose message is the text they are raised with. */
export const EXCEPTIONS: ReadonlySet<string> = new Set(
  "ArithmeticError AssertionError AttributeError Exception IndexError KeyError LookupError json.decoder.JSONDecodeError NameError NotImplementedError OverflowError RuntimeError StopIteration TypeError ValueError ZeroDivisionError".split(
    " ",
  ),
);

/** The names under which the prelude raises what stands for a limit of this frontend, and what the program gets to see. */
export const LIMITS: ReadonlyMap<string, string> = new Map([
  ["_IntLimit", "OverflowError"],
  ["_UnionLimit", "TypeError"],
]);

/** The full name of the exception that `expression` stands for. */
function nameOf(body: PythonBody, expression: Expression): string | undefined {
  const { module } = body;
  if (expression.kind === "attribute" && expression.object.kind === "name") {
    const { name } = expression.object;
    return module.imports.has(name) && !body.isOwnName(name) ? moduleException(name, expression.name) : undefined;
  }
  if (expression.kind !== "name" || body.isOwnName(expression.name)) return undefined;
  const { name } = expression;
  return module.exception(name) ?? (ALL.has(name) ? name : undefined);
}

/** The exceptions a program can raise that `except type` handles; undefined: all of them. */
export function handledBy(body: PythonBody, type: Expression | undefined): readonly string[] | undefined {
  if (!type) return undefined;
  const names = (type.kind === "tuple" ? type.elements : [type]).flatMap((each) =>
    family(nameOf(body, each) ?? refuse("only a built-in exception can be handled", each)),
  );
  const handled = [...EXCEPTIONS].filter((name) => names.includes(name));
  return handled.length === EXCEPTIONS.size ? undefined : handled;
}
