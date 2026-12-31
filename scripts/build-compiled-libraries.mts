#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9580) Compile the libraries that ship with the command line into `dist/libraries`, after `pnpm run build` has made
 * the rest of `dist`. A library is only good for the compiler that made it, so nothing else may write them there.
 *
 * Usage: pnpm run build:compiled-libraries (Node's libraries, #9294 and #10012, take 6 to 7 minutes and up to 11 GB each of memory)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { shippedLibraryFile } from "../src/cli-library-store.js";
import { CONSOLE_IMAGE, INTL_IMAGE, WEB_IMAGE } from "../src/compiler/library-image.js";
import { NODE_COMMAND_LIBRARY, NODE_IMAGE, NODE_LIBRARY } from "../src/compiler/node-image.js";
import { nodeCommandImageText, nodeImageText } from "../src/compiler/node-image-text.js";
import { compileForStore, libraryQuestion } from "../src/ir-option/compiled-library-store.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const DIST = join(import.meta.dirname, "../dist");

setPreparedValidation(false);
const { holds } = NODE_IMAGE;
const forCommands = { isForCommands: true };
const webForCommands = { ...WEB_IMAGE, ...forCommands, besideLinear: true };
for (const [name, question, source] of [
  ["console", CONSOLE_IMAGE.text, CONSOLE_IMAGE],
  ["web", WEB_IMAGE.text, WEB_IMAGE],
  ["web-command", libraryQuestion(webForCommands), webForCommands],
  ["intl", INTL_IMAGE.text, INTL_IMAGE],
  ["node", NODE_LIBRARY, { text: nodeImageText(), holds }],
  ["node-command", NODE_COMMAND_LIBRARY, { text: nodeCommandImageText(), holds, ...forCommands }],
] as const) {
  const compiled = await compileForStore(source);
  const shipped = brotliCompressSync(compiled, { params: { [constants.BROTLI_PARAM_LGWIN]: 24 } });
  const file = join(DIST, shippedLibraryFile(question));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, shipped);
  console.log(`${name} library: ${compiled.length} bytes, ${shipped.length} in ${file}`);
}
