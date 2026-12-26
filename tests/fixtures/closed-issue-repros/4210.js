var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var err = new Error("m");
err.x = 7;
Object.defineProperty(err, "y", { value: 9, configurable: true });
log(err.x, err.y, err.hasOwnProperty("x"), Object.keys(err).join());
