// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The hosts of the services a program imports from its embedder: (#9168) its page and (#9257) its alarm clock. */
import type { ImportIntent } from "../index.js";
import { PageHost, type PageOptions, type ProgramExports } from "./page-host.js";
import { settleAfterCall } from "./value-bridge.js";
import { createWakeHost, type WakeHostOptions } from "./wake-host.js";

/** The function behind an import of `intent`, or nothing where that is none of these services. */
export function embedderHostImport(
  { type }: ImportIntent,
  page: PageOptions | undefined,
  exports: ProgramExports,
  toHostError: WakeHostOptions["toHostError"],
): ((number: number) => unknown) | undefined {
  if (type === "page_exchange") return new PageHost(page ?? {}, exports).exchange;
  if (type === "wake_after") return createWakeHost({ exports, afterCall: settleAfterCall, toHostError });
  return undefined;
}
