// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The process that tests/issue-9437-warm-compiler.test.ts leaves in the background: <idle ms> [most memory] <folder>. */
import { serveBuilds } from "../../src/run/warm-compiler.js";

const [idleMs, ...rest] = process.argv.slice(2);
const folder = rest.pop()!;
serveBuilds(folder, Number(idleMs), { libraries: [] }, rest.length ? Number(rest[0]) : undefined);
