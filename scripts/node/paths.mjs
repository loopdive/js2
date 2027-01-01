// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { fileURLToPath } from "node:url";

/** Shared by the Node survey, library census and demos, including child processes. */
export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
