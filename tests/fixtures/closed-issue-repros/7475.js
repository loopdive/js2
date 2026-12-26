var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test() {
  var out = "";
  var o = { b: 1, 2: 1, a: 1, 1: 1, 10: 1 };
  for (var k in o) out += k + ",";
  return out;
}

try {
  __log(test(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
