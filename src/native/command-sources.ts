// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Independent LLVM inputs for a command. Choose the same boundaries on a clean build and after an edit.
import {
  declareFunction,
  declareVariable,
  defineFunction,
  defineVariable,
  type LlvmFunction,
} from "./llvm-definitions.js";
import type { TranslatedModule } from "./module-to-llvm.js";

// A second clang invocation costs more than it saves on small programs.
const MIN_OTHER_CODE = 64_000;
const MIN_PARTITIONED_CODE = 1_000_000;
// Keep an edited function from sending a large group of unrelated bodies
// through clang again. Bound the number of inputs and their declarations.
const PART_BYTES = 175_000;
const MAX_PARTS = 16;
const INLINE_BYTES = 1_500;

interface Part {
  readonly file: string;
  readonly own: Set<LlvmFunction>;
  readonly uses: Set<string>;
}

const part = (file: string): Part => ({ file, own: new Set(), uses: new Set() });

/**
 * A change deep in the module graph can affect only the inlined code at the entry. Keep it
 * separate. In large programs keep nearby functions together, independently of the job count.
 */
function partition({ functions, commandStart }: TranslatedModule): Part[] {
  const entry = commandStart === undefined ? undefined : functions[commandStart];
  const size = functions.reduce((sum, fn) => sum + fn.body.length, 0) - (entry?.body.length ?? 0);
  const split = entry && size >= MIN_OTHER_CODE ? entry : undefined;
  const limit = size >= MIN_PARTITIONED_CODE ? Math.max(PART_BYTES, size / MAX_PARTS) : Infinity;
  const parts = [part("program.ll")];
  let bytes = 0;
  for (const fn of functions) {
    if (fn === split) continue;
    if (bytes >= limit) {
      parts.push(part(`code-${parts.length}.ll`));
      bytes = 0;
    }
    parts.at(-1)!.own.add(fn);
    bytes += fn.body.length;
  }
  if (split) {
    const startup = part("entry.ll");
    startup.own.add(split);
    parts.push(startup);
  }
  return parts;
}

/** The emitter only makes simple LLVM identifiers, as in libraryFor. */
const nameOf = (fn: LlvmFunction) => /@[\w.]+/.exec(fn.head)![0];

/** Copying _start back into its wrapper would invalidate both objects on every edit to the entry. */
const offersBody = (program: TranslatedModule, fn: LlvmFunction) =>
  fn.body.length <= INLINE_BYTES &&
  (program.commandStart === undefined || fn !== program.functions[program.commandStart]);

/**
 * Give clang the bodies of short callees too. Follow their dependencies through cycles, keeping
 * one definition of each symbol for the linker, including functions whose address a table holds.
 */
function references(program: TranslatedModule, parts: readonly Part[]) {
  const shared = new Set<string>();
  if (parts.length === 1) return shared;
  const named = new Map(program.functions.map((fn) => [nameOf(fn), fn]));
  for (const current of parts) {
    const { uses, own } = current;
    const visible = new Set(own);
    const visit = (text: string) => {
      for (const [name] of text.matchAll(/@[\w.]+/g)) {
        const fn = named.get(name);
        if (uses.has(name) || (fn && own.has(fn))) continue;
        uses.add(name);
        // Variables live beside the wrappers and initializers in the first part.
        if (fn || current !== parts[0]) shared.add(name);
        if (fn && offersBody(program, fn)) visible.add(fn);
      }
    };
    if (current === parts[0]) {
      program.start.forEach(visit);
      for (const variable of program.variables) if (!variable.name.startsWith("@data")) visit(variable.value);
    }
    for (const fn of visible) visit(fn.body);
  }
  return shared;
}

export function commandSources(program: TranslatedModule): Record<string, string> & { "program.ll": string } {
  const { functions, variables, start, frame } = program;
  const parts = partition(program);
  const shared = references(program, parts);
  const data: string[] = [];
  const definitions: string[] = [];
  for (const variable of variables) {
    if (variable.kind === "constant" && variable.name.startsWith("@data")) {
      data.push(defineVariable(variable, "hidden"));
      definitions.push(declareVariable(variable));
      continue;
    }
    // Constant reads are folded into their users. An unused definition in program.ll
    // would invalidate the main object even when only the separate entry changed.
    const external = shared.has(variable.name);
    if (parts.length > 1 && variable.kind === "constant" && !external && !parts[0]!.uses.has(variable.name)) continue;
    definitions.push(defineVariable(variable, external ? "hidden" : "internal"));
  }
  const names = parts.length > 1 ? functions.map(nameOf) : [];
  const render = (current: Part) => {
    const main = current === parts[0];
    const lines = main ? definitions : variables.filter((v) => current.uses.has(v.name)).map(declareVariable);
    for (const [index, fn] of functions.entries()) {
      const name = names[index] ?? "";
      if (current.own.has(fn)) lines.push(defineFunction(fn, shared.has(name) ? "hidden" : "internal"));
      else if (current.uses.has(name))
        lines.push(offersBody(program, fn) ? defineFunction(fn, "available_externally hidden") : declareFunction(fn));
    }
    if (main) lines.push(...start);
    return frame(lines);
  };
  return {
    "program.ll": render(parts[0]!),
    ...Object.fromEntries(parts.slice(1).map((current) => [current.file, render(current)])),
    ...(data.length ? { "data.ll": data.join("\n") } : {}),
  };
}
