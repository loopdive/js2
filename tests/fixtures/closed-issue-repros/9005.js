var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
try {
  const z = 0n;
  __log(String(1n / z));
} catch (e) {
  __log(e.name, 0, 0);
}

var out = __out;
