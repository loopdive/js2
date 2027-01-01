// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10549) In a budgeted profile build, keep very large functions separate so
// clang can reuse their object files and train the rest of the program.
// (#10633) A program with more LLVM text than a JavaScript string holds takes the same units.
import { constants } from "node:buffer";
import { NativeBuildError } from "./clang.js";
import { commandSources } from "./command-sources.js";
import {
  type LlvmFunction,
  declareFunction,
  declareVariable,
  defineFunction,
  defineVariable,
} from "./llvm-definitions.js";
import { type TranslatedModule, wholeModule } from "./module-to-llvm.js";
import { type NativeCallWeight, trainedImports } from "./trained-imports.js";
import { importedBodies } from "./unit-imports.js";

// Leave space for the common frame, cross-unit declarations and LLVM syntax.
const UNIT = 64 * 1024 * 1024;

function imports({ functions, variables }: TranslatedModule, maxBody: number) {
  const declarations = new Map<string, string>();
  const small = new Map<string, LlvmFunction>();
  const names = functions.map((fn) => {
    const name = fn.head.slice(fn.head.indexOf("@"), fn.head.indexOf("("));
    declarations.set(name, declareFunction(fn));
    if (fn.body.length <= Math.min(2048, maxBody) && !fn.head.includes("@fn__module_cold_chunk_")) small.set(name, fn);
    return name;
  });
  for (const v of variables) declarations.set(v.name, declareVariable(v));
  function external(uses: Map<string, number>, own: Set<string>, quick: boolean, tiny?: number) {
    // Don't specialize a cold unit or create executable copies just for data and address tables.
    const out =
      quick || own.size === 0 ? new Map<string, string>() : importedBodies(small, uses, own, declarations, tiny);
    for (const name of uses.keys()) {
      if (own.has(name) || out.has(name)) continue;
      const decl = declarations.get(name);
      if (decl) out.set(name, decl);
    }
    return out;
  }
  return { names, external, small, declarations };
}

function programUnits(
  program: TranslatedModule,
  maxBody: number,
  weights: readonly NativeCallWeight[] | undefined,
  mostText: number,
): Record<string, string> {
  const { functions, variables, start, frame } = program;
  const unit = Math.min(UNIT, mostText);
  const { names, external, small, declarations } = imports(program, maxBody);
  let trained = weights?.length ? trainedImports(weights, small, declarations) : undefined;
  const units: Record<string, string> = {};
  let index = 0;
  let lengthHere = 0;
  const definitions: string[] = [];
  const own = new Set<string>();
  const referenced = new Map<string, number>();
  function render(quick: boolean) {
    const base = external(referenced, own, quick);
    if (trained && !quick) {
      // Measured weights choose the sites of tiny bodies themselves, so they start without the free copies.
      const proposed = trained(external(referenced, own, quick, 0), own, referenced, definitions);
      if (proposed) {
        try {
          return frame(proposed);
        } catch (error) {
          // A frame can add helpers that depend on the imported instructions.
          if (!(error instanceof RangeError) || error.message !== "Invalid string length") throw error;
        }
      }
    }
    return renderPart(frame, [...base.values(), ...definitions]);
  }
  function flush(quick = false) {
    if (!definitions.length) return;
    units[quick ? "quick-" + index + ".ll" : index === 0 ? "program.ll" : "program-" + index + ".ll"] = render(quick);
    index++;
    lengthHere = 0;
    definitions.length = 0;
    own.clear();
    referenced.clear();
  }
  function add(name: string, definition: string, body: string) {
    if (lengthHere + definition.length > unit) flush();
    definitions.push(definition);
    own.add(name);
    lengthHere += definition.length + 1;
    references(body);
  }
  function references(body: string) {
    for (const match of body.matchAll(/@[\w.$-]+/g)) {
      const symbol = match[0];
      const direct = body[match.index + symbol.length] === "(";
      referenced.set(symbol, (referenced.get(symbol) ?? 0) + Number(direct));
    }
  }
  functions.forEach((f, i) => {
    const quick = f.body.length > maxBody;
    if (quick) flush();
    add(names[i], defineFunction(f, "hidden"), f.body);
    if (quick) flush(true);
  });
  flush();
  trained = undefined;
  // An LLVM alias must share its unit with the definition it names.
  // Keep the exception record with the C entry points, including @js2_thrown.
  for (const v of variables)
    if (v.name !== "@thrown") add(v.name, defineVariable(v, "hidden"), v.value.startsWith('c"') ? "" : v.value);
  flush();
  const thrown = variables.find((v) => v.name === "@thrown");
  if (thrown) add(thrown.name, defineVariable(thrown, "hidden"), thrown.value);
  for (const entry of start) {
    definitions.push(entry);
    references(entry);
  }
  flush();
  return units;
}

function renderPart(frame: TranslatedModule["frame"], lines: readonly string[]): string {
  try {
    return frame(lines);
  } catch (error) {
    // The frame also adds helpers selected by the instructions in this part.
    if (!(error instanceof RangeError) || error.message !== "Invalid string length") throw error;
    throw new NativeBuildError("an LLVM part with its required helpers exceeds the host string limit");
  }
}

/** About how long the definitions are, with linkage, attributes, alignment and punctuation. */
const textOf = ({ start, variables, functions }: TranslatedModule): number =>
  start.reduce((n, line) => n + line.length + 1, 0) +
  variables.reduce((n, v) => n + v.name.length + v.type.length + v.value.length + 64, 0) +
  functions.reduce((n, f) => n + f.head.length + f.body.length + 40, 0);

/** The LLVM files of `module`. More than `mostText` does not go into one: the frame and its helpers need room too. */
export function programFiles(
  module: TranslatedModule,
  layout: "whole" | "incremental",
  maxBody = Infinity,
  weights?: readonly NativeCallWeight[],
  mostText = constants.MAX_STRING_LENGTH / 2,
): Record<string, string> {
  if (module.functions.some((fn) => fn.body.length > maxBody) || textOf(module) > mostText)
    return programUnits(module, maxBody, weights, mostText);
  return layout === "whole" ? { "program.ll": wholeModule(module) } : commandSources(module);
}
