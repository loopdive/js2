var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function run() {
  const b = [];
  b[2] = 1;
  const a0 = b.slice();
  function f() {
    return Math.sqrt(4) * 1;
  }
  for (let i = 0; i; i++) {
    a0[i] = 97;
  } // never runs
  return f(); // RuntimeError: unreachable; JavaScript answers 2
}

try {
  __log(run(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
