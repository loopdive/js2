// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The C entry points used by the Python implementations of single-byte and UTF-8 codecs. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import type { Call } from "../builtins.js";
import { snapshot } from "../buffers.js";
import { enter, keyName } from "../dicts.js";
import { raise, Raised } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { isKnownTrue } from "../operators.js";
import { type Signature, takes } from "../signatures.js";
import { bytes, ClassObject, DictObject, Instance, int, str, tuple, typeName, type Value } from "../values.js";

type Codec = "ascii" | "latin-1" | "utf-8" | "charmap";
type Input = Extract<Value, { kind: "str" | "bytes" }>;
type Translate = (code: number) => string | undefined;

const REASON: Readonly<Record<Codec, string>> = {
  ascii: "ordinal not in range(128)",
  "latin-1": "ordinal not in range(256)",
  "utf-8": "surrogates not allowed",
  charmap: "character maps to <undefined>",
};

function checked(input: Value, errors: Value | undefined, name: string, encode: boolean, at: Node): Input {
  if (input.kind === "dynamic" || errors?.kind === "dynamic") return refuse("a codec needs known arguments", at);
  if (encode && input.kind !== "str")
    return raise(
      "TypeError",
      name + "() argument 1 must be str, not " + (input.kind === "none" ? "None" : typeName(input)),
      at,
    );
  if (!encode && (input.kind === "bytearray" || input.kind === "memoryview")) {
    if (input.kind === "memoryview" && !input.check(at).contiguous)
      return raise("BufferError", "memoryview: underlying buffer is not C-contiguous", at);
    input = snapshot(input, at);
  }
  if (!encode && input.kind !== "bytes")
    return raise("TypeError", "a bytes-like object is required, not '" + typeName(input) + "'", at);
  if (errors && errors.kind !== "none") {
    if (errors.kind !== "str")
      return raise("TypeError", name + "() argument 2 must be str or None, not " + typeName(errors), at);
    if (errors.value.includes("\0")) return raise("ValueError", "embedded null character", at);
  }
  return input as Input;
}

function escaped(code: number): string {
  const size = code < 256 ? 2 : code < 65536 ? 4 : 8;
  const prefix = size === 2 ? "\\x" : size === 4 ? "\\u" : "\\U";
  return prefix + code.toString(16).padStart(size, "0");
}

/** Used also for the Python exception's __str__ after a handler has caught it. */
export function codecErrorMessage(encoding: string, input: Input, start: number, end: number, reason: string): string {
  const encode = input.kind === "str";
  const unit = encode ? "character" : "byte";
  const char = end === start + 1 ? (encode ? [...input.value][start] : input.value[start]) : undefined;
  let position = `${unit}s in position ${start}-${end - 1}`;
  if (char !== undefined) {
    const code = char.codePointAt(0)!;
    const shown = encode ? `'${escaped(code)}'` : `0x${code.toString(16).padStart(2, "0")}`;
    position = `${unit} ${shown} in position ${start}`;
  }
  return `'${encoding}' codec can't ${encode ? "encode" : "decode"} ${position}: ${reason}`;
}

function failure(codec: Codec, input: Input, errors: Value | undefined, at: Node) {
  const encode = input.kind === "str";
  const mode = errors?.kind === "str" ? errors.value : "strict";
  return (start: number, end: number, reason: string, convert?: Translate): string => {
    if (mode === "ignore") return "";
    if (mode === "replace") {
      if (!convert) return "\ufffd";
      const questionMark = convert(63);
      if (questionMark !== undefined) return questionMark.repeat(end - start);
    } else if (mode !== "strict") return refuse(`unsupported codec error handler '${mode}'`, at);
    const message = codecErrorMessage(codec, input, start, end, reason);
    throw new Raised(encode ? "UnicodeEncodeError" : "UnicodeDecodeError", message, at, undefined, [
      str(codec),
      input,
      int(start),
      int(end),
      str(reason),
    ]);
  };
}

/** For these tables Python returns an opaque object. Its inverse table isn't a Python dict. */
class EncodingMap extends Instance {
  readonly codes = new Map<number, string>();
}
const types = new WeakMap<Evaluator, ClassObject>();

const build: Call = (run, [table], at) => {
  if (table?.kind === "dynamic") return refuse("charmap_build needs a known string", at);
  if (table?.kind !== "str")
    return raise(
      "TypeError",
      "charmap_build() argument must be str, not " + (table!.kind === "none" ? "None" : typeName(table!)),
      at,
    );
  const codes = [...table.value].slice(0, 256).map((c) => c.codePointAt(0)!);
  if (!codes.length) return raise("TypeError", "bad argument type for built-in operation", at);
  // CPython uses a dict when its compact table cannot address all 128-code-point blocks.
  const blocks = new Set(
    codes
      .slice(1)
      .filter((code) => code !== 0xfffe)
      .map((code) => code >> 7),
  );
  if (codes[0] !== 0 || codes.includes(0, 1) || codes.some((code) => code > 0xffff) || blocks.size >= 255) {
    const dict = new DictObject();
    codes.forEach((code, i) => enter(dict, int(code), int(i), at));
    return dict;
  }
  let type = types.get(run);
  if (!type) types.set(run, (type = new ClassObject("EncodingMap", [], undefined, true)));
  const map = new EncodingMap(type);
  codes.forEach((code, i) => {
    if (code !== 0xfffe) map.codes.set(code, String.fromCharCode(i));
  });
  return map;
};

