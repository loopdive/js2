// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Gives the outputs of a program without a system a `write`. `print` takes whole lines only: what comes after the last
 * one waits for its end, or for `flush`, which this answers. A character whose bytes come in two parts is lost.
 */
module.exports = function printed(requireBuiltin, print) {
  const { process } = requireBuiltin.library;
  const bytesOf = (chunk, encoding) => {
    const { Buffer } = requireBuiltin("buffer");
    return typeof chunk === "string"
      ? Buffer.from(chunk, encoding)
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  };
  const flushes = [process.stdout, process.stderr].map((output) => {
    let rest = "";
    output.write = (chunk, encoding, callback = encoding) => {
      const isPlain = typeof chunk === "string" && (typeof encoding !== "string" || encoding === "utf8");
      rest += isPlain ? chunk : bytesOf(chunk, encoding).toString();
      const end = rest.lastIndexOf("\n");
      if (end >= 0) print(rest.slice(0, end));
      rest = rest.slice(end + 1);
      if (typeof callback === "function") process.nextTick(callback);
      return true;
    };
    return () => {
      if (rest !== "") print(rest);
      rest = "";
    };
  });
  return () => flushes.forEach((flush) => flush());
};
