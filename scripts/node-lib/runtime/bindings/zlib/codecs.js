// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Two-number requests to the linked C libraries in scripts/node-lib/codecs/codecs.c.
// The input and output buffers are private to the engine. A write owns them
// until it returns, including when several streams share one library.
const constants = requireBuiltin.library.internalBinding("zlib/constants");
const CREATE = 0,
  SELECT = 1,
  CLOSE = 2,
  INPUT = 3,
  OUTPUT = 4;
const DICTIONARY = 5,
  PLEDGE = 6,
  STRICT = 7,
  RUN = 8,
  READ = 9,
  WRITTEN = 10;
const MESSAGE = 11,
  RESET_ERROR = 12,
  WORD = 13,
  PARAMETER = 32;

function send(bytes) {
  if (__js2b_codec(INPUT, bytes.length)) throw new RangeError("Cannot allocate codec input");
  for (let i = 0; i < bytes.length; i += 4) {
    const word = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    __js2b_codec(-i - 1, word >>> 0);
  }
}

function receive(bytes) {
  const size = __js2b_codec(WRITTEN, 0);
  for (let i = 0; i < size; i += 4) {
    const word = __js2b_codec(WORD, i);
    bytes[i] = word;
    if (i + 1 < size) bytes[i + 1] = word >>> 8;
    if (i + 2 < size) bytes[i + 2] = word >>> 16;
    if (i + 3 < size) bytes[i + 3] = word >>> 24;
  }
  return size;
}

function failure(code) {
  if (code === -101) return ["Compression failed", -1, "ERR_BROTLI_COMPRESSION_FAILED"];
  if (code === -102) return ["unexpected end of file", constants.Z_BUF_ERROR, "Z_BUF_ERROR"];
  if (code === -103)
    return ["Trailing junk found after the end of the compressed stream", -1, "ERR_TRAILING_JUNK_AFTER_STREAM_END"];
  let text = "";
  for (let i = 0; ; i++) {
    const byte = __js2b_codec(MESSAGE, i);
    if (!byte) break;
    text += String.fromCharCode(byte);
  }
  if (code < 0) return ["Decompression failed", code, "ERR_" + text];
  const name = Object.keys(constants).find((key) => key.startsWith("ZSTD_error_") && constants[key] === code);
  return [text, code, name ?? "ZSTD_error_GENERIC"];
}

function invalid(ErrorType, code, message) {
  throw Object.assign(new ErrorType(message), { code });
}

class Codec {
  #id = 0;
  #open;
  constructor(mode, params, dictionary, pledged, strict) {
    if (pledged !== undefined) {
      if (typeof pledged !== "number") invalid(TypeError, "ERR_INVALID_ARG_TYPE", "pledgedSrcSize must be a number");
      if (!Number.isSafeInteger(pledged))
        invalid(RangeError, "ERR_OUT_OF_RANGE", "pledgedSrcSize must be a safe integer");
      if (pledged < 0) invalid(RangeError, "ERR_OUT_OF_RANGE", "pledgedSrcSize must be non-negative");
    }
    const settings = params.slice();
    this.#open = () => {
      const id = __js2b_codec(CREATE, mode);
      if (id) {
        try {
          if (dictionary) {
            send(dictionary);
            if (!__js2b_codec(DICTIONARY, 0)) throw new Error("Failed to load dictionary");
          }
          if (mode === constants.ZSTD_COMPRESS && pledged !== undefined && !__js2b_codec(PLEDGE, pledged))
            throw new Error("Could not set pledged src size");
          if (strict) __js2b_codec(STRICT, 1);
          for (let i = 0; i < settings.length; i++)
            if (settings[i] !== 0xffffffff && !__js2b_codec(PARAMETER + i, settings[i]))
              throw new Error("Setting parameter failed");
          return id;
        } catch (error) {
          __js2b_codec(CLOSE, 0);
          if (mode === constants.ZSTD_COMPRESS || mode === constants.ZSTD_DECOMPRESS)
            invalid(Error, "ERR_ZLIB_INITIALIZATION_FAILED", error.message);
        }
      }
      invalid(Error, "ERR_ZLIB_INITIALIZATION_FAILED", "Initialization failed");
    };
    this.#id = this.#open();
  }

  #select() {
    if (!__js2b_codec(SELECT, this.#id)) throw new Error("Closed compression stream");
  }

  run(flush, input, output) {
    this.#select();
    send(input);
    if (__js2b_codec(OUTPUT, output.length)) throw new RangeError("Cannot allocate codec output");
    const error = __js2b_codec(RUN, flush);
    if (error) return [0, 0, failure(error)];
    return [input.length - __js2b_codec(READ, 0), receive(output)];
  }

  params() {}

  reset() {
    this.#select();
    if (__js2b_codec(RESET_ERROR, 0))
      return [
        "Cannot reset a zstd stream with an incomplete frame; end the frame or discard the output produced so far",
        constants.ZSTD_error_stage_wrong,
        "ERR_ZLIB_INCOMPLETE_FRAME",
      ];
    this.close();
    this.#id = this.#open();
  }

  close() {
    if (this.#id && __js2b_codec(SELECT, this.#id)) __js2b_codec(CLOSE, 0);
    this.#id = 0;
  }
}

module.exports = { Codec };
