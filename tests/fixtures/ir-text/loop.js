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
                                 //|     %5: f64 = const f64 2
                                 //|     %6: i32 = const i32 1
                                 //|     %7: f64 = const f64 -9223372036854776000
                                 //|     %8: i32 = binary f64.ge %2, %7
                                 //|     %9: f64 = const f64 9223372036854776000
                                 //|     %10: i32 = binary f64.lt %2, %9
                                 //|     %11: i32 = binary i32.and %6, %8
                                 //|     %12: i32 = binary i32.and %11, %10
                                 //|     %13: f64 = if %12
                                 //|     then {
                                 //|       %14: i64 = unary i64.trunc_f64_s %2
                                 //|       %15: i64 = const i64 2n
                                 //|       %16: i64 = binary i64.rem_s %14, %15
                                 //|       %17: f64 = unary f64.convert_i64_s %16
                                 //|       %18: f64 = binary f64.copysign %17, %2
                                 //|     } else {
                                 //|       %19: f64 = call @__fmod (%2, %5)
                                 //|     } thenValue=%18 elseValue=%19
                                 //|     %20: bool = binary f64.eq %13, %1
                                 //|     if.stmt %20
                                 //|     then {
                                 //|       %21: f64 = slot.read $total
                                 //|       %22: f64 = binary f64.add %21, %2
                                 //|       slot.write %22 $total
    else total -= 1;             //|     } else {
                                 //|       %23: f64 = slot.read $total
                                 //|       %24: f64 = const f64 1
                                 //|       %25: f64 = binary f64.sub %23, %24
                                 //|       slot.write %25 $total
                                 //|     }
                                 //|   } update {  <- line 4
                                 //|     %26: f64 = const f64 1
                                 //|     %27: f64 = binary f64.add %2, %26
                                 //|   } condValue=%4 nexts=(%27)
  }
  return total;                  //|   %28: f64 = slot.read $total
                                 //|   return %28
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: f64 = const f64 10
                                 //|   %1: externref = intrinsic js.number.box (%0)
                                 //|   %2: f64 = call @sum (%1)
                                 //|   return
                                 //| }
