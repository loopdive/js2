// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10856) Whether a program needs the `performance` of Node's library in place of js2's own, which is a clock alone. */
import { PERF_HOOKS, PERFORMANCE_CLASSES } from "../../shared/contracts/performance-names.js";
import type { NodeImport } from "./module-files.js";
import { globalsAsNeeded, needsClass, needsObject } from "./needed-globals.js";

const ENTRIES = ["clearMarks", "clearMeasures", "getEntries", "getEntriesByName", "getEntriesByType"];
/** What js2's own lacks. */
const FURTHER: ReadonlySet<string> = new Set([
  ...ENTRIES,
  ..."clearResourceTimings mark markResourceTiming measure setResourceTimingBufferSize".split(" "),
  ..."eventLoopUtilization nodeTiming onresourcetimingbufferfull timerify toJSON".split(" "),
  ..."addEventListener dispatchEvent removeEventListener".split(" "),
]);
/** Calls on any object that say enough where the program hands its clock on, as `const perf = globalThis.performance`. */
const FURTHER_CALL = new RegExp(
  String.raw`\.\s*(?:${ENTRIES.join("|")}|mark|measure|eventLoopUtilization|timerify)\s*\(`,
);
const CLASSES: ReadonlySet<string> = new Set(PERFORMANCE_CLASSES);

/** `imports` without the global `performance` and its classes where js2's own clock is enough for all files. */
export const withPerformanceAsNeeded = <Import extends NodeImport>(
  imports: readonly Import[],
  texts: readonly string[],
): readonly Import[] =>
  globalsAsNeeded(
    imports,
    PERF_HOOKS,
    (globals, isImported) =>
      globals.some((taking) => needsClass(taking, CLASSES)) ||
      needsObject("performance", FURTHER, globals, isImported, () => texts.some((text) => FURTHER_CALL.test(text))),
  );
