// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { compile, generated } from "./standalone.mjs";

const [sdk, flag] = process.argv.slice(2);
const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
// Use the same Preview 2 declarations as scripts/cpython-interpreter/build.sh.
const header = readFileSync(sdk + "/share/wasi-sysroot/include/wasm32-wasip2/netdb.h", "utf8").replaceAll(
  "#ifdef __wasilibc_unmodified_upstream",
  "#ifdef __wasi__",
);
const resolver = source("../cpython-interpreter/resolver.c").replace("#include <netdb.h>", () => header);
generated(
  "resolver",
  compile(
    sdk,
    source("resolver.c").replace('#include "guest-resolver.h"', () => resolver),
  ),
  flag,
);
