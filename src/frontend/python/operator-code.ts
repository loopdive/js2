// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `operator`. The frontend itself knows what the calls stand for that make a function (`getters.ts`). */

const functions = (parameters: string, results: Readonly<Record<string, string>>): string =>
  Object.entries(results)
    .map(([name, result]) => `\ndef ${name}(${parameters}, /):\n    return ${result}\n`)
    .join("");

const ONE = {
  neg: "-a",
  // `+a` needs a number that is known to be one, and -0.0 stays as it is.
  pos: "a - 0",
  inv: "~a",
  invert: "~a",
  not_: "not a",
  truth: "not not a",
  // `abs` is this function here. The zero turns -0.0 into 0.0.
  abs: "-a if a < 0 else 0 + a",
};

const TWO = {
  lt: "a < b",
  le: "a <= b",
  eq: "a == b",
  ne: "a != b",
  ge: "a >= b",
  gt: "a > b",
  is_: "a is b",
  is_not: "a is not b",
  contains: "b in a",
  getitem: "a[b]",
};

/** Those that there are in place, too: `a += b`. */
const ARITHMETIC = {
  add: "+",
  sub: "-",
  mul: "*",
  truediv: "/",
  floordiv: "//",
  mod: "%",
  lshift: "<<",
  rshift: ">>",
  and_: "&",
  or_: "|",
  xor: "^",
};

const inPlace = ([name, operator]: readonly [string, string]): string =>
  `\ndef i${name.replace("_", "")}(a, b, /):\n    a ${operator}= b\n    return a\n`;

export const OPERATORS = `
def itemgetter(item, /, *items):
    pass

def attrgetter(attr, /, *attrs):
    pass

def methodcaller(name, /, *args):
    pass

def pow(a, b: Constant, /):
    return a ** b

def ipow(a, b: Constant, /):
    return a ** b

def setitem(a, b, c, /):
    a[b] = c

def delitem(a, b, /):
    del a[b]

def countOf(a, b, /):
    count = 0
    for each in a:
        if each == b:
            count += 1
    return count

def indexOf(a, b, /):
    index = 0
    for each in a:
        if each == b:
            return index
        index += 1
    raise ValueError("sequence.index(x): x not in sequence")
${functions("a", ONE)}${functions("a, b", TWO)}${functions(
  "a, b",
  Object.fromEntries(Object.entries(ARITHMETIC).map(([name, operator]) => [name, `a ${operator} b`])),
)}${Object.entries(ARITHMETIC).map(inPlace).join("")}`;
