// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in exceptions. */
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
  ValueError: "UnicodeError",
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

/** The exceptions a program can raise: those whose message is the text they are raised with. */
export const EXCEPTIONS: ReadonlySet<string> = new Set(
  "ArithmeticError AssertionError AttributeError Exception IndexError KeyError LookupError NameError NotImplementedError OverflowError RuntimeError StopIteration TypeError ValueError ZeroDivisionError".split(
    " ",
  ),
);

/** The names under which the prelude raises what stands for a limit of this frontend, and what the program gets to see. */
export const LIMITS: ReadonlyMap<string, string> = new Map([
  ["_IntLimit", "OverflowError"],
  ["_UnionLimit", "TypeError"],
]);

/** The exceptions a program can raise that `except type` handles; undefined: all of them. */
export function handledBy(
  type: Expression | undefined,
  isOwnName: (name: string) => boolean,
): readonly string[] | undefined {
  if (!type) return undefined;
  const names = (type.kind === "tuple" ? type.elements : [type]).flatMap((each) =>
    each.kind === "name" && ALL.has(each.name) && !isOwnName(each.name)
      ? family(each.name)
      : refuse("only a built-in exception can be handled", each),
  );
  const handled = [...EXCEPTIONS].filter((name) => names.includes(name));
  return handled.length === EXCEPTIONS.size ? undefined : handled;
}
