// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The arguments have already been evaluated in source order. */
export function numberCallError(name: "int" | "float", count: number, keywords: readonly string[]): string | undefined {
  if (name === "float") {
    if (keywords.length) return "float() takes no keyword arguments";
    if (count > 1) return `float expected at most 1 argument, got ${count}`;
  } else {
    if (!keywords.length && count > 2) return `int expected at most 2 arguments, got ${count}`;
    const total = count + keywords.length;
    if (total > 2) return `int() takes at most 2 arguments (${total} given)`;
    const wrong = keywords.find((key) => key !== "base");
    if (wrong !== undefined) return `int() got an unexpected keyword argument '${wrong}'`;
    if (keywords.length && !count) return "int() missing string argument";
  }
  return undefined;
}

/** Python checks the result after calling the method, even if its annotation is wrong. */
export const NUMBER_METHODS: ReadonlyMap<string, "int" | "float"> = new Map([
  ["__index__", "int"],
  ["__int__", "int"],
  ["__float__", "float"],
]);

export function numberResultError(method: string, owner: string, actual: string): string {
  const name = method === "__float__" ? owner + "." + method : method;
  return `${name} returned non-${NUMBER_METHODS.get(method)} (type ${actual})`;
}
