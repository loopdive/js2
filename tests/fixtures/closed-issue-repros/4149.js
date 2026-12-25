var m = { exports: {} };
var e = m.exports;
e.f = function () {
  return 42;
};
var a = m.exports;
(function (exports) {
  exports.parse = function (x) {
    return x + 1;
  };
})(m.exports);
var out = a.f() + "|" + m.exports.parse(1) + "|" + a.parse(2);
