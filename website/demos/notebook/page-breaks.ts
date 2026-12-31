// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9917) Lets the page draw and answer the user while a long program runs in it. */
import { EMBEDDER_PAGE, NEXT } from "../../../src/shared/contracts/page-abi.js";

type Exchange = (number: number) => number;

/** JavaScript Promise Integration, which TypeScript does not know yet, and older browsers do not have. */
const { Suspending } = WebAssembly as unknown as {
  readonly Suspending?: new (call: () => Promise<void>) => WebAssembly.ImportValue;
};

/**
 * (module
 *   (import "" "isDue" (func $isDue (param f64) (result i32)))
 *   (import "" "pause" (func $pause))
 *   (import "" "exchange" (func $exchange (param f64) (result f64)))
 *   (func (export "exchange") (param f64) (result f64)
 *     (if (call $isDue (local.get 0)) (then (call $pause)))
 *     (call $exchange (local.get 0))))
 *
 * A program waits in every call of a function that can wait, and may call it only where it can. So it calls `pause`
 * for a break alone.
 */
// prettier-ignore
const DOOR = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  // Types: f64 to i32, nothing to nothing, f64 to f64.
  0x01, 0x0e, 0x03, 0x60, 0x01, 0x7c, 0x01, 0x7f, 0x60, 0x00, 0x00, 0x60, 0x01, 0x7c, 0x01, 0x7c,
  // Imports.
  0x02, 0x1f, 0x03,
  0x00, 0x05, 0x69, 0x73, 0x44, 0x75, 0x65, 0x00, 0x00,
  0x00, 0x05, 0x70, 0x61, 0x75, 0x73, 0x65, 0x00, 0x01,
  0x00, 0x08, 0x65, 0x78, 0x63, 0x68, 0x61, 0x6e, 0x67, 0x65, 0x00, 0x02,
  // The function and its export.
  0x03, 0x02, 0x01, 0x02,
  0x07, 0x0c, 0x01, 0x08, 0x65, 0x78, 0x63, 0x68, 0x61, 0x6e, 0x67, 0x65, 0x00, 0x03,
  0x0a, 0x11, 0x01, 0x0f, 0x00,
  0x20, 0x00, 0x10, 0x00, 0x04, 0x40, 0x10, 0x01, 0x0b, 0x20, 0x00, 0x10, 0x02, 0x0b,
]);

/** How long the program runs until the next request to the page makes a break, in milliseconds. */
const FRAME = 30;

export interface PageBreaks {
  /** The program has started, so what the page calls now cannot wait. */
  end(): void;
}

/**
 * Has the program wait now and then when it asks the page for something. It needs a start by `waitingCall`. Undefined
 * for a program that asks the page for nothing, and in a browser where no program can wait.
 */
export function pageBreaks(
  namespaces: WebAssembly.Imports,
  signal: AbortSignal,
  onBreak: () => void,
): PageBreaks | undefined {
  const host = namespaces[EMBEDDER_PAGE.module];
  const toPage = host?.[EMBEDDER_PAGE.name] as Exchange | undefined;
  if (!Suspending || !toPage) return undefined;
  let canWait = true;
  let since = performance.now();
  /** The numbers of the request that the program is about to send. */
  let request: number[] = [];
  const pause = async (): Promise<void> => {
    const kept = request;
    canWait = false;
    onBreak();
    await new Promise((resume) => setTimeout(resume));
    canWait = true;
    since = performance.now();
    signal.throwIfAborted();
    // Another request may have come in between.
    for (const number of kept) toPage(number);
  };
  const isDue = (number: number): boolean => canWait && Number.isNaN(number) && performance.now() - since > FRAME;
  const exchange = (number: number): number => {
    if (!Number.isNaN(number)) {
      if (number < NEXT) request = [];
      if (number !== NEXT) request.push(number);
      return toPage(number);
    }
    // While it answers, the page can call the program, which asks for more.
    const before = canWait;
    canWait = false;
    try {
      return toPage(number);
    } finally {
      canWait = before;
    }
  };
  const imports = { "": { isDue, pause: new Suspending(pause), exchange } } as WebAssembly.Imports;
  const door = new WebAssembly.Instance(new WebAssembly.Module(DOOR), imports);
  host![EMBEDDER_PAGE.name] = door.exports.exchange!;
  return { end: () => (canWait = false) };
}
