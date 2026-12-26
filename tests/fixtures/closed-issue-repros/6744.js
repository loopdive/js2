function f() {
  var s = "ab";
  function w() {
    s = "abcd";
  }
  w();
  return s.length + 1;
}
var out = "" + f();
