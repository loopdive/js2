// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What the files in memory (`files.js`) and those of a WASI host (`wasi/bindings/fs/files.js`) have in common. */
const { S_IFMT, S_IFDIR, S_IFLNK, S_IFSOCK } = requireBuiltin.library.internalBinding("constants").fs;
const BLOCK_SIZE = 4096;

/** What Linux refuses, by the name of the error. */
class Refusal {
  constructor(code) {
    this.code = code;
  }
}

const typeOf = (node) => node.mode & S_IFMT;

Object.assign(module.exports, {
  BLOCK_SIZE,
  SECTOR_SIZE: 512,
  MOST_LINKS: 40,
  directoryTypes: { S_IFDIR, S_IFLNK, S_IFSOCK },
  Refusal,
  refuse(code) {
    throw new Refusal(code);
  },

  typeOf,
  isDirectory: (node) => typeOf(node) === S_IFDIR,
  isLink: (node) => typeOf(node) === S_IFLNK,

  textOf: (path) => (typeof path === "string" ? path : requireBuiltin("buffer").Buffer.from(path).toString()),
  namesIn: (path) => path.split("/").filter((name) => name !== "" && name !== "."),

  /** The state of `node` in the order of `StatsBase` (`FsStatsOffset`), as `TypedArray` holds it. */
  statsOf({ device, mode, links, uid, gid, number, accessed, modified, changed, born }, size, blocks, isBigint) {
    const fields = [device, mode, links, uid, gid, 0, BLOCK_SIZE, number, size, blocks];
    fields.push(...accessed, ...modified, ...changed, ...born);
    return isBigint ? BigInt64Array.from(fields, BigInt) : Float64Array.from(fields, Number);
  },
});
