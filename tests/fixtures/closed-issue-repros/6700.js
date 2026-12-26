var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var d = new Date(0);
Object.defineProperty(d, "valueOf", { value: Number.prototype.valueOf });
try {
  d.valueOf();
  log("no");
} catch (e) {
  log(e instanceof TypeError);
}
