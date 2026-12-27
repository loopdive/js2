// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10122) What tests do with SharedArrayBuffers, for programs of js2 and for the engine that runs the tests.

/** Functions that say as a text what came of it. */
export const ACCESSES = `
  function text(a) { let s = ""; for (let i = 0; i < a.length; i++) s += a[i] + ","; return s; }
  function thrown(f) { try { f(); return "none"; } catch (error) { return error.name; } }
  function accesses() {
    const shared = new SharedArrayBuffer(64);
    const own = new Uint8Array(24).map((_, i) => i * 11);
    const bytes = new Uint8Array(shared), said = [];
    bytes.set(own, 3);
    said.push(text(bytes), text(new Uint8Array(shared.slice(2, 9))));
    bytes.copyWithin(5, 3, 20);
    said.push(text(bytes));
    bytes.copyWithin(1, 6, 30);
    said.push(text(bytes), bytes.indexOf(99), bytes.lastIndexOf(0), bytes.includes(250), bytes.indexOf(77, 12));
    const back = new Uint8Array(40);
    back.set(bytes.subarray(4, 30), 2);
    said.push(text(back));
    const words = new Int16Array(shared, 8, 12);
    words.fill(-1234, 2, 9);
    said.push(text(words), text(bytes), words.indexOf(-1234), words.lastIndexOf(-1234));
    const view = new DataView(shared, 5);
    view.setFloat64(3, Math.PI);
    view.setInt32(13, -5, true);
    view.setBigUint64(21, 2n ** 63n + 7n, true);
    said.push(view.getFloat64(3), view.getInt32(13), view.getInt32(13, true), String(view.getBigInt64(21)), text(bytes));
    const floats = new Float64Array(shared);
    floats[7] = -0.1;
    floats[1] = NaN;
    said.push(floats[7], floats.indexOf(NaN), floats.includes(NaN));
    said.push(text(bytes.subarray(0, 5)), text([...bytes].reverse()), bytes.toSorted((a, b) => b - a)[0]);
    const big = new BigInt64Array(shared);
    big[2] = -3n;
    said.push(String(big[2]), String(Atomics.add(big, 2, 5n)), String(Atomics.compareExchange(big, 2, 2n, 9n)));
    said.push(String(Atomics.compareExchange(big, 2, 2n, 1n)), String(Atomics.exchange(big, 2, -(2n ** 63n))), String(big[2]));
    const small = new Int8Array(shared);
    small[0] = 127;
    said.push(Atomics.add(small, 0, 300), Atomics.compareExchange(small, 0, 171 - 256, 4), Atomics.load(small, 0));
    said.push(Atomics.exchange(small, 0, Infinity), small[0], Atomics.store(small, 0, 257.5), small[0]);
    said.push(Atomics.and(small, 0, 3), Atomics.or(small, 0, 24), Atomics.xor(small, 0, -1), Atomics.sub(small, 0, 200), small[0]);
    said.push(Atomics.add(new Int32Array(2), 1, 7), Atomics.notify(new Int32Array(2), 0));
    return said.join("|");
  }
  function letters() {
    const bytes = new Uint8Array(new SharedArrayBuffer(16));
    bytes.setFromHex("00ff10fe");
    const { read, written } = bytes.subarray(5).setFromBase64("+/+/AQI=");
    return [bytes.toHex(), bytes.subarray(1, 12).toBase64(), read, written].join("|");
  }
  function lengths() {
    const buffer = new SharedArrayBuffer(4, { maxByteLength: 20 }), all = new Uint8Array(buffer), said = [];
    const part = new Uint8Array(buffer, 1, 2), view = new DataView(buffer, 2);
    said.push(buffer.byteLength, buffer.maxByteLength, buffer.growable, all.length, view.byteLength);
    buffer.grow(16);
    all[15] = 9;
    said.push(buffer.byteLength, all.length, part.length, view.byteLength, text(all));
    said.push(thrown(() => buffer.grow(15)), thrown(() => buffer.grow(21)), thrown(() => buffer.grow(16)));
    const fixed = new SharedArrayBuffer(8);
    said.push(fixed.growable, fixed.maxByteLength, fixed.byteLength, new SharedArrayBuffer(0).byteLength);
    said.push(thrown(() => new SharedArrayBuffer(4, { maxByteLength: 3 })), thrown(() => new Int32Array(fixed, 4, 2)));
    said.push(thrown(() => fixed.slice.call(new ArrayBuffer(8))), Object.prototype.toString.call(fixed));
    return said.join("|");
  }
  function names() {
    const one = new SharedArrayBuffer(8, { maxByteLength: 16 }), said = [];
    const two = __js2wasm_shared_buffer_named(__js2wasm_shared_buffer_name(one));
    new Uint8Array(one)[3] = 7;
    one.grow(12);
    said.push(one === two, two instanceof SharedArrayBuffer, two.byteLength, two.growable, new Uint8Array(two)[3]);
    said.push(thrown(() => __js2wasm_shared_buffer_name(new ArrayBuffer(8))), thrown(() => __js2wasm_shared_buffer_name(1)));
    return said.join("|");
  }`;

/** The same functions in this engine. */
export const inEngine = new Function(
  `const buffers = [];
  const __js2wasm_shared_buffer_named = (name) => {
    return structuredClone(buffers[name]);
  };
  const __js2wasm_shared_buffer_name = (buffer) => {
    Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength").get.call(buffer);
    return buffers.push(buffer) - 1;
  };
  ${ACCESSES}
  return { accesses, lengths, names };`,
)() as Record<string, () => string>;
