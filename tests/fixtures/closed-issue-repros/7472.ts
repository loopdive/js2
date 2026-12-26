function l(x: Uint8Array | Float64Array) {
  return x.byteLength;
}
const b = new BigInt64Array(2);
const s = new Uint8Array(8).subarray(2, 5);
var out = "" + b.byteLength + "," + s.byteLength + "," + l(new Float64Array(2)) + "," + l(new Uint8Array(3));
const ab = new ArrayBuffer(8);
const d: Uint8Array | undefined = new Uint8Array(ab);
ab.transfer();
out += "," + d?.length;
