// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The C library, written in the C that this frontend translates. A program gets the functions it uses. Those that begin
 * with `__wasi_` are the host's, and those with `__builtin_` are instructions.
 */
import { DECIMALS } from "./decimals.js";
import { FILES } from "./files.js";
import { MATH } from "./math.js";
import { MEMORY } from "./memory.js";
import { PRINTING } from "./printing.js";
import { START } from "./start.js";
import { TEXTS } from "./texts.js";

const HEADER_NAMES = [
  "stdio",
  "stdlib",
  "string",
  "math",
  "ctype",
  "errno",
  "limits",
  "stdint",
  "time",
  "unistd",
  "glob",
];
const includes = HEADER_NAMES.map((name) => `#include <${name}.h>`).join("\n");

export const LIBRARY = [includes, MEMORY, TEXTS, MATH, DECIMALS, FILES, PRINTING, START].join("\n");
