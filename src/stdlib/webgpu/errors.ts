// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) A device as its objects see it: what it runs, and its errors. */
import { type Operand, perform, takeText, takeWord } from "./request.js";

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

interface ErrorEvent {
  readonly type: string;
  readonly error: GPUError;
  preventDefault(): void;
}
export type Listener = (event: ErrorEvent) => void;

/** What came of an operation: the number that answers it, and whether the graphics library had no error to report. */
export interface Outcome {
  readonly answer: number;
  readonly isValid: boolean;
}

export class DeviceState {
  readonly scopes: { readonly filter: string; error: GPUError | null }[] = [];
  readonly listeners: Listener[] = [];
  handler: Listener | null = null;
  /** After `destroy()` a device does nothing more and reports nothing. The graphics library would stop the program. */
  isLost = false;
  private reported = 0;

  constructor(readonly id: number) {
    devices.set(id, this);
  }

  run(operation: string, operands: readonly Operand[]): Outcome {
    if (this.isLost) return { answer: 0, isValid: false };
    const before = this.reported;
    const answer = perform(operation, operands);
    collectErrors();
    return { answer, isValid: this.reported === before };
  }

  /** The number of a new object of the device. */
  create(operation: string, label: string, operands: readonly Operand[] = []): number {
    return this.run(operation, [this.id, label, ...operands]).answer;
  }

  push(filter: string): void {
    if (KINDS[filter] === undefined) throw new TypeError(`'${filter}' is no kind of error of WebGPU`);
    this.scopes.push({ filter, error: null });
  }

  /** Hands an error to the innermost scope that asked for its kind, or to `uncapturederror`. */
  report(kind: string, message: string): void {
    this.reported++;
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
    const event = { type: "uncapturederror", error, preventDefault: () => {} };
    for (const listener of listeners) Promise.resolve().then(() => listener(event));
  }
}

const devices = new Map<number, DeviceState>();

/** Hands on the errors since the last call; the text of one that belongs to no device is the answer. */
export function collectErrors(): string | undefined {
  let own: string | undefined;
  while (perform("takeError") > 0) {
    const device = takeWord();
    const kind = NUMBERED[takeWord() - 2] ?? "internal";
    const message = takeText();
    const state = devices.get(device);
    if (state) state.report(kind, message);
    else own = message;
  }
  return own;
}
