// A counted loop over a parameter that no call narrows, with a branch in its body.
function sum(n) {                //| func @sum(%0: externref n) -> f64 {
                                 //|   slot $total: f64
                                 //|   slot $i: f64
  let total = 0;                 //|   %1: f64 = const f64 0
                                 //|   slot.write %1 $total
  for (let i = 0; i < n; i++) {  //|   %2: f64 = const f64 0
                                 //|   for.loop (%2) loopLabel=0
                                 //|   params {
                                 //|     %3: f64 = loop.param name=i
                                 //|   } cond {
                                 //|     %4: f64 = intrinsic js.number.unbox (%0)
                                 //|     %5: bool = binary f64.lt %3, %4
    if (i % 2 === 0) total += i; //|   } body {
                                 //|     %6: f64 = const f64 2
                                 //|     %7: i32 = const i32 1
                                 //|     %8: f64 = const f64 -9223372036854776000
                                 //|     %9: i32 = binary f64.ge %3, %8
                                 //|     %10: f64 = const f64 9223372036854776000
                                 //|     %11: i32 = binary f64.lt %3, %10
                                 //|     %12: i32 = binary i32.and %7, %9
                                 //|     %13: i32 = binary i32.and %12, %11
                                 //|     %14: f64 = if %13
                                 //|     then {
                                 //|       %15: i64 = unary i64.trunc_f64_s %3
                                 //|       %16: i64 = const i64 2n
                                 //|       %17: i64 = binary i64.rem_s %15, %16
                                 //|       %18: f64 = unary f64.convert_i64_s %17
                                 //|       %19: f64 = binary f64.copysign %18, %3
                                 //|     } else {
                                 //|       %20: f64 = call @__fmod (%3, %6)
                                 //|     } thenValue=%19 elseValue=%20
                                 //|     %21: f64 = const f64 0
                                 //|     %22: bool = binary f64.eq %14, %21
                                 //|     if.stmt %22
                                 //|     then {
                                 //|       %23: f64 = slot.read $total
                                 //|       %24: f64 = binary f64.add %23, %3
                                 //|       slot.write %24 $total
    else total -= 1;             //|     } else {
                                 //|       %25: f64 = slot.read $total
                                 //|       %26: f64 = const f64 1
                                 //|       %27: f64 = binary f64.sub %25, %26
                                 //|       slot.write %27 $total
                                 //|     }
                                 //|   } update {  <- line 4
                                 //|     %28: f64 = const f64 1
                                 //|     %29: f64 = binary f64.add %3, %28
                                 //|   } condValue=%5 nexts=(%29)
  }
  return total;                  //|   %30: f64 = slot.read $total
                                 //|   return %30
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: f64 = const f64 10
                                 //|   %1: externref = intrinsic js.number.box (%0)
                                 //|   %2: f64 = call @sum (%1)
                                 //|   return
                                 //| }
