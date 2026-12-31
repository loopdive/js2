// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** The buffer boundaries of `u` and `v` mode, by the assertion of the same grammar that every host knows. */
const HOST_ASSERTIONS: Readonly<Record<string, string>> = { A: "^", z: "$", Z: "$" };

/** Whether `letter` after a `\` is a buffer boundary in `u` and `v` mode: `\A`, `\z`, `\Z`. */
export const isBufferBoundary = (letter: string): boolean => Object.hasOwn(HOST_ASSERTIONS, letter);

/**
 * A pattern that the RegExp constructor of the Node that compiles accepts exactly when `pattern` is one of the
 * language: Node does not know the buffer boundaries, which stand where `^` and `$` do. In a class they stay the error
 * that they are.
 */
export function hostRegExpPattern(pattern: string, flags: string): string {
  if (!/[uv]/.test(flags)) return pattern;
  let depth = 0;
  return pattern.replace(/\\[\s\S]|[[\]]/g, (token) => {
    if (token === "[") depth = flags.includes("v") ? depth + 1 : 1;
    else if (token === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0) return HOST_ASSERTIONS[token[1]!] ?? token;
    return token;
  });
}
