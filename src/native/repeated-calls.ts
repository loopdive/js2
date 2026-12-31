// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10665) Bound duplication in a single large caller after choosing LLVM
// partitions. Smaller callers can still inline the same helper.
const LARGE_CALLER = 1024 * 1024;
const COPIES = 4096;
const large = (text: string) => text.length >= LARGE_CALLER && text.startsWith("define hidden ");

// Only the emitter's ordinary direct calls. Leave tail transfers, indirect
// calls and calls with explicit attributes alone, including alwaysinline.
const direct = /^ {2}(?:%[\w.$-]+ = )?call (?:fast|tail)cc [^@\n]*(@[\w.$-]+)\([^\n()]*\)$/gm;

function boundCopies(caller: string, nested: ReadonlySet<string>): string {
  const counts = new Map<string, number>();
  const repeated = new Set<string>();
  for (const match of caller.matchAll(direct)) {
    const name = match[1]!;
    if (!nested.has(name)) continue;
    const count = (counts.get(name) ?? 0) + 1;
    counts.set(name, count);
    if (count === COPIES) repeated.add(name);
  }
  return repeated.size
    ? caller.replace(direct, (call, name) => (repeated.has(name) ? call + " noinline" : call))
    : caller;
}

export function unitText(definitions: readonly string[]): string {
  if (!definitions.some(large)) return definitions.join("\n");
  // Only a locally defined non-leaf can duplicate another layer of calls.
  const nested = new Set<string>();
  for (const text of definitions) {
    const name = /^define hidden [^@\n]*(@[\w.$-]+)\(/.exec(text)?.[1];
    if (name && text.includes(" call ")) nested.add(name);
  }
  return definitions.map((text) => (large(text) ? boundCopies(text, nested) : text)).join("\n");
}
