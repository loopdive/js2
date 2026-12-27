// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9387) Compiles the program on stdin with the options in the first argument and writes the result, serialized.
import { text } from "node:stream/consumers";
import { serialize } from "node:v8";
import { compile } from "../../src/index.ts";

const result = await compile(await text(process.stdin), JSON.parse(process.argv[2]));
// Removed, not read: a program that reads the clock has no import object without one.
delete result.importObject;
process.stdout.write(serialize(result), () => process.exit());
