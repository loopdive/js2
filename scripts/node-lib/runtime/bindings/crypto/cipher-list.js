// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The ciphers that js2 has, by the names that OpenSSL gives them, and what Node tells about each. */
const { failure } = requireBuiltin.library.internalBinding("crypto/bytes");

const isTagOfCcm = (length) => length >= 4 && length <= 16 && length % 2 === 0;
const isTagOfGcm = (length) => length === 4 || length === 8 || (length >= 12 && length <= 16);
/** The `ivLength` alone, for a cipher that knows no other. */
const onlyLength = ({ ivLength }) => ({ ivLength, isStart: (length) => length === ivLength });

/** What the modes of ciphers of blocks have of their own; those with `isTag` prove the message with a tag. */
const MODES = {
  ecb: { isOfBlocks: true, ...onlyLength({ ivLength: 0 }) },
  cbc: { isOfBlocks: true },
  ctr: {},
  ofb: {},
  cfb: {},
  cfb8: { mode: "cfb" },
  gcm: { ivLength: 12, isStart: (length) => length >= 1 && length <= 128, isTag: isTagOfGcm },
  ccm: { ivLength: 12, isStart: (length) => length >= 7 && length <= 13, isTag: isTagOfCcm },
  ocb: {
    isOfBlocks: true,
    ivLength: 12,
    isStart: (length) => length >= 1 && length <= 15,
    isTag: (length) => length >= 1 && length <= 16,
  },
  wrap: { blockSize: 8, ...onlyLength({ ivLength: 8 }) },
  "wrap-pad": { blockSize: 8, ...onlyLength({ ivLength: 4 }), mode: "wrap" },
};

/** `family` tells what turns the single blocks. */
function ofBlocks(family, blockLength, keyLength, kind, name, nid) {
  const { isOfBlocks, ...own } = MODES[kind];
  const blockSize = isOfBlocks ? blockLength : 1;
  return {
    family,
    kind,
    mode: kind,
    name,
    nid,
    blockSize,
    keyLength,
    ...onlyLength({ ivLength: blockLength }),
    ...own,
  };
}

/** OpenSSL's numbers for the modes of AES with keys of 128, 192 and 256 bits. */
const AES_NUMBERS = {
  ecb: [418, 422, 426],
  cbc: [419, 423, 427],
  ofb: [420, 424, 428],
  cfb: [421, 425, 429],
  cfb8: [653, 654, 655],
  ctr: [904, 905, 906],
  gcm: [895, 898, 901],
  ccm: [896, 899, 902],
  ocb: [958, 959, 960],
  wrap: [788, 789, 790],
  "wrap-pad": [897, 900, 903],
};
const LONG_NAMES = ["gcm", "ccm", "wrap", "wrap-pad"];

/** All names of a mode of AES, the one that Node tells first. */
function namesOfAes(kind, bits) {
  const names = [`aes-${bits}-${kind}`];
  if (LONG_NAMES.includes(kind)) names.unshift(`id-aes${bits}-${kind}`);
  if (kind.startsWith("wrap")) names.push(`aes${bits}-${kind}`);
  if (kind === "cbc") names.push(`aes${bits}`);
  return names;
}

function listed() {
  const ciphers = new Map();
  const add = (cipher, ...names) => {
    for (const name of names) ciphers.set(name, cipher);
  };
  for (const [kind, numbers] of Object.entries(AES_NUMBERS))
    [128, 192, 256].forEach((bits, index) => {
      const names = namesOfAes(kind, bits);
      add(ofBlocks("aes", 16, bits / 8, kind, names[0], numbers[index]), ...names);
    });
  add(ofBlocks("des", 8, 24, "cbc", "des-ede3-cbc", 44), "des-ede3-cbc", "des3");
  add(ofBlocks("des", 8, 24, "ecb", "des-ede3", 33), "des-ede3", "des-ede3-ecb");
  const stream = (name, nid, ivLength, own) =>
    add({ kind: name, mode: "stream", name, nid, keyLength: 32, ...onlyLength({ ivLength }), ...own }, name);
  stream("chacha20", 1019, 16);
  stream("chacha20-poly1305", 1018, 12, { isTag: (length) => length >= 1 && length <= 16, tagLength: 16 });
  return ciphers;
}

let list;
const ciphers = () => (list ??= listed());
const cipherNamed = (name) => ciphers().get(name.toLowerCase());
function knownCipher(name) {
  const cipher = cipherNamed(name);
  if (cipher === undefined) throw failure(new Error("Unknown cipher"), "ERR_CRYPTO_UNKNOWN_CIPHER");
  return cipher;
}
const cipherNumbered = (number) => [...ciphers().values()].find(({ nid }) => nid === number);

function getCipherInfo(info, nameOrNumber, keyLength, ivLength) {
  const cipher = typeof nameOrNumber === "string" ? cipherNamed(nameOrNumber) : cipherNumbered(nameOrNumber);
  if (cipher === undefined || (keyLength ?? cipher.keyLength) !== cipher.keyLength) return undefined;
  const { kind, mode, name, nid, blockSize, isStart } = cipher;
  // Node lets OpenSSL judge all but this one.
  if (ivLength !== undefined && kind !== "gcm" && !isStart(ivLength)) return undefined;
  Object.assign(info, { mode, name, nid });
  if (blockSize !== undefined) info.blockSize = blockSize;
  const startLength = ivLength ?? cipher.ivLength;
  if (startLength !== 0) info.ivLength = startLength;
  return Object.assign(info, { keyLength: cipher.keyLength });
}

module.exports = { cipherNamed, getCipherInfo, getCiphers: () => [...ciphers().keys()].sort(), knownCipher };
