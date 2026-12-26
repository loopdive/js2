var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function* inner() {
  yield 1;
  return 9;
}
function* outer() {
  yield* inner();
  yield 5;
}
__log(Array.from(outer()).join(",")); // node "1,5"; standalone: WebAssembly.Module(): __module_init: array.set[2] expected f64, found externref

var out = __out;
