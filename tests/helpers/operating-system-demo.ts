// #10099 — builds and runs programs of the website's page /demos/operating-system/ without a browser.
import { setImmediate } from "node:timers/promises";

import { compileSources } from "../../website/demos/operating-system/compile.js";
import type { Build } from "../../website/demos/operating-system/instance.js";
import {
  type Files,
  moduleSources,
  programSources,
  type Sources,
  unitsOf,
} from "../../website/demos/operating-system/linker.js";
import type { Grants } from "../../website/demos/operating-system/permissions.js";
import { Process, type Report } from "../../website/demos/operating-system/process.js";

/** Compiling holds the event loop for seconds, and Vitest gives up on a test that never lets go of it. */
async function moduleOf(sources: Sources, isOptimized: boolean): Promise<WebAssembly.Module> {
  await setImmediate();
  return new WebAssembly.Module(await compileSources(sources, isOptimized));
}

export async function linked(files: Files, root: string): Promise<Build> {
  const parts = [];
  for (const unit of unitsOf(files, root))
    parts.push({
      module: await moduleOf(moduleSources(unit), false),
      paths: [unit.path],
    });
  return parts;
}

export async function joined(files: Files, root: string): Promise<Build> {
  const units = unitsOf(files, root);
  const module = await moduleOf(programSources(units), true);
  return [{ module, paths: units.map(({ path }) => path) }];
}

export interface Run {
  files?: Files;
  grants?: Grants;
  args?: string[];
  input?: string;
}

export function reportsOf(start: Build, { files = {}, grants = {}, args = [], input = "" }: Run): Report[] {
  const reports: Report[] = [];
  new Process((report) => reports.push(report)).follow({ start, files, grants, args, input, isWindow: false });
  return reports;
}

export const answerOf = (reports: readonly Report[]): string | undefined =>
  reports.flatMap((report) => ("answer" in report ? [report.answer] : "error" in report ? [report.error] : [])).at(-1);
