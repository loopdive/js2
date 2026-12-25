var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function f() {
  {
    let a = 1;
    const b = 2;
    class C {}
    function g() {
      return 1;
    }
  }
  return [typeof a, typeof b, typeof C].join();
}
log(f());
