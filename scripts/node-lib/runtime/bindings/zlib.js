// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Node's C++ over zlib (`ZlibStream` in `src/node_zlib.cc`) over deflate, Brotli and Zstandard. */
const { library } = requireBuiltin;
const { crc32 } = library.internalBinding("compression/checksums");
const { BitReader } = library.internalBinding("compression/bit-reader");
const { Compressor } = library.internalBinding("compression/compressor");
const { DataError, DictionaryNeeded } = library.internalBinding("compression/data-error");
const { Decompressor } = library.internalBinding("compression/decompressor");
const constants = library.internalBinding("zlib/constants");
const { Z_NO_FLUSH, Z_FINISH, Z_NEED_DICT, Z_STREAM_ERROR, Z_DATA_ERROR, Z_BUF_ERROR } = constants;

/** The container that each mode writes. */
const WRITTEN = { [constants.DEFLATE]: "zlib", [constants.GZIP]: "gzip", [constants.DEFLATERAW]: "raw" };
/** The container that each mode reads; `UNZIP` reads the one it finds. */
const READ = { [constants.INFLATE]: "zlib", [constants.GUNZIP]: "gzip", [constants.INFLATERAW]: "raw" };

/** What an error of the data is to Node: its text, number and name. */
function report(error) {
  if (error instanceof DataError) return [error.message, Z_DATA_ERROR, "Z_DATA_ERROR"];
  if (!(error instanceof DictionaryNeeded)) throw error;
  return [error.message, Z_NEED_DICT, "Z_NEED_DICT"];
}

/** So much input is packed at once, so that no more waits than the output soon has room for. */
const PART = 65536;

/**
 * Both directions `run(flush, input, output)`: how much of `input` they left, how much of `output` they filled, and what
 * is wrong, if anything is.
 */
class Packing {
  #make;
  #compressor;
  #isGzip;
  #hasWritten = false;
  constructor(container, options, dictionary) {
    this.#isGzip = container === "gzip";
    this.#make = (level, strategy) => {
      const compressor = new Compressor(container, { ...options, level, strategy });
      // A message of gzip has no place to name a dictionary.
      if (dictionary && !this.#isGzip) compressor.setDictionary(dictionary);
      return compressor;
    };
    this.#compressor = this.#make(options.level, options.strategy);
  }
  run(flush, input, output) {
    const compressor = this.#compressor;
    if (compressor.isFinished) {
      if (flush !== Z_FINISH) return [input.length, 0, ["stream error", Z_STREAM_ERROR, "Z_STREAM_ERROR"]];
      if (input.length > 0) return [input.length, 0, ["buffer error", Z_BUF_ERROR, "Z_BUF_ERROR"]];
    }
    let read = 0;
    while (compressor.waiting < output.length) {
      const end = Math.min(read + PART, input.length);
      compressor.write(input.subarray(read, end), end === input.length ? flush : Z_NO_FLUSH);
      read = end;
      if (read === input.length) break;
    }
    const written = compressor.take(output);
    this.#hasWritten ||= written > 0;
    return [input.length - read, written];
  }
  params(level, strategy) {
    if (!this.#isGzip) this.#compressor.setParameters(level, strategy);
  }
  /** Answers what is wrong, if anything is. */
  reset() {
    const { isFinished, waiting, level, strategy } = this.#compressor;
    if (this.#isGzip && this.#hasWritten && !(isFinished && waiting === 0)) {
      const text =
        "Cannot reset a gzip stream with an incomplete member; end the stream or start a new gzip compressor";
      return [text, Z_STREAM_ERROR, "ERR_ZLIB_INCOMPLETE_FRAME"];
    }
    this.#compressor = this.#make(level, strategy);
    this.#hasWritten = false;
    return undefined;
  }
}

class Unpacking {
  #make;
  #decompressor;
  #bits = new BitReader();
  #isSingle;
  /** Whether it reads a file of gzip, which may hold several messages. */
  #isGzip = false;
  constructor(container, windowBits, dictionary, isSingle) {
    this.#make = () => new Decompressor(container, windowBits, dictionary);
    this.#decompressor = this.#make();
    this.#isSingle = isSingle;
  }
  run(flush, input, output) {
    const bits = this.#bits;
    bits.open(input);
    let written = this.#decompressor.read(bits, output);
    // Another message may follow in the same file, or zeros that fill it up.
    while (this.#hasNext(input)) {
      this.#decompressor = this.#make();
      written += this.#decompressor.read(bits, output.subarray(written));
    }
    if (flush === Z_FINISH && written < output.length && !this.#decompressor.isFinished)
      return [bits.left, written, ["unexpected end of file", Z_BUF_ERROR, "Z_BUF_ERROR"]];
    return [bits.left, written];
  }
  #hasNext(input) {
    this.#isGzip ||= this.#decompressor.isGzip;
    const mayFollow = this.#isGzip && !this.#isSingle && this.#decompressor.isFinished;
    return mayFollow && this.#bits.left > 0 && input[this.#bits.at] !== 0;
  }
  params() {}
  reset() {
    this.#decompressor = this.#make();
    this.#bits = new BitReader();
  }
}

const NOTHING = new Uint8Array(0);
/** `bytes` is a view or a buffer. */
function viewOf(bytes, from = 0, length = bytes.byteLength) {
  const isView = ArrayBuffer.isView(bytes);
  return new Uint8Array(isView ? bytes.buffer : bytes, (isView ? bytes.byteOffset : 0) + from, length);
}

const copyOf = (dictionary) => (dictionary?.byteLength > 0 ? viewOf(dictionary).slice() : undefined);

class Stream {
  #direction;
  /** How much room was left behind the output, and how much input. */
  #state;
  #callback;
  #isBusy = false;

