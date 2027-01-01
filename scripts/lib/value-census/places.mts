// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The places that the census speaks of: the operations in a program's own files, each by the key that the
// finished code names it with. Several operations can have one key, and are one place then.
import { createHash } from "node:crypto";
import { keyOfOperation } from "../../../src/compiler/typed-operations.ts";
import { filesOfProgram } from "../../../src/shared/contracts/node-library-files.ts";
import { isValueBridgeFile } from "../../../src/shared/contracts/value-bridge-abi.ts";
import type { ts } from "../../../src/ts-api.ts";

/** The files with the program's own code: the compiler joins others to it for what the program asks its host for. */
export const ownFiles = (sources: Iterable<ts.SourceFile>): ts.SourceFile[] =>
  filesOfProgram([...sources]).filter(({ fileName }) => !isValueBridgeFile(fileName));

/** The file, then the key of `keyOfOperation`. */
export const placeKey = (file: string, operationKey: string): string => `${file}:${operationKey}`;

/** `file`: that of a node which the compiler made, and which has none above it. */
export const placeOf = (node: ts.Node, file: ts.SourceFile = node.getSourceFile()): string =>
  placeKey(file.fileName, keyOfOperation(file, node));

const oneLine = (text: string): string => text.replace(/\s+/g, " ");

/** A text of the program in one line, cut to what a table can show. */
export const shortText = (text: string): string => oneLine(text).slice(0, 70);

/** What tells the whole text from every other, however it is broken into lines. */
export const textDigest = (text: string): string =>
  createHash("sha256").update(oneLine(text)).digest("base64url").slice(0, 16);