function charmap(table: Value, encode: boolean, at: Node): Translate {
  if (encode && table instanceof EncodingMap) return (code) => table.codes.get(code);
  if (!encode && table.kind === "str") {
    const chars = [...table.value];
    return (code) => (chars[code] === "\ufffe" ? undefined : chars[code]);
  }
  if (table.kind !== "dict") return refuse("unsupported character mapping", at);
  return (code) => {
    const value = table.cells.get(keyName(int(code), at));
    if (!value || value.kind === "none") return undefined;
    if (encode && value.kind === "bytes") return value.value;
    if (!encode && value.kind === "str") return value.value === "\ufffe" ? undefined : value.value;
    if (value.kind !== "int" && value.kind !== "bool") return refuse("unsupported character mapping value", at);
    const n = Number(value.value);
    if (!encode && n === 0xfffe) return undefined;
    if (n >= 0xd800 && n < 0xe000) return refuse("half of a character is not supported", at);
    if (n < 0 || n > (encode ? 255 : 0x10ffff)) return refuse("out of range character mapping", at);
    return String.fromCodePoint(n);
  };
}

const utf8 = new TextEncoder();
function translate(codec: Codec, table: Value | undefined, encode: boolean, at: Node): Translate {
  if (codec === "charmap") return charmap(table!, encode, at);
  if (codec === "utf-8") return (code) => (code >= 0xd800 && code <= 0xdfff ? undefined : String.fromCodePoint(code));
  const limit = codec === "ascii" ? 128 : 256;
  return (code) => (code < limit ? String.fromCharCode(code) : undefined);
}

/** Handle unpaired surrogates before TextEncoder could silently replace them. */
function encodeText(input: Input, codec: Codec, convert: Translate, fail: ReturnType<typeof failure>) {
  let output = "";
  let count = 0;
  let start = 0;
  const flush = () => {
    if (start < count) output += fail(start, count, REASON[codec], convert);
  };
  for (const char of input.value) {
    const mapped = convert(char.codePointAt(0)!);
    if (mapped !== undefined) {
      flush();
      output += mapped;
      start = count + 1;
    }
    count++;
  }
  flush();
  if (codec === "utf-8") {
    const encoded = utf8.encode(output);
    output = "";
    for (const byte of encoded) output += String.fromCharCode(byte);
  }
  return tuple([bytes(output), int(count)]);
}

/** Only a valid prefix of a longer sequence may be saved by an incremental decoder. */
function decodeUtf8(data: string, final: boolean, fail: ReturnType<typeof failure>) {
  let output = "",
    i = 0;
  while (i < data.length) {
    const first = data.charCodeAt(i);
    if (first < 128) {
      output += data[i++];
      continue;
    }
    if (first < 0xc2 || first > 0xf4) {
      output += fail(i, i + 1, "invalid start byte");
      i++;
      continue;
    }
    const start = i++;
    const end = start + (first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4);
    let code = first & (0x7f >> (end - start));
    while (i < end && i < data.length) {
      const next = data.charCodeAt(i);
      if (next < 0x80 || next > 0xbf) break;
      if (i === start + 1) {
        if ((first === 0xe0 && next < 0xa0) || (first === 0xf0 && next < 0x90) || (first === 0xf4 && next >= 0x90))
          break;
        // Python waits for the third byte of a possible surrogate before reporting the error.
        if (first === 0xed && next >= 0xa0) {
          if (!final && i + 1 === data.length) return tuple([str(output), int(start)]);
          break;
        }
      }
      code = code * 64 + (next & 63);
      i++;
    }
    if (i === end) output += String.fromCodePoint(code);
    else if (i === data.length && !final) return tuple([str(output), int(start)]);
    else output += fail(start, i, i === data.length ? "unexpected end of data" : "invalid continuation byte");
  }
  return tuple([str(output), int(i)]);
}

function primitive(codec: Codec, encode: boolean): Signature<Call> {
  const name = codec.replace("-", "_") + (encode ? "_encode" : "_decode");
  const incremental = codec === "utf-8" && !encode;
  return takes([1, incremental || codec === "charmap" ? 3 : 2], (run, [source, errors, extra], at) => {
    const input = checked(source!, errors, name, encode, at);
    const encoding = codec === "charmap" && (!extra || extra.kind === "none") ? "latin-1" : codec;
    const fail = failure(encoding, input, errors, at);
    if (incremental) return decodeUtf8(input.value, !!extra && isKnownTrue(run, extra, at), fail);
    const convert = translate(encoding, extra, encode, at);
    if (encode) return encodeText(input, encoding, convert, fail);
    const output = [...input.value]
      .map((c, i) => convert(c.charCodeAt(0)) ?? fail(i, i + 1, REASON[encoding]))
      .join("");
    return tuple([str(output), int(input.value.length)]);
  });
}

export const CODEC_PRIMITIVES: Readonly<Record<string, Signature<Call>>> = {
  utf_8_encode: primitive("utf-8", true),
  utf_8_decode: primitive("utf-8", false),
  ascii_encode: primitive("ascii", true),
  ascii_decode: primitive("ascii", false),
  latin_1_encode: primitive("latin-1", true),
  latin_1_decode: primitive("latin-1", false),
  charmap_encode: primitive("charmap", true),
  charmap_decode: primitive("charmap", false),
  charmap_build: takes(1, build),
};
