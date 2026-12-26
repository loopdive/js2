var current = "module";
function make() {
  var current = "outer";
  function read() {
    return current;
  }
  function write(v) {
    current = v;
  }
  function near() {
    var read = "local";
    var current = 7;
    write("changed");
    return read + current;
  }
  function through() {
    var current = "shadow";
    return read() + near() + read() + current;
  }
  return through();
}
var out = make() + "|" + current;
