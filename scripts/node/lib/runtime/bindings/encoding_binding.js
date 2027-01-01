// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The binding `buffer` knows UTF-8, and the parser of the binding `url` what a host is.
const { library } = requireBuiltin;
module.exports.toASCII = (host) => library.internalBinding("url").domainToASCII(host);
module.exports.toUnicode = (host) => library.internalBinding("url").domainToUnicode(host);

module.exports.encodeUtf8String = function encodeUtf8String(text) {
  const { byteLengthUtf8, utf8WriteStatic } = library.internalBinding("buffer");
  const bytes = new Uint8Array(byteLengthUtf8(text));
  utf8WriteStatic(bytes, text);
  return bytes;
};
/** How many UTF-16 units of the text `encodeInto` read, and how many bytes it wrote. */
module.exports.encodeIntoResults = new Uint32Array(2);
module.exports.encodeInto = function encodeInto(text, target) {
  const { utf8Slice, utf8WriteStatic } = library.internalBinding("buffer");
  const written = utf8WriteStatic(target, text);
  module.exports.encodeIntoResults.set([utf8Slice(target, 0, written).length, written]);
};
module.exports.decodeUTF8 = function decodeUTF8(input, ignoreBom, fatal) {
  const { codes } = requireBuiltin("internal/errors");
  const { isAnyArrayBuffer } = requireBuiltin("internal/util/types");
  if (!ArrayBuffer.isView(input) && !isAnyArrayBuffer(input))
    throw new codes.ERR_INVALID_ARG_TYPE("list", ["SharedArrayBuffer", "ArrayBuffer", "ArrayBufferView"], input);
  const { isUtf8, utf8Slice } = library.internalBinding("buffer");
  if (fatal && !isUtf8(input)) throw new codes.ERR_ENCODING_INVALID_ENCODED_DATA("utf-8", undefined);
  const text = utf8Slice(ArrayBuffer.isView(input) ? input : new Uint8Array(input));
  return !ignoreBom && text.startsWith("\ufeff") ? text.slice(1) : text;
};
absent(module.exports, ["decodeWindows1252"]);
