// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

const isCancellation = (value: unknown): boolean =>
  value instanceof Error && value.name === "Canceled" && value.message === "Canceled";

/** In Safari Monaco prepares a copy on each click and cancels it. The page has no error to report then. */
export function ignoreClipboardCancellations(): void {
  window.addEventListener("unhandledrejection", (event) => {
    if (isCancellation(event.reason)) event.preventDefault();
  });

  const report = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    if (!args.some(isCancellation)) report(...args);
  };
}
