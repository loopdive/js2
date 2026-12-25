// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) The errors of a device: to the innermost scope that asked for their kind, or to `uncapturederror`. */
import { perform, takeText, takeWord } from "./request.js";

export class GPUError {
  constructor(readonly message: string) {}
}
export class GPUValidationError extends GPUError {}
export class GPUOutOfMemoryError extends GPUError {}
export class GPUInternalError extends GPUError {}

const KINDS: Readonly<Record<string, new (message: string) => GPUError>> = {
  validation: GPUValidationError,
  "out-of-memory": GPUOutOfMemoryError,
  internal: GPUInternalError,
};
/** The kinds by the numbers of `webgpu.h` from 2 on. */
const NUMBERED = ["validation", "out-of-memory", "internal"];

type Listener = (event: { readonly type: string; readonly error: GPUError }) => void;

export class ErrorSink {
  readonly scopes: { readonly filter: string; error: GPUError | null }[] = [];
  readonly listeners: Listener[] = [];
  handler: Listener | null = null;

  push(filter: string): void {
    if (KINDS[filter] === undefined) throw new TypeError(`'${filter}' is no kind of error of WebGPU`);
    this.scopes.push({ filter, error: null });
  }

  report(kind: string, message: string): void {
    const error = new KINDS[kind]!(message);
    for (let index = this.scopes.length - 1; index >= 0; index--) {
      const scope = this.scopes[index]!;
      if (scope.filter !== kind) continue;
      scope.error ??= error;
      return;
    }
    const listeners = this.handler ? [this.handler, ...this.listeners] : [...this.listeners];
    // A browser writes what nobody listens for to its console.
    if (listeners.length === 0) console.error(`WebGPU: ${message}`);
    // As in a browser, the program hears of it when its own code has ended.
    for (const listener of listeners) Promise.resolve().then(() => listener({ type: "uncapturederror", error }));
  }
}

/** The sinks by the numbers of their devices. */
export const sinks = new Map<number, ErrorSink>();

/** Hands on the errors since the last call; the text of one that belongs to no device is the answer. */
export function collectErrors(): string | undefined {
  let own: string | undefined;
  while (perform("takeError") > 0) {
    const device = takeWord();
    const kind = NUMBERED[takeWord() - 2] ?? "internal";
    const message = takeText();
    const sink = sinks.get(device);
    if (sink) sink.report(kind, message);
    else own = message;
  }
  return own;
}

/** An operation whose operands the graphics library checks. */
export function checked(operation: string): number {
  const answer = perform(operation);
  collectErrors();
  return answer;
}
