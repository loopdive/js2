// Compresses a file and prints its checksums, without holding it in memory: node pack.js <file>
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

/** Passes everything on unchanged, and knows its size and checksum at the end. */
class Meter extends Transform {
  bytes = 0;
  #hash = createHash("sha256");

  _transform(chunk, _encoding, done) {
    this.bytes += chunk.length;
    this.#hash.update(chunk);
    done(null, chunk);
  }
  _flush(done) {
    this.checksum = this.#hash.digest("hex");
    done();
  }
}

const [file] = process.argv.slice(2);
if (!file) {
  console.error("Usage: node pack.js <file>");
  process.exit(1);
}

const [original, packed, unpacked] = [new Meter(), new Meter(), new Meter()];
await pipeline(createReadStream(file), original, createGzip({ level: 9 }), packed, createWriteStream(`${file}.gz`));
await pipeline(createReadStream(`${file}.gz`), createGunzip(), unpacked.resume());

const share = ((packed.bytes / original.bytes) * 100).toFixed(1);
console.log(`${file}     ${original.bytes} bytes  sha256 ${original.checksum}`);
console.log(`${file}.gz  ${packed.bytes} bytes  sha256 ${packed.checksum}`);
console.log(`${share} % of the size, ${unpacked.checksum === original.checksum ? "unpacks to the same" : "BROKEN"}`);
