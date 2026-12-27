// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10033) The texts that declare the built-ins, which js2 brings itself (`frontend/typescript-syntax/library.js`): of
 * ECMAScript, and of the host that a program has.
 */
import { DECORATORS, DOM, ECMASCRIPT, LEGACY_DECORATORS } from "../frontend/typescript-syntax/library.js";
import { CONSOLE_METHODS } from "../shared/contracts/console-output.js";
import { lazily } from "../shared/lazily.js";
import type { ts } from "../ts-api.js";
import { nodePartOf } from "./node-library.js";

/** The library of a web page. */
export const DOM_LIB_NAME = "lib.d.ts";
/** (#2528) That of Node: a web page's `window.stop` is an unknown name there. */
export const DOM_FREE_LIB_NAME = "lib.no-dom.d.ts";
/** (#8467) That of a standalone realm, whose one host object is `console` (`native-realm-catalog.ts`). */
export const HOSTLESS_LIB_NAME = "lib.no-host.d.ts";

const REALM_CONSOLE = `interface Console {
${CONSOLE_METHODS.map((method) => `  ${method}(...data: any[]): void;`).join("\n")}
}
declare var console: Console;`;

/** The library as one file each, but for the decorators, to which ECMAScript's first lines refer. */
const LIBRARIES: ReadonlyMap<string, () => string> = new Map([
  [DOM_LIB_NAME, lazily(() => `${ECMASCRIPT}\n${DOM}`)],
  [DOM_FREE_LIB_NAME, lazily(() => `${ECMASCRIPT}\n${nodePartOf(DOM)}`)],
  [HOSTLESS_LIB_NAME, lazily(() => `${ECMASCRIPT}\n${REALM_CONSOLE}`)],
  ["lib.decorators.d.ts", () => DECORATORS],
  ["lib.decorators.legacy.d.ts", () => LEGACY_DECORATORS],
]);

/** The text of the library `name`; undefined for a file of TypeScript's that repeats a part of these, or that js2 lacks. */
export const getLibSource = (name: string): string | undefined => LIBRARIES.get(name)?.();

export const isKnownLibName = (name: string): boolean => LIBRARIES.has(name);

/** (#9168, #9177) Whether a declaration stands in the web page's part of the default library, which is its end. */
export function isDomDeclaration(declaration: ts.Node): boolean {
  const { fileName, text } = declaration.getSourceFile();
  return fileName.replace(/^.*\//, "") === DOM_LIB_NAME && declaration.pos >= text.length - DOM.length;
}
