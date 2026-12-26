var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test() {
  const keys = [];
  for (const k in { c: 1, a: 2 }) keys.push(k);
  keys.push(3);
  keys.push(1);
  return keys.reduce((acc, k) => acc + "", "").length; // node 0; wasi undefined
}

try {
  __log(test(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
