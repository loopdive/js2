// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11058) A program can copy a whole module of Node, of which js2 leaves out what the program does not name. Only the
// use of what is left out fails.
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const PROGRAM = `
import fs from "node:fs";
import util from "node:util";
const copyOf = (real: any) => ({ ...real });
const files = copyOf(fs);
files.writeFileSync("/a", "text");
console.log(files.readFileSync("/a", "utf8"), files !== fs);
console.log(Object.keys(copyOf(util)).length === Object.keys(util).length);
const nameless = ["Utf8", "Stream"].join("");
try {
  new files[nameless]();
} catch (error: any) {
  console.log(error.message);
}
`;

it("copies modules with members that load others", async () => {
  const { printed, errors } = await runOnIrPath(PROGRAM, { target: "standalone", platform: "node", privateFs: true });
  expect(errors).toEqual([]);
  expect(printed.trim().split("\n")).toEqual([
    "text true",
    "true",
    "js2 does not provide the module 'internal/streams/fast-utf8-stream'",
  ]);
}, 600_000);
