// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The exports by which JavaScript reads what a module threw. It has to do so before it calls the module again, also
 * before it prints: on linear memory the next call can move the value or give its memory back.
 */
export const THROWN_VALUE_EXPORTS = {
  tag: "__exn_tag",
  kind: "__exn_render_kind",
  unit: "__exn_render_char",
} as const;

/** TypeScript 5's DOM library lacks the host exception API. Only the native replay constructs a tag. */
interface WasmExceptions {
  Tag: new (descriptor: { parameters: ["i64"] }) => object;
  Exception: new (
    tag: object,
    values: [bigint],
  ) => {
    is(tag: object): boolean;
    getArg(tag: object, index: number): unknown;
  };
}

export const wasmExceptions = (): WasmExceptions => WebAssembly as typeof WebAssembly & WasmExceptions;

/** (#9181) Whether the export `name` only serves to read what the module threw, so that one without a `throw` lacks it. */
export const readsThrownValue = (name: string): boolean => Object.values<string>(THROWN_VALUE_EXPORTS).includes(name);

/**
 * What `__exn_render_kind(payload, slot)` writes to the buffer that `__exn_render_char` reads; it answers the length,
 * or -1 where the slot has no string.
 */
export const THROWN_SLOT = {
  /** The value's `name`. */
  name: 0,
  /** (#7453) Its `constructor.name`. */
  constructorName: 1,
  /** (#9181) Its `message`. This slot and the next one exist only on the IR path. */
  message: 2,
  /** The value itself, a string. */
  text: 3,
} as const;
