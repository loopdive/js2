// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * A realm compile blocks the vitest worker for tens of seconds. Give vitest's pending RPC reply a moment to arrive and
 * be read first: a reply left unread across a compile past the RPC deadline fails the run ("Timeout calling
 * onTaskUpdate", exit 1). Each program is also kept to well under a minute of compile.
 */
export const yieldToRpc = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 25));
