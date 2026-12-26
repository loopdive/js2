function f() {
  let undefined = 5;
  var x = 5;
  return x === undefined;
}
var out = "" + f();
