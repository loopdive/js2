// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Cells, Value } from "./values.js";
/** CPython 3.14.6 WASI builtins plus reserved module globals. Unknown names can raise NameError,
 * including platform-specific exceptions such as WindowsError. */
const BUILTIN_NAMES: ReadonlySet<string> = new Set(
  `ArithmeticError AssertionError AttributeError BaseException BaseExceptionGroup BlockingIOError
BrokenPipeError BufferError BytesWarning ChildProcessError ConnectionAbortedError ConnectionError
ConnectionRefusedError ConnectionResetError DeprecationWarning EOFError Ellipsis EncodingWarning
EnvironmentError Exception ExceptionGroup False FileExistsError FileNotFoundError FloatingPointError
FutureWarning GeneratorExit IOError ImportError ImportWarning IndentationError IndexError InterruptedError
IsADirectoryError KeyError KeyboardInterrupt LookupError MemoryError ModuleNotFoundError NameError None
NotADirectoryError NotImplemented NotImplementedError OSError OverflowError PendingDeprecationWarning
PermissionError ProcessLookupError PythonFinalizationError RecursionError ReferenceError ResourceWarning
RuntimeError RuntimeWarning StopAsyncIteration StopIteration SyntaxError SyntaxWarning SystemError SystemExit
TabError TimeoutError True TypeError UnboundLocalError UnicodeDecodeError UnicodeEncodeError UnicodeError
UnicodeTranslateError UnicodeWarning UserWarning ValueError Warning ZeroDivisionError _IncompleteInputError
__build_class__ __debug__ __doc__ __import__ __loader__ __name__ __package__ __spec__ abs aiter all anext any
ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex copyright credits delattr
dict dir divmod enumerate eval exec exit filter float format frozenset getattr globals hasattr hash help hex
id input int isinstance issubclass iter len license list locals map max memoryview min next object oct open
ord pow print property quit range repr reversed round set setattr slice sorted staticmethod str sum super
tuple type vars zip`.split(/\s+/),
);

/** Keep the initial directory independent of unimplemented intrinsics and internal helpers.
 * Read public entries from the live module so additions and deletions remain visible. */
const initial = new WeakMap<Cells, { extra: string[]; hidden: Map<string, Value> }>();
export function recordBuiltins(cells: Cells) {
  const hidden = new Map<string, Value>();
  for (const [name, value] of cells) if (!BUILTIN_NAMES.has(name)) hidden.set(name, value);
  initial.set(cells, { extra: [...BUILTIN_NAMES].filter((name) => !cells.has(name)), hidden });
}

export function moduleNames(cells: Cells): string[] {
  const base = initial.get(cells);
  if (!base) return [...cells.keys()];
  const keys = new Set(base.extra);
  for (const [name, value] of cells) if (base.hidden.get(name) !== value) keys.add(name);
  return [...keys];
}

export const isPythonBuiltin = (name: string): boolean =>
  name === "__file__" || name === "__builtins__" || BUILTIN_NAMES.has(name);
