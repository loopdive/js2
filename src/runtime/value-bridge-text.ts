// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the value bridge's driver (`value-bridge.ts`) copies the code units of a string: one way for each kind of module. */
import { MAILBOX, TEXT_MEMORY } from "../shared/contracts/text-copy-abi.js";
import { TEXT_PACK, VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";

export interface TextTransfer {
  /** Makes `text` the module's open string, which its `text_end` returns. */
  write(text: string): void;
  /** The string of a value of the module. */
  read(handle: unknown): string;
}

/** An export of the bridge, by its name without the prefix. */
type Helpers = (name: string) => any;

/** How many code units become a string at once: a multiple of `TEXT_PACK` that fits into one call's arguments. */
const TEXT_CHUNK = 1024 * TEXT_PACK;

/** A string of `length` units, made of pieces that `units` answers. */
function joined(length: number, units: (start: number, count: number) => ArrayLike<number>): string {
  let text = "";
  for (let start = 0; start < length; start += TEXT_CHUNK) {
    text += String.fromCharCode.apply(null, units(start, Math.min(length - start, TEXT_CHUNK)) as number[]);
  }
  return text;
}

/** One unit per call, on the ordinary path. */
function byUnit(helper: Helpers): TextTransfer {
  const [start, push, open, unitAt] = ["text_start", "text_push", "text_open", "text_unit"].map(helper);
  return {
    write(text) {
      start();
      for (let index = 0; index < text.length; index++) push(text.charCodeAt(index));
    },
    read: (handle) =>
      joined(open(handle), (from, count) => Array.from({ length: count }, (_, index) => unitAt(from + index))),
  };
}

/** (#9300) `TEXT_PACK` units per call, and the rest one by one. */
function byPack(helper: Helpers): TextTransfer {
  const [start, put, putPack] = ["text_start", "text_put", "text_put_pack"].map(helper);
  const [open, unitAt, packAt] = ["text_open", "text_unit", "text_pack"].map(helper);
  const unitsAt = (from: number, count: number): number[] => {
    const units = new Array<number>(count);
    let index = 0;
    for (; index + TEXT_PACK <= count; index += TEXT_PACK) {
      const pack: number = packAt(from + index);
      const rest = pack / 65536;
      units[index] = pack & 0xffff;
      units[index + 1] = rest & 0xffff;
      // `| 0` keeps the array one of small integers, which becomes a string twice as fast.
      units[index + 2] = (rest / 65536) | 0;
    }
    for (; index < count; index++) units[index] = unitAt(from + index);
    return units;
  };
  return {
    write(text) {
      start(text.length);
      let index = 0;
      for (; index + TEXT_PACK <= text.length; index += TEXT_PACK) {
        const second = text.charCodeAt(index + 1) + text.charCodeAt(index + 2) * 65536;
        putPack(index, text.charCodeAt(index) + second * 65536);
      }
      for (; index < text.length; index++) put(index, text.charCodeAt(index));
    },
    read: (handle) => joined(open(handle), unitsAt),
  };
}

/** (#9314) The engine copies the whole string, which waits in a global. */
function byMailbox(helper: Helpers, mailbox: WebAssembly.Global): TextTransfer {
  const [receive, send] = ["text_receive", "text_send"].map(helper);
  return {
    write(text) {
      mailbox.value = text;
      receive(text.length);
    },
    read(handle) {
      send(handle);
      const text = mailbox.value;
      mailbox.value = null;
      return text;
    },
  };
}

/** Turns well-formed units into a string about four times as fast as `String.fromCharCode`; not every host has it. */
function utf16Decoder(): TextDecoder | undefined {
  try {
    return new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true });
  } catch {
    return undefined;
  }
}

/** (#9314) The units lie in the module's memory. */
function byMemory(helper: Helpers, memory: WebAssembly.Memory): TextTransfer {
  const [create, open, address] = ["text_create", "text_open", "text_address"].map(helper);
  const decoder = utf16Decoder();
  /** A lone half of a surrogate pair is an error for the decoder. */
  const textOf = (own: Uint16Array): string => {
    try {
      if (decoder) return decoder.decode(own);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    return joined(own.length, (from, count) => own.subarray(from, from + count));
  };
  let units = new Uint16Array();
  /** Where the open string starts in `units`, which covers the memory that a call may have replaced by a larger one. */
  const locate = (at: number): number => {
    if (units.buffer !== memory.buffer) units = new Uint16Array(memory.buffer);
    return at / 2;
  };
  return {
    write(text) {
      const first = locate(create(text.length));
      for (let index = 0; index < text.length; index++) units[first + index] = text.charCodeAt(index);
    },
    read(handle) {
      const length: number = open(handle);
      const first = locate(address());
      return textOf(units.subarray(first, first + length));
    },
  };
}

/** The way that a module with these `exports` has. */
export function textTransfer(exports: Record<string, any>): TextTransfer {
  const helper: Helpers = (name) => exports[VALUE_BRIDGE_PREFIX + name];
  const [memory, mailbox] = [TEXT_MEMORY, MAILBOX].map(helper);
  if (memory) return byMemory(helper, memory);
  if (mailbox) return byMailbox(helper, mailbox);
  if (helper("text_receive")) return { write: helper("text_receive"), read: helper("text_send") };
  return helper("text_pack") ? byPack(helper) : byUnit(helper);
}
