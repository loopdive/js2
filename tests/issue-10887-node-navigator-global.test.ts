// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10887: the global `navigator` and its class, as in Node. */
import { expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

// The version, the system and its processors are those of the host that runs Node, and js2's own in a command.
const PROGRAM = `
const say = (...parts) => console.log(parts.map(String).join(" "));
const nameOf = (run) => { try { return run(); } catch (error) { return error.name; } };
say(typeof navigator, navigator instanceof Navigator, globalThis.navigator === navigator);
say(/^Node\\.js\\/\\d+$/.test(navigator.userAgent), navigator.platform.length > 0, navigator.hardwareConcurrency > 0);
say(navigator.language, navigator.languages.join(), Object.isFrozen(navigator.languages), navigator.product, "gpu" in navigator);
say(nameOf(() => new Navigator()), nameOf(() => Navigator.prototype.userAgent), Object.keys(Navigator.prototype).join());
`;

it("answers as Node does", { timeout: 300_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(wasi.lines).toEqual(node.lines);
  expect(wasi.errors).toBe("");
});

const isNodes = (text: string): boolean =>
  LIBRARY_FILE in joinNodeModules({ files: { "a.js": text } }, { provided: () => undefined }).files;

it.each([
  "navigator.userAgent;",
  'if (typeof navigator === "object") globalThis.navigator.hardwareConcurrency;',
  "const { platform } = navigator;",
  "const nav = globalThis.navigator; nav.language;",
  "x instanceof Navigator;",
])("takes Node's for %s", (text) => expect(isNodes(text)).toBe(true));

it.each([
  'typeof navigator !== "undefined" && navigator.product === "ReactNative";',
  "const gpu = navigator.gpu; navigator.userAgent;",
  'globalThis.navigator = { userAgent: "x" }; navigator.userAgent;',
  'const navigator = { userAgent: "x" }; navigator.userAgent;',
])("leaves %s alone", (text) => expect(isNodes(text)).toBe(false));
