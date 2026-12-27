// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `operator` and `itertools` */
export const OPERATOR = `
def index(a):
    if isinstance(a, int):
        return a
    if hasattr(type(a), "__index__"):
        return a.__index__()
    raise TypeError(f"'{type(a).__name__}' object cannot be interpreted as an integer")
`;

export const ITERTOOLS = `
def product(*iterables, repeat=1):
    found = [()]
    for values in [tuple(values) for values in iterables] * repeat:
        found = [(*one, value) for one in found for value in values]
    return iter(found)
`;
