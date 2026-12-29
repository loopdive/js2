// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The byte transfer behind copyFile, cp and cpSync, for both file systems.
const { library } = requireBuiltin;
const files = library.internalBinding("fs/files");
const { isDirectory, refuse } = library.internalBinding("fs/nodes");
const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, COPYFILE_EXCL, COPYFILE_FICLONE_FORCE } =
  library.internalBinding("constants").fs;
const COPY_SIZE = 1 << 16;

function withDescriptor(descriptor, work) {
  try {
    return work(descriptor);
  } finally {
    files.close(descriptor);
  }
}

function sameFile(from, to) {
  return from.number === to.number && from.device === to.device;
}

// Test the open descriptors before truncation, including when a link
// or a second name for the file led to the same inode.
function copyBytes(source, copy, scratch) {
  const from = files.statOf(source);
  const to = files.statOf(copy);
  if (sameFile(from, to)) return;
  files.truncate(copy, 0);
  const part = scratch ?? new Uint8Array(COPY_SIZE);
  for (let size = files.read(source, part); size > 0; size = files.read(source, part))
    files.write(copy, part.subarray(0, size));
}

function transfer(path, dest, mode, scratch) {
  const source = files.stat(path);
  if (isDirectory(source)) refuse("EISDIR");
  if (mode & COPYFILE_FICLONE_FORCE) refuse("ENOTSUP");
  const isNew = mode & COPYFILE_EXCL ? O_EXCL : 0;
  withDescriptor(files.open(path, O_RDONLY), (input) =>
    withDescriptor(files.open(dest, O_WRONLY | O_CREAT | isNew, source.mode), (output) =>
      copyBytes(input, output, scratch),
    ),
  );
}

const seconds = ([whole, nanos]) => whole + nanos / 1e9;

// Node's native cp path restores the mode after the copy and reads the
// source timestamps *after* reading the bytes, which can change atime.
function copyRegular(src, dest, mode, preserveTimestamps, scratch) {
  transfer(src, dest, mode, scratch);
  const source = files.stat(src);
  const target = files.stat(dest);
  if (source.mode !== target.mode) files.setMode(target, source.mode);
  if (preserveTimestamps) files.setTimes(target, seconds(source.accessed), seconds(source.modified));
}

module.exports = { sameFile, copyRegular, COPY_SIZE, copyFile: (src, dest, mode) => transfer(src, dest, mode) };
