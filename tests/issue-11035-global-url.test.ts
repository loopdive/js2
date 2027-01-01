// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11035: the global `URL` and `URLSearchParams` are those of `node:url`, as in Node. */
import { expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const PROGRAM = `
import { fileURLToPath, pathToFileURL, URL as Own, URLSearchParams as OwnParams } from "node:url";
const typeOf = (body: unknown) => new Response(body as any).headers.get("content-type");
const toPath = (path: any) => (path instanceof URL ? fileURLToPath(path) : path);
console.log(toPath(pathToFileURL("/a b/c")), toPath(new URL("file:///d")), toPath("e"));
console.log(URL === Own, URLSearchParams === OwnParams, globalThis.URL === Own);
console.log(new Own("https://a.example/?b=c").searchParams instanceof URLSearchParams);
console.log(typeOf(new URLSearchParams("a=1")), typeOf(String(new URLSearchParams("a=1"))));
`;

const FORM_AND_TEXT = "application/x-www-form-urlencoded;charset=UTF-8 text/plain;charset=UTF-8";

it("gives one class to a program that imports the module", { timeout: 300_000 }, async () => {
  const { printed, errors } = await runOnIrPath(PROGRAM, { target: "standalone", platform: "node" });
  expect(errors).toEqual([]);
  expect(printed.trim().split("\n")).toEqual(["/a b/c /d e", "true true true", "true", FORM_AND_TEXT]);
});

it("keeps the smaller class of js2 for a program without the module", () => {
  const filesOf = (text: string) => joinNodeModules({ files: { "a.js": text } }, { isForNode: true }).files;
  expect(LIBRARY_FILE in filesOf('new URL("a:b").href; new globalThis.URLSearchParams();')).toBe(false);
  expect(LIBRARY_FILE in filesOf('import { format } from "url"; format(new URL("a:b"));')).toBe(true);
  expect(LIBRARY_FILE in filesOf('new URLPattern({ pathname: "/a" }).test(new URL("a:b"));')).toBe(true);
});
