// A counted loop over a parameter that no call narrows, with a branch in its body.
function sum(n) {                //| func @sum(%0: externref n) -> f64 {
                                 //|   slot $total: f64
                                 //|   slot $i: f64
  let total = 0;                 //|   %1: f64 = const f64 0
                                 //|   slot.write %1 $total
  for (let i = 0; i < n; i++) {  //|   for.loop (%1) loopLabel=0
                                 //|   params {
                                 //|     %2: f64 = loop.param name=i
                                 //|   } cond {
                                 //|     %3: f64 = intrinsic js.number.unbox (%0)
                                 //|     %4: bool = binary f64.lt %2, %3
    if (i % 2 === 0) total += i; //|   } body {
                                 //|     %5: i64 = unary i64.trunc_f64_s %2
                                 //|     %6: i64 = const i64 2n
                                 //|     %7: i64 = binary i64.rem_s %5, %6
                                 //|     %8: i32 = unary i32.wrap_i64 %7
                                 //|     %9: i32 = const i32 0
                                 //|     %10: bool = binary i32.eq %8, %9
                                 //|     if.stmt %10
                                 //|     then {
                                 //|       %11: f64 = slot.read $total
                                 //|       %12: f64 = binary f64.add %11, %2
                                 //|       slot.write %12 $total
    else total -= 1;             //|     } else {
                                 //|       %13: f64 = slot.read $total
                                 //|       %14: f64 = const f64 1
                                 //|       %15: f64 = binary f64.sub %13, %14
                                 //|       slot.write %15 $total
                                 //|     }
                                 //|   } update {  <- line 4
                                 //|     %16: f64 = const f64 1
                                 //|     %17: f64 = binary f64.add %2, %16
                                 //|   } condValue=%4 nexts=(%17)
  }
  return total;                  //|   %18: f64 = slot.read $total
                                 //|   return %18
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: f64 = const f64 10
                                 //|   %1: externref = intrinsic js.number.box (%0)
                                 //|   %2: f64 = call @sum (%1)
                                 //|   return
                                 //| }
