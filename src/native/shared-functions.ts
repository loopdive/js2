// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10145) Tests on one compiled library have the same functions but for a few. clang builds all functions of the first
// such program into an object on disk. A later program is linked with it, and clang builds only the functions whose
// text differs: they replace those of the object, which are weak.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { declareFunction, declareVariable, defineFunction, defineVariable } from "./llvm-definitions.js";
import type { LlvmFunction } from "./llvm-definitions.js";
import { type TranslatedModule, wholeModule } from "./module-to-llvm.js";

/** Where the object lies, and for which programs. */
export interface SharedPlace {
  readonly folder: string;
  /** How much text the functions of a program have at least. Building less than this takes clang no time to speak of. */
  readonly least: number;
}

interface SharedFunctions {
  readonly object: string;
  /** The types that the texts name. */
  readonly frame: string;
  /** What tells the text of a function, by its head. */
  readonly texts: Readonly<Record<string, string>>;
}

interface NativeParts {
  /** The LLVM module that is the program's own. */
  readonly text: string;
  /** What clang needs besides it. */
  readonly linked: readonly string[];
}

const textLength = (functions: readonly LlvmFunction[]): number =>
  functions.reduce((sum, { body }) => sum + body.length, 0);
const digest = ({ body }: LlvmFunction): string => createHash("sha1").update(body).digest("base64");

/** `program` without the functions that lie in the object. `compile` makes an object of an LLVM module. */
export function withSharedFunctions(
  program: TranslatedModule,
  { folder, least }: SharedPlace,
  compile: (text: string, object: string) => void,
): NativeParts {
  const { functions, variables, start, frame } = program;
  const size = textLength(functions);
  // Apple's linker wants every name defined, also those of functions that it leaves out.
  if (size < least || process.platform === "darwin") return { text: wholeModule(program), linked: [] };
  const texts = Object.fromEntries(functions.map((fn) => [fn.head, digest(fn)]));
  const differing = (shared: SharedFunctions): LlvmFunction[] =>
    functions.filter(({ head }) => shared.texts[head] !== texts[head]);
  let shared = readShared(folder);
  if (shared?.frame !== frame([]) || textLength(differing(shared)) > size / 2) {
    const text = frame([
      ...variables.map(declareVariable),
      ...functions.map((fn) => defineFunction(fn, "weak hidden")),
    ]);
    shared = writeShared(folder, { frame: frame([]), texts }, (object) => compile(text, object));
  }
  const own = new Set(differing(shared));
  return {
    text: frame([
      ...variables.map((variable) => defineVariable(variable, "hidden")),
      ...functions.map((fn) => (own.has(fn) ? defineFunction(fn, "hidden") : declareFunction(fn))),
      ...start,
    ]),
    // A function that this program does not have may name a variable that it does not have either.
    linked: [shared.object, "-Wl,--gc-sections"],
  };
}

const listIn = (folder: string): string => join(folder, "functions.json");

function readShared(folder: string): SharedFunctions | undefined {
  const list = listIn(folder);
  if (!existsSync(list)) return undefined;
  const shared = JSON.parse(readFileSync(list, "utf8")) as SharedFunctions;
  return existsSync(shared.object) ? shared : undefined;
}

/** Processes that build at once each have an object of their own. The last one is what later programs find. */
function writeShared(
  folder: string,
  known: Omit<SharedFunctions, "object">,
  build: (object: string) => void,
): SharedFunctions {
  mkdirSync(folder, { recursive: true });
  const own = mkdtempSync(join(folder, "functions-"));
  const shared: SharedFunctions = { object: join(own, "functions.o"), ...known };
  build(shared.object);
  writeFileSync(join(own, "list.json"), JSON.stringify(shared));
  renameSync(join(own, "list.json"), listIn(folder));
  return shared;
}
