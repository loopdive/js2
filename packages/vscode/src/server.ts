// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The server's process. The thread that checks the types runs this file too.
import { isMainThread } from "node:worker_threads";
import { serveLanguage } from "../../../src/type-check/language-server/server.js";

if (isMainThread)
  process.exit(await serveLanguage(process.stdin, process.stdout, { fetches: !process.argv.includes("--no-fetch") }));
