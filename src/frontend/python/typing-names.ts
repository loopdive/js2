// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that an import gives to types: those of `typing` and `collections.abc`, and the classes of `collections`. */

/** The classes for what a generator returns. */
export const ITERATORS: ReadonlySet<string> = new Set(["Iterator", "Iterable", "Generator"]);

/** What `typing` calls the types of Python, by its names. */
const OLD_NAMES: Readonly<Record<string, string>> = {
  List: "list",
  Dict: "dict",
  Set: "set",
  FrozenSet: "frozenset",
  Tuple: "tuple",
  Deque: "deque",
  DefaultDict: "defaultdict",
  Counter: "Counter",
};

/** The classes that `collections` has here. */
const CLASSES: ReadonlySet<string> = new Set(["deque", "defaultdict", "Counter"]);

/** The types of modules that have nothing else. */
const OFFERED: Readonly<Record<string, ReadonlySet<string>>> = {
  typing: new Set([...ITERATORS, ...Object.keys(OLD_NAMES), "Any", "Optional", "Union"]),
  "collections.abc": ITERATORS,
};

/** The modules whose names stand for types alone. */
export const TYPING: ReadonlySet<string> = new Set(Object.keys(OFFERED));

/** Whether `module` has the type `name`. */
export const offersType = (module: string, name: string): boolean =>
  TYPING.has(module) ? OFFERED[module]!.has(name) : module === "collections" && CLASSES.has(name);

/** Whether `name` in front of `[` means nothing without an import. */
export const isImported = (name: string): boolean =>
  CLASSES.has(name) || Object.values(OFFERED).some((names) => names.has(name));

/** The name that Python itself has for the type `name`, if there is one. */
export const ownName = (name: string): string => (Object.hasOwn(OLD_NAMES, name) ? OLD_NAMES[name]! : name);
