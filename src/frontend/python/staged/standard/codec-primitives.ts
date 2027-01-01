// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The C entry points used by the Python implementations of single-byte and UTF-8 codecs. */
import { deprecate } from "./warnings.js";
import { decodeEscapes, encodeEscapes, escapedCode } from "../../escapes.js";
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

export function codecInput(input: Value, errors: Value | undefined, name: string, encode: boolean, at: Node): Input {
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

/** Used also for the Python exception's __str__ after a handler has caught it. */
export function codecErrorMessage(
  encoding: string | undefined,
  input: Input,
  start: number,
  end: number,
  reason: string,
): string {
  const encode = input.kind === "str";
  const unit = encode ? "character" : "byte";
  const char = end === start + 1 ? (encode ? [...input.value][start] : input.value[start]) : undefined;
  let position = `${unit}s in position ${start}-${end - 1}`;
  if (char !== undefined) {
    const code = char.codePointAt(0)!;
    const shown = encode ? `'${escapedCode(code)}'` : `0x${code.toString(16).padStart(2, "0")}`;
    position = `${unit} ${shown} in position ${start}`;
  }
  if (encoding === undefined) return `can't translate ${position}: ${reason}`;
  return `'${encoding}' codec can't ${encode ? "encode" : "decode"} ${position}: ${reason}`;
}

export function codecFailure(codec: string, input: Input, errors: Value | undefined, at: Node) {
  const encode = input.kind === "str";
  const mode = errors?.kind === "str" ? errors.value : "strict";
  let chars: string[] | undefined;
  return (start: number, end: number, reason: string, convert?: Translate): string => {
    if (mode === "surrogateescape" && !encode && ["utf-8", "ascii", "charmap"].includes(codec)) {
      const bad = input.value.slice(start, end);
      if (/^\P{ASCII}*$/u.test(bad)) return [...bad].map((c) => String.fromCharCode(0xdc00 + c.charCodeAt(0))).join("");
    }
    if (mode === "backslashreplace" && !encode)
      return [...input.value.slice(start, end)].map((c) => escapedCode(c.charCodeAt(0))).join("");
    if (convert && encode && (mode === "backslashreplace" || mode === "xmlcharrefreplace" || mode === "namereplace")) {
      chars ??= [...input.value];
      let result = "";
      for (let i = start; i < end; i++) {
        const cp = chars[i]!.codePointAt(0)!;
        if (mode === "namereplace" && (cp < 0xd800 || cp > 0xdfff))
          return refuse("namereplace needs Unicode character names for this input", at);
        const replacement = mode === "xmlcharrefreplace" ? "&#" + cp + ";" : escapedCode(cp);
        for (const c of replacement) {
          const mapped = convert(c.charCodeAt(0));
          if (mapped === undefined) return refuse("unencodable codec error replacement", at);
          result += mapped;
        }
      }
      return result;
    }
    if (mode === "ignore") return "";
    if (mode === "replace") {
      if (!convert) return "\ufffd";
      const questionMark = convert(63);
      if (questionMark !== undefined) return questionMark.repeat(end - start);
    } else if (
      mode !== "strict" &&
      mode !== "surrogatepass" &&
      !(mode === "surrogateescape" && ["ascii", "latin-1", "utf-8", "charmap"].includes(codec))
    )
      return refuse(`unsupported codec error handler '${mode}'`, at);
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

/** The text form of a readable buffer always uses strict UTF-8. */
export function utf8Buffer(value: Extract<Value, { kind: "str" }>, at: Node) {
  const bad = value.value.search(/[\ud800-\udfff]/u);
  if (bad >= 0) {
    const pos = [...value.value.slice(0, bad)].length;
    codecFailure("utf-8", value, undefined, at)(pos, pos + 1, "surrogates not allowed");
  }
  return bytes(utf8Bytes(value.value));
}

/** TextEncoder substitutes U+FFFD for lone surrogates. With surrogatepass
 * these have their own three bytes. The Unicode regexp skips valid pairs. */
function utf8Bytes(text: string, escapeBytes = false): string {
  let data = "",
    start = 0;
  const append = (end: number) => {
    for (const byte of utf8.encode(text.slice(start, end))) data += String.fromCharCode(byte);
  };
  for (const match of text.matchAll(/[\ud800-\udfff]/gu)) {
    append(match.index);
    const code = match[0].charCodeAt(0);
    data +=
      escapeBytes && code >= 0xdc80 && code <= 0xdcff
        ? String.fromCharCode(code - 0xdc00)
        : String.fromCharCode(0xed, 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    start = match.index + 1;
  }
  append(text.length);
  return data;
}

/** Handle unpaired surrogates before TextEncoder could silently replace them. */
function encodeText(
  input: Input,
  codec: Codec,
  convert: Translate,
  fail: ReturnType<typeof codecFailure>,
  escapeBytes: boolean,
) {
  let output = "";
  let count = 0;
  let start = 0;
  const flush = () => {
    if (start < count) output += fail(start, count, REASON[codec], convert);
  };
  for (const char of input.value) {
    const cp = char.codePointAt(0)!;
    // Keep an escaped byte distinct from a Unicode character of the same
    // value until UTF-8 conversion. In single-byte encodings emit it directly.
    const mapped =
      convert(cp) ??
      (escapeBytes && cp >= 0xdc80 && cp <= 0xdcff
        ? codec === "utf-8"
          ? char
          : String.fromCharCode(cp - 0xdc00)
        : undefined);
    if (mapped !== undefined) {
      flush();
      output += mapped;
      start = count + 1;
    }
    count++;
  }
  flush();
  if (codec === "utf-8") output = utf8Bytes(output, escapeBytes);
  return tuple([bytes(output), int(count)]);
}

/** Only a valid prefix of a longer sequence may be saved by an incremental decoder. */
function decodeUtf8(data: string, final: boolean, fail: ReturnType<typeof codecFailure>, pass: boolean, at: Node) {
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
          if (!pass || !(data.charCodeAt(i + 1) >= 0x80 && data.charCodeAt(i + 1) <= 0xbf)) break;
        }
      }
      code = code * 64 + (next & 63);
      i++;
    }
    if (i === end) {
      if (code >= 0xdc00 && code <= 0xdfff && /[\ud800-\udbff]$/.test(output))
        return refuse("adjacent surrogate code points cannot share a UTF-16 pair", at);
      output += String.fromCodePoint(code);
    } else if (i === data.length && !final) return tuple([str(output), int(start)]);
    else output += fail(start, i, i === data.length ? "unexpected end of data" : "invalid continuation byte");
  }
  return tuple([str(output), int(i)]);
}

