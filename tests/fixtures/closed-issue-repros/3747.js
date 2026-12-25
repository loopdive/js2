var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
var obj = { fn: null };
obj.fn = function inner() {
  return 42;
};

function t1() {
  return typeof obj.fn;
} // expect "function", got "object"
function t2() {
  return obj.fn();
} // expect 42, got: throws "null is not a function"

try {
  __log(t1(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(t2(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
