// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) The classes of the Streams Standard that Node has as globals, apart from Node's texts, which load later. */

/** The module that has them too. */
export const WEB_STREAMS = "stream/web";

const withParts = (stream: string, ...parts: readonly string[]): readonly string[] => [
  stream,
  ...parts.map((part) => `${stream}${part}`),
];

export const WEB_STREAM_CLASSES = {
  /** Those that js2's own library has (`src/stdlib/web`). */
  own: [
    ...withParts("ReadableStream", "DefaultController", "DefaultReader"),
    ...withParts("WritableStream", "DefaultController", "DefaultWriter"),
  ],
  lacking: [
    "ReadableByteStreamController",
    "ReadableStreamBYOBReader",
    "ReadableStreamBYOBRequest",
    ...withParts("TransformStream", "DefaultController"),
    "ByteLengthQueuingStrategy",
    "CountQueuingStrategy",
    "TextDecoderStream",
    "TextEncoderStream",
    "CompressionStream",
    "DecompressionStream",
  ],
} as const;
