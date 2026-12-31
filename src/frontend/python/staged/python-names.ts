// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that Python gives a meaning in every module. */
const FUNCTIONS =
  "abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip NotImplemented __import__ __debug__ __file__ __doc__ __builtins__";
const NAMES: ReadonlySet<string> = new Set(FUNCTIONS.split(" "));

/** Without a meaning here, such a name is refused; any other raises Python's NameError. */
export const isPythonBuiltin = (name: string): boolean =>
  NAMES.has(name) || /^[A-Z]\w*(Error|Exception|Exit|Interrupt|Iteration|Warning|Group)$|^Exception$/.test(name);
