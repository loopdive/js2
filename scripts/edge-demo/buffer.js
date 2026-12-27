// The part of Node's Buffer that the server of the page /demos/edge/ uses. Its texts are UTF-8 or latin1.
import { bytesOf, utf8 } from "node-lib:lean/http/bytes";

export class Buffer extends Uint8Array {
  static byteLength(text) {
    return utf8(text).length;
  }
  static from(text, encoding) {
    const bytes = encoding === "latin1" ? text : utf8(text);
    const buffer = new Buffer(bytes.length);
    for (let index = 0; index < bytes.length; index++) buffer[index] = bytes.charCodeAt(index);
    return buffer;
  }
  static concat(parts) {
    const buffer = new Buffer(parts.reduce((length, part) => length + part.length, 0));
    let at = 0;
    for (const part of parts) {
      buffer.set(part, at);
      at += part.length;
    }
    return buffer;
  }
  toString() {
    // `escape` writes every byte as %xx, which `decodeURIComponent` reads as UTF-8.
    return decodeURIComponent(escape(bytesOf(this)));
  }
}
