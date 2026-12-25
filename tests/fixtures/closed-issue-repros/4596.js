delete Array.prototype.fill;
var out = "" + Object.getOwnPropertyDescriptor(Array.prototype, "fill") + ("fill" in Array.prototype);
