// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Bytes as text in the encodings that most texts have, by way of the memory that a command shares with its host.
const { decode } = requireBuiltin.library.internalBinding("wasi");

function charactersOf(bytes, mask) {
  const characters = decode(bytes, "latin1");
  if (mask === 255) return characters;
  let text = "";
  for (let i = 0; i < characters.length; i++) text += String.fromCharCode(characters.charCodeAt(i) & mask);
  return text;
}

module.exports = { charactersOf, utf8Of: (bytes) => decode(bytes, "utf8") };
