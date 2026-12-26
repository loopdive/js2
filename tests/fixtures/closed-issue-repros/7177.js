var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
/** @returns {number} */ function subject() {
  return 0;
}
subject.f = function (m, k) {
  if (k === 9) return;
  throw m.length;
};
function run() {
  try {
    subject.f([1, 2], 0);
  } catch (e) {
    return typeof e === "number" ? e : e === undefined ? -3 : -2;
  }
  return -9;
}

try {
  __log(run(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
