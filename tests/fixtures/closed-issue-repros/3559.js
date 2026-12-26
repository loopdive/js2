var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test() {
  var acc = 100;
  function bump(v) {
    return acc + v;
  }
  function inner(n) {
    if (n === 0) return acc;
    acc = bump(n - 1);
    return inner(n - 1);
  }
  function outer() {
    return inner(3);
  }
  return outer();
}

try {
  __log(test(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
