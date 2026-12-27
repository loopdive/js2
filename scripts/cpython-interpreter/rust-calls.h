// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once

/** Gives a function the name under which `src/link/shared-libraries.ts` finds it for a library that imports it of WASI. */
#define NAMED(name) __asm__("wasi_snapshot_preview1." #name)
/** The same function under both names. It has to stand behind the function. */
#define DIRECT(name) extern __typeof__(__wasi_##name) direct_##name NAMED(name) __attribute__((alias("__wasi_" #name)));
