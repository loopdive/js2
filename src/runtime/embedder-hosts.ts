// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The hosts of the services a program imports from its embedder: (#9168) its page, (#9257) its alarm clock and
 * (#9387) its random bits. */
import { PageHost, type PageHostOptions } from "./page-host.js";
import { createRandomHost } from "./random-host.js";
import { settleAfterCall } from "./value-bridge.js";
import { createWakeHost, type WakeHostOptions } from "./wake-host.js";

type EmbedderHostOptions = Pick<PageHostOptions, "root" | "exports"> & Pick<WakeHostOptions, "toHostError">;

/** The function behind an import of `intent`, or nothing where that is none of these services. */
export function embedderHostImport(
  intent: string,
  { root, exports, toHostError }: EmbedderHostOptions,
): ((number: number) => unknown) | undefined {
  if (intent === "page_exchange") return new PageHost({ root, exports, afterCall: settleAfterCall }).exchange;
  if (intent === "wake_after") return createWakeHost({ exports, afterCall: settleAfterCall, toHostError });
  if (intent === "random_bits") return createRandomHost();
  return undefined;
}
