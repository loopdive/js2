// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What `fs.promises.open` gives a descriptor to, and what an answer of HTTP/2 reads a file with (`src/node_file.cc`). */
const { library } = requireBuiltin;
const files = library.internalBinding("fs/files");
const { kUsePromises, answer } = library.internalBinding("fs/answers");
const { StreamBase } = library.internalBinding("net/stream-base");
const { UV_EOF } = library.internalBinding("uv");
const LONGEST_READ = 65536;

module.exports.FileHandle = class FileHandle extends StreamBase {
  /** Where the next bytes lie, or where the descriptor stands, and how many are left; negative for all. */
  #position;
  #left;
  #isReading = false;

  constructor(descriptor, offset = -1, length = -1) {
    super();
    this.fd = descriptor;
    this.#position = offset < 0 ? undefined : offset;
    this.#left = length < 0 ? Infinity : length;
  }
  close() {
    const descriptor = this.releaseFD();
    return library.internalBinding("fs").close(descriptor, kUsePromises);
  }
  closeSync() {
    library.internalBinding("fs").close(this.releaseFD());
  }
  releaseFD() {
    const { fd } = this;
    this.fd = -1;
    return fd;
  }

  readStart(size = LONGEST_READ) {
    if (this.#isReading) return 0;
    this.#isReading = true;
    this.#read(size);
    return 0;
  }
  readStop() {
    this.#isReading = false;
    return 0;
  }
  /** How many bytes there are, or an error. */
  #fill(part) {
    if (part.length === 0) return 0;
    try {
      return answer([], "read", [], () => files.read(this.fd, part, this.#position));
    } catch (error) {
      return error.errno;
    }
  }
  #read(size) {
    this.complete(() => {
      if (!this.#isReading) return;
      const part = new Uint8Array(Math.min(size, LONGEST_READ, this.#left));
      const count = this.#fill(part);
      if (count < 0) return this.give(count);
      if (this.#position !== undefined) this.#position += count;
      this.#left -= count;
      this.bytesRead += count;
      this.give(count || UV_EOF, count === 0 ? undefined : part.subarray(0, count));
      if (this.#isReading) this.#read(size);
    });
  }
};
