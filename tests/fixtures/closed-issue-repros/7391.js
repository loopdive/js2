var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
var g = 3;
g = function (a) {
  return a + 1;
};
var r;
(function () {
  r = g(1);
})();
__log(r, 2);

var out = __out;
