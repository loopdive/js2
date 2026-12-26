var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function f() {
  var a = [7, 8];
  return [Array.isArray(arguments), a["length"], arguments["length"]].join();
}
log(f(1, 2, 3));
