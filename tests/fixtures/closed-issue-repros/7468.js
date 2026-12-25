function f(x) {
  return x.byteLength;
}
var out = "" + f(new ArrayBuffer(3)) + f(new Uint16Array(2));
