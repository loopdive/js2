// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10033) The `typescript` package, an optional one: it is loaded when its checker or its emitter is asked, and its
 * trees are those of js2's copy of its parser, so both must number kinds and flags alike, as patches of a version do.
 */
import type typescript from "typescript";
import { versionMajorMinor } from "./typescript-syntax/syntax.js";

type Package = typeof typescript;

let loaded: Package | undefined;

const lacksPackage = (found: string, cause?: unknown): Error =>
  new Error(
    `Checking types needs the package "typescript" in version ${versionMajorMinor}${found}. Install it: npm install --save-dev typescript@${versionMajorMinor}`,
    { cause },
  );

function accepted(made: Package): Package {
  if (made.versionMajorMinor !== versionMajorMinor) throw lacksPackage(`, but finds ${made.versionMajorMinor}`);
  return made;
}

/** Loads the package, also where only an import can, as in a web page. */
export async function loadTypescriptPackage(): Promise<void> {
  if (loaded) return;
  const made = await import("typescript")
    .then((module) => module.default)
    .catch((error: unknown) => {
      throw lacksPackage("", error);
    });
  loaded = accepted(made);
}

function required(): Package {
  try {
    // A web page has neither, and loads the package before.
    const { createRequire } = process.getBuiltinModule("node:module");
    return createRequire(import.meta.url)("typescript") as Package;
  } catch (error) {
    throw lacksPackage("", error);
  }
}

type FunctionName = {
  [Key in keyof Package]: Package[Key] extends (...args: never[]) => unknown ? Key : never;
}[keyof Package];

/** The function `name` of the package, which its first call loads. */
export const ofPackage = <Name extends FunctionName>(name: Name): Package[Name] =>
  ((...args: never[]) =>
    ((loaded ??= accepted(required()))[name] as (...args: never[]) => unknown)(...args)) as Package[Name];