  start(direction, state, callback) {
    this.#direction = direction;
    this.#state = state;
    this.#callback = callback;
  }

  /** Whether it went well. */
  #run(flush, input, inputAt, inputLength, output, outputAt, outputLength) {
    const source = input ? viewOf(input, inputAt, inputLength) : NOTHING;
    let outcome;
    try {
      outcome = this.#direction.run(flush, source, viewOf(output, outputAt, outputLength));
    } catch (error) {
      outcome = [0, 0, report(error)];
    }
    const [left, written, failure] = outcome;
    if (failure) return this.#fail(failure);
    this.#state[0] = outputLength - written;
    this.#state[1] = left;
    return true;
  }

  #fail(failure) {
    this.onerror(...failure);
    return false;
  }

  writeSync(...write) {
    this.#run(...write);
  }

  /** Node gives this to another thread; here it has its turn behind what runs now. */
  write(...write) {
    this.#isBusy = true;
    library.internalBinding("timers").complete(() => {
      this.#isBusy = false;
      if (this.#run(...write)) this.#callback();
    });
  }

  params(level, strategy) {
    this.#direction.params(level, strategy);
  }

  reset() {
    if (this.#isBusy) throw new Error("Cannot reset zlib stream while a write is in progress");
    const failure = this.#direction.reset();
    if (failure) this.#fail(failure);
  }

  /** Lets go of what it holds; a write under way still ends, and asks for nothing more. */
  close() {
    if (this.#isBusy) library.internalBinding("timers").complete(() => this.close());
    else {
      this.#direction?.close?.();
      this.#direction = undefined;
    }
  }
}

class Zlib extends Stream {
  #mode;
  constructor(mode) {
    super();
    this.#mode = mode;
  }
  init(windowBits, level, memLevel, strategy, state, callback, dictionary, rejectsMore) {
    const known = copyOf(dictionary);
    const container = WRITTEN[this.#mode];
    const direction = container
      ? new Packing(container, { windowBits, level, memLevel, strategy }, known)
      : new Unpacking(READ[this.#mode], windowBits, known, rejectsMore === true);
    this.start(direction, state, callback);
  }
}

class Brotli extends Stream {
  #mode;
  constructor(mode) {
    super();
    this.#mode = mode;
  }
  init(params, state, callback, dictionary) {
    const { Codec } = library.internalBinding("zlib/codecs");
    this.start(new Codec(this.#mode, params, copyOf(dictionary)), state, callback);
  }
}

class Zstd extends Stream {
  init(params, pledged, state, callback, dictionary, strict) {
    const { Codec } = library.internalBinding("zlib/codecs");
    const mode = this instanceof ZstdCompress ? constants.ZSTD_COMPRESS : constants.ZSTD_DECOMPRESS;
    this.start(new Codec(mode, params, copyOf(dictionary), pledged, strict), state, callback);
  }
}
class ZstdCompress extends Zstd {}
class ZstdDecompress extends Zstd {}

module.exports = {
  Zlib,
  BrotliDecoder: class BrotliDecoder extends Brotli {},
  BrotliEncoder: class BrotliEncoder extends Brotli {},
  ZstdCompress,
  ZstdDecompress,
  crc32: (data, value) =>
    crc32(value, typeof data === "string" ? requireBuiltin("buffer").Buffer.from(data) : viewOf(data)),
};
