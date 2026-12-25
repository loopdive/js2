function k() {
  return "o";
}
function f() {
  function k() {
    return "i";
  }
  return k();
}
var out = f() + k();
