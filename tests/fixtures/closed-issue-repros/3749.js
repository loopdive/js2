var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function inlineHeterogeneous() {
  var arr = [{ a: true }, { c: true, d: false }];
  var out = "";
  for (var i = 0; i < arr.length; i++) {
    var obj = arr[i];
    for (var k in obj) {
      if (obj[k]) {
        if (out) out += " ";
        out += k;
      }
    }
  }
  return out;
}

try {
  __log(inlineHeterogeneous(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
