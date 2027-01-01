// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10887) Whether a program needs the `navigator` of Node's library. One that only looks for a browser does not. */
import type { NodeImport } from "./module-files.js";
import { NAVIGATOR } from "./module-names.js";
import { globalsAsNeeded, needsClass, needsObject } from "./needed-globals.js";

/** What Node's has. `gpu` is js2's own (`ir-option/webgpu-program.ts`). */
const MEMBERS: ReadonlySet<string> = new Set(
  "hardwareConcurrency language languages locks platform userAgent".split(" "),
);
const MEMBER_READ = new RegExp(String.raw`\.\s*(?:${[...MEMBERS].join("|")})\b`);
const WEBGPU = /\.\s*gpu\b/;
const CLASSES: ReadonlySet<string> = new Set(["Navigator"]);

/** `imports` without the global `navigator` and its class where the program reads nothing that they have. */
export const withNavigatorAsNeeded = <Import extends NodeImport>(
  imports: readonly Import[],
  texts: readonly string[],
): readonly Import[] => {
  const names = (member: RegExp) => texts.some((text) => member.test(text));
  return globalsAsNeeded(
    imports,
    NAVIGATOR,
    (globals) =>
      !names(WEBGPU) &&
      (globals.some((taking) => needsClass(taking, CLASSES)) ||
        needsObject("navigator", MEMBERS, globals, false, () => names(MEMBER_READ))),
  );
};
