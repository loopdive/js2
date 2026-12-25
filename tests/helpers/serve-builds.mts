// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The process that tests/issue-9437-warm-compiler.test.ts leaves in the background: <idle ms> <folder>. */
import { serveBuilds } from "../../src/run/warm-compiler.js";

const [idleMs, folder] = process.argv.slice(2);
serveBuilds(folder!, Number(idleMs), []);
