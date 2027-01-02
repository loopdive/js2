// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9387) Compiles the program on stdin with the options in the first argument and writes the result, serialized. With
// a second argument stdin holds several files, by their name, and the argument names the one to start with. Without
// files it is the path of a program on disk.
import { text } from "node:stream/consumers";
import { serialize } from "node:v8";
import { compile, compileMulti, compileProject } from "../../src/index.ts";

const [options, entry] = process.argv.slice(2);
const input = await text(process.stdin);
const compileNamed = () =>
  input ? compileMulti(JSON.parse(input), entry, JSON.parse(options)) : compileProject(entry, JSON.parse(options));
const result = entry ? await compileNamed() : await compile(input, JSON.parse(options));
// Removed, not read: a program that reads the clock has no import object without one.
delete result.importObject;
process.stdout.write(serialize(result), () => process.exit());
