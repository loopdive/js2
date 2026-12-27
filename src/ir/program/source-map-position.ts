// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Where each line of a source text begins, as TypeScript counts lines. */
export function lineStarts(original: string): number[] {
  const starts = [0];
  for (let i = 0; i < original.length; i++) {
    const code = original.charCodeAt(i);
    if (code === 13) {
      if (original.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (code === 10 || code === 0x2028 || code === 0x2029) starts.push(i + 1);
  }
  return starts;
}
