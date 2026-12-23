//| A type without a note is proven by the compiler alone.
// `+` on operands of unknown type, and a property read of an object literal.
function join(a: number, b: string): bigint | number | string { //| join(): one of these, held as any
                                                    //| a: known, but held as any
                                                    //| b: known, but held as any
  const pair: Record<string, any> = { x: a, y: b }; //| pair: known, but held as any
  return pair.x + pair.y;
}
join(1, "2");
