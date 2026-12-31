// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10549) In a budgeted profile build, keep very large functions separate so
// clang can reuse their object files and train the rest of the program.
import { commandModules, renderPart } from "./command-modules.js";
import { commandSources } from "./command-sources.js";
import {
  type LlvmFunction,
  declareFunction,
  declareVariable,
  defineFunction,
  defineVariable,
} from "./llvm-definitions.js";
import type { TranslatedModule } from "./module-to-llvm.js";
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
  weights?: readonly NativeCallWeight[],
): Record<string, string> {
  const { functions, variables, start, frame } = program;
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
    if (lengthHere + definition.length > UNIT) flush();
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

export function programFiles(
  module: TranslatedModule,
  layout: "whole" | "incremental",
  maxBody?: number,
  weights?: readonly NativeCallWeight[],
): Record<string, string> {
  if (maxBody !== undefined && module.functions.some((fn) => fn.body.length > maxBody))
    return programUnits(module, maxBody, weights);
  const parts = commandModules(module, undefined, layout);
  if (!parts.length) return commandSources(module);
  return Object.fromEntries(parts.map((text, i) => [i ? `program-${i}.ll` : "program.ll", text]));
}
