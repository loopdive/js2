function g() {
  function f() {
    return 1;
  }
  var f = function () {
    return 2;
  };
  return f();
}
var out = "" + g();
