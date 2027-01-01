// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Independent LLVM inputs for a command. Choose the same boundaries on a clean build and after an edit.
import {
  canImportBody,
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
// Include short record initializers with their address calculations and store metadata.
export const SHORT_BODY = 3_500;

/** (#10862) How a program and the library that it is linked with share the functions of one module. */
export interface Division {
  /** Whether this module defines the variables of both. */
  readonly hasVariables: boolean;
  /** Whether this module defines `fn`. */
  has(fn: LlvmFunction): boolean;
  /** How it does, if the other one names it too. */
  linkage(fn: LlvmFunction): "hidden" | "weak hidden" | undefined;
  /** The form of `fn` that callers may copy, if it is known and final. */
  copyOf(fn: LlvmFunction): LlvmFunction | undefined;
}

const UNDIVIDED: Division = {
  hasVariables: true,
  has: () => true,
  linkage: () => undefined,
  copyOf: (fn) => fn,
};

interface Part {
  readonly file: string;
  readonly own: Set<LlvmFunction>;
  /** Each reference needs a declaration or the short body visited for its dependencies. */
  readonly uses: Map<string, LlvmFunction | undefined>;
}

const part = (file: string, ...own: LlvmFunction[]): Part => ({ file, own: new Set(own), uses: new Map() });

/**
 * A change deep in the module graph can affect only the inlined code at the entry. Keep it
 * separate. In large programs keep nearby functions together, independently of the job count.
 */
function partition({ functions, commandStart }: TranslatedModule, { has }: Division): Part[] {
  const own = functions.filter(has);
  const start = commandStart === undefined ? undefined : functions[commandStart];
  const entry = start && has(start) ? start : undefined;
  const size = own.reduce((sum, fn) => sum + fn.body.length, 0) - (entry?.body.length ?? 0);
  const split = entry && size >= MIN_OTHER_CODE ? entry : undefined;
  const limit = size >= MIN_PARTITIONED_CODE ? Math.max(PART_BYTES, size / MAX_PARTS) : Infinity;
  const parts = [part("program.ll")];
  let bytes = 0;
  for (const fn of own) {
    if (fn === split) continue;
    if (bytes >= limit) {
      parts.push(part(`code-${parts.length}.ll`));
      bytes = 0;
    }
    parts.at(-1)!.own.add(fn);
    bytes += fn.body.length;
  }
  if (split) parts.push(part("entry.ll", split));
  return parts;
}

/** The emitter only makes simple LLVM identifiers, as in libraryFor. */
const nameOf = (fn: LlvmFunction) => /@[\w.]+/.exec(fn.head)![0];

/**
 * Give clang the bodies of short callees too. Follow their dependencies through cycles, keeping
 * one definition of each symbol for the linker, including functions whose address a table holds.
 */
function references(program: TranslatedModule, parts: readonly Part[], division: Division) {
  const shared = new Set<string>();
  const names = parts.length > 1 || division !== UNDIVIDED ? program.functions.map(nameOf) : [];
  if (!names.length) return { shared, names };
  // Copying the entry into its wrapper would invalidate both objects on every edit.
  const entry = program.commandStart === undefined ? undefined : program.functions[program.commandStart];
  const named = new Map(names.map((name, i) => [name, program.functions[i]!]));
  for (const current of parts) {
    const { uses, own } = current;
    const visit = (text: string) => {
      for (const [name] of text.matchAll(/@[\w.]+/g)) {
        const fn = named.get(name);
        if (uses.has(name) || (fn && own.has(fn))) continue;
        const copy = fn && fn !== entry ? division.copyOf(fn) : undefined;
        uses.set(name, copy && canImportBody(copy, SHORT_BODY) ? copy : undefined);
        // Variables live beside the wrappers and initializers in the first part.
        if (fn || current !== parts[0]) shared.add(name);
      }
    };
    if (current === parts[0]) {
      program.start.forEach(visit);
      for (const variable of program.variables) if (!variable.name.startsWith("@data")) visit(variable.value);
    }
    for (const fn of own) visit(fn.body);
    // Map iteration includes dependencies added by each imported body.
    for (const fn of uses.values()) if (fn) visit(fn.body);
  }
  return { shared, names };
}

export function commandSources(
  program: TranslatedModule,
  division = UNDIVIDED,
): Record<string, string> & { "program.ll": string } {
  const { functions, variables, start, frame } = program;
  const parts = partition(program, division);
  const { shared, names } = references(program, parts, division);
  const data: string[] = [];
  const definitions: string[] = [];
  for (const variable of division.hasVariables ? variables : []) {
    if (variable.kind === "constant" && variable.name.startsWith("@data")) {
      data.push(defineVariable(variable, "hidden"));
      definitions.push(declareVariable(variable));
      continue;
    }
    // Constant reads are folded into their users. An unused definition in program.ll
    // would invalidate the main object even when only the separate entry changed.
    const external = division !== UNDIVIDED || shared.has(variable.name);
    if (parts.length > 1 && variable.kind === "constant" && !external && !parts[0]!.uses.has(variable.name)) continue;
    definitions.push(defineVariable(variable, external ? "hidden" : "internal"));
  }
  const render = (current: Part) => {
    const main = current === parts[0];
    const lines =
      main && division.hasVariables
        ? [...definitions]
        : variables.filter((v) => current.uses.has(v.name)).map(declareVariable);
    for (const [index, fn] of functions.entries()) {
      const name = names[index] ?? "";
      if (current.own.has(fn))
        lines.push(defineFunction(fn, division.linkage(fn) ?? (shared.has(name) ? "hidden" : "internal")));
      else if (current.uses.has(name)) {
        const copy = current.uses.get(name);
        lines.push(copy ? defineFunction(copy, "available_externally hidden") : declareFunction(fn));
      }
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
