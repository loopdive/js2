// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The source preludes of a single-file compile, in the order in which each may use the ones before it. */
import { applyConsolePrelude } from "../console-prelude.js";
import { applyIntlListFormatPrelude, applyIntlListFormatPreludeToFiles } from "../intl-listformat-prelude.js";
import { injectIteratorStaticsPrelude } from "../iterator-statics-prelude.js";
import type { PositionMap } from "../position-map.js";
import { injectProcessStdinPrelude } from "../process-stdin-prelude.js";
import { type PreludeResult, withoutPrelude } from "../source-prelude.js";
import type { CompileTargetProfile } from "../target-profile.js";
import { applyTimersPrelude } from "../timers-prelude.js";

export interface PreludedSource {
  readonly source: string;
  /** From `source` to the text before any prelude. */
  readonly positionMap: PositionMap;
  /** Whether a prelude holds TypeScript syntax, which a `.js` file's own grammar rejects. */
  readonly requiresTsGrammar: boolean;
}

/** Each file of a program by its name, with the preludes that a program of several files has. */
export function applySourcePreludesToFiles(
  profile: CompileTargetProfile,
  files: Record<string, string>,
  printsObjects: boolean,
): Record<string, string> {
  const listFormat = applyIntlListFormatPreludeToFiles(profile, files); // #6839
  const timers = profile.target === "wasi" ? applyToFiles(listFormat, applyTimersPrelude) : listFormat; // #8917
  return printsObjects ? applyToFiles(timers, applyConsolePrelude) : timers; // #7172
}

const applyToFiles = (
  files: Record<string, string>,
  apply: (source: string, fileName: string) => PreludeResult,
): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([name, source]) => [name, apply(source, name).source]));

/** Each prelude leaves a program that does not name what it serves as it is. */
export function applySourcePreludes(
  profile: CompileTargetProfile,
  source: string,
  options: { readonly fileName?: string; readonly allowJs?: boolean },
  printsObjects: boolean,
): PreludedSource {
  // #2632 — `process.stdin` as a Node `Readable` over the fd0 reactor.
  const stdin = profile.target === "wasi" ? injectProcessStdinPrelude(source) : withoutPrelude(source);
  // #3146 — `Iterator.zip` / `zipKeyed` / `concat` / `from`; a JS host has its own.
  const isHostFree = profile.environment === "none" || profile.environment === "wasi";
  const iterator = isHostFree ? injectIteratorStaticsPrelude(stdin.source) : withoutPrelude(stdin.source);
  // #6839 — `Intl.ListFormat`.
  const listFormat = applyIntlListFormatPrelude(profile, iterator.source, options);
  const fileName = options.fileName ?? (options.allowJs === true ? "input.js" : "input.ts");
  // #8917 — `setTimeout(resolve, ms, value)`.
  const timers =
    profile.target === "wasi" ? applyTimersPrelude(listFormat.source, fileName) : withoutPrelude(listFormat.source);
  // #7172 — once the first analysis has found that the program may print an object.
  const printing = printsObjects ? applyConsolePrelude(timers.source, fileName) : withoutPrelude(timers.source);
  return {
    source: printing.source,
    positionMap: printing.positionMap
      .compose(timers.positionMap)
      .compose(listFormat.positionMap)
      .compose(iterator.positionMap)
      .compose(stdin.positionMap),
    requiresTsGrammar: stdin.injected || iterator.injected,
  };
}
