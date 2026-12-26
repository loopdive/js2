// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the test262 files of a Temporal type in node, with the linked library as the global `Temporal`. It checks the
// library's source, not the compiler: nothing is compiled. It takes seconds, so every change of a shared module can
// afford it.
import { readFileSync, readdirSync } from "node:fs";
import { createContext, Script } from "node:vm";
import { frontmatterList } from "../../scripts/test262-frontmatter.mjs";
import { assembleOriginalHarness } from "../test262-original-harness.js";
import { linkedTemporalLibrary } from "./temporal-library.js";

const ROOT = new URL("../../test262/test/", import.meta.url);

/** The harness and the body of `source`, once for each mode that the file asks for. */
function variants(source: string): string[] {
  const yaml = source.slice(source.indexOf("/*---"), source.indexOf("---*/"));
  const meta = { flags: frontmatterList(yaml, "flags"), includes: frontmatterList(yaml, "includes") };
  const { primary, strictRerun } = assembleOriginalHarness(source, meta);
  return strictRerun === undefined ? [primary.source] : [primary.source, strictRerun.source];
}

/** The files that fail below `directory`, by path, each with its error. `library` runs first in the realm of each. */
export function failingFiles(
  library: string,
  directory: URL,
  { recursive } = { recursive: true },
): { count: number; failures: Record<string, string> } {
  const script = new Script(`(() => { "use strict"; ${library} })()`);
  const files = (readdirSync(directory, { recursive }) as string[]).filter((path) => path.endsWith(".js")).sort();
  const failures: Record<string, string> = {};
  for (const file of files) {
    for (const source of variants(readFileSync(new URL(file, directory), "utf8"))) {
      const realm = createContext({});
      try {
        script.runInContext(realm);
        new Script(source).runInContext(realm);
      } catch (error) {
        failures[file] = String((error as Error).message);
      }
    }
  }
  return { count: files.length, failures };
}

/** The files that fail in the directory of `type` with the Temporal library. The calendars and time zones are in `intl402`. */
export function failingTemporalFiles(
  type: string,
  options = { recursive: true },
  suite: "built-ins" | "intl402" = "built-ins",
) {
  const library = `${linkedTemporalLibrary()}
    Object.defineProperty(globalThis, "Temporal", { value: Temporal, writable: true, configurable: true });`;
  return failingFiles(library, new URL(`${suite}/Temporal/${type}/`, ROOT), options);
}
