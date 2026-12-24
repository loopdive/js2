// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** `name`, or the first longer one that no function of `names` has; it is taken from here on. */
export function freeName(names: Set<string>, name: string): string {
  while (names.has(name)) name += "_";
  names.add(name);
  return name;
}