function primitive(codec: Codec, encode: boolean): Signature<Call> {
  const name = codec.replace("-", "_") + (encode ? "_encode" : "_decode");
  const incremental = codec === "utf-8" && !encode;
  return takes([1, incremental || codec === "charmap" ? 3 : 2], (run, [source, errors, extra], at) => {
    const input = codecInput(source!, errors, name, encode, at);
    const encoding = codec === "charmap" && (!extra || extra.kind === "none") ? "latin-1" : codec;
    const fail = codecFailure(encoding, input, errors, at);
    const pass = errors?.kind === "str" && errors.value === "surrogatepass";
    if (incremental) return decodeUtf8(input.value, !!extra && isKnownTrue(run, extra, at), fail, pass, at);
    // ASCII is already in the evaluator's byte representation for all three standard encodings.
    if (encode && encoding !== "charmap" && !/[\x80-\uffff]/.test(input.value))
      return tuple([bytes(input.value), int(input.value.length)]);
    if (codec === "utf-8" && pass) return tuple([bytes(utf8Bytes(input.value)), int([...input.value].length)]);
    const convert = translate(encoding, extra, encode, at);
    if (encode)
      return encodeText(input, encoding, convert, fail, errors?.kind === "str" && errors.value === "surrogateescape");
    const output = [...input.value]
      .map((c, i) => convert(c.charCodeAt(0)) ?? fail(i, i + 1, REASON[encoding]))
      .join("");
    return tuple([str(output), int(input.value.length)]);
  });
}

function byteEscapeFailure(errors: Value | undefined, at: Node) {
  const mode = errors?.kind === "str" ? errors.value : "strict";
  return (start: number, end: number) => {
    if (end === start + 1) return raise("ValueError", "Trailing \\ in string", at);
    if (mode === "ignore") return "";
    if (mode === "replace") return "?";
    if (mode !== "strict") return raise("ValueError", "decoding error; unknown error handling code: " + mode, at);
    return raise("ValueError", "invalid \\x escape at position " + start, at);
  };
}

function escapeCodec(mode: "bytes" | "text" | "raw", encode: boolean): Signature<Call> {
  const binary = mode === "bytes",
    raw = mode === "raw";
  const name = (binary ? "" : raw ? "raw_unicode_" : "unicode_") + "escape_" + (encode ? "encode" : "decode");
  return takes([1, encode || binary ? 2 : 3], (run, [value, errors, last], at) => {
    if (binary && encode && value!.kind !== "bytes")
      return raise("TypeError", "escape_encode() argument 1 must be bytes, not " + typeName(value!), at);
    // Py_buffer accepts a Unicode input as its UTF-8 bytes for these decoders.
    if (!encode && value?.kind === "str") value = utf8Buffer(value, at);
    const input = codecInput(value!, errors, name, encode && !binary, at);
    if (encode) {
      const data = encodeEscapes(input.value, raw);
      return tuple([bytes(binary ? data.replaceAll("'", "\\'") : data), int([...input.value].length)]);
    }
    const fail = binary
      ? byteEscapeFailure(errors, at)
      : codecFailure(raw ? "rawunicodeescape" : "unicodeescape", input, errors, at);
    let invalid: number | undefined;
    const [text, consumed] = decodeEscapes(input.value, mode, !last || isKnownTrue(run, last, at), fail, (code) => {
      invalid ??= code;
    });
    // Only the first invalid escape is reported and only after decoding succeeds.
    if (invalid !== undefined) {
      const octal = invalid > 255;
      const escapeText = octal ? invalid.toString(8) : String.fromCharCode(invalid);
      deprecate(
        run,
        (binary ? "b" : "") +
          '"\\' +
          escapeText +
          '" is an invalid ' +
          (octal ? "octal " : "") +
          "escape sequence. Such sequences will not work in the future. ",
        at,
      );
    }
    return tuple([binary ? bytes(text) : str(text), int(consumed)]);
  });
}

export const CODEC_PRIMITIVES: Readonly<Record<string, Signature<Call>>> = {
  escape_encode: escapeCodec("bytes", true),
  escape_decode: escapeCodec("bytes", false),
  unicode_escape_encode: escapeCodec("text", true),
  unicode_escape_decode: escapeCodec("text", false),
  raw_unicode_escape_encode: escapeCodec("raw", true),
  raw_unicode_escape_decode: escapeCodec("raw", false),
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
