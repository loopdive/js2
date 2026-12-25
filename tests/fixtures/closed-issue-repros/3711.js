var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function* inner() {
  yield "a";
  yield "b";
  return "inner-done";
}
function* outer() {
  const result = yield* inner();
  yield "c:" + result;
}
__log([...outer()].join(","));

var out = __out;
