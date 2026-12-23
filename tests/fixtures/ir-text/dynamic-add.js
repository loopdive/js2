// `+` on operands of unknown type, read from an object literal that never leaves its function, so none is created (#8530).
function join(a, b) {          //| func @join(%0: externref a, %1: externref b) -> externref {
  const pair = { x: a, y: b }; //|   %2: externref = coerce.to_externref %0
                               //|   %3: externref = coerce.to_externref %1
  return pair.x + pair.y;      //|   %4: i32 = intrinsic js.value.is_number (%2)
                               //|   %5: i32 = intrinsic js.value.is_number (%3)
                               //|   %6: bool = binary i32.and %4, %5
                               //|   %7: externref = if %6
                               //|   then {
                               //|     %8: f64 = intrinsic js.number.unbox (%2)
                               //|     %9: f64 = intrinsic js.number.unbox (%3)
                               //|     %10: f64 = binary f64.add %8, %9
                               //|     %11: externref = intrinsic js.number.box (%10)
                               //|   } else {
                               //|     %12: externref = call @__dynamic_add (%2, %3)
                               //|   } thenValue=%11 elseValue=%12
                               //|   return %7
                               //| }
}
join(1, "2");                  //| func @<module-init>() {
                               //|   %0: closure(externref,externref,externref)->externref = closure.new @__realm_builtin_caller () captureFieldTypes=[] signature=closure(externref,externref,externref)->externref
                               //|   %1: callable(externref,externref,externref)->externref = coerce.to_externref %0
                               //|   %2: externref = coerce.to_externref %1
                               //|   call @js.closure.install-builtin-caller (%2)
                               //|   %3: f64 = const f64 1
                               //|   %4: externref = intrinsic js.number.box (%3)
                               //|   %5: string = string.const "2"
                               //|   %6: externref = coerce.to_externref %5
                               //|   %7: externref = call @join (%4, %6)
                               //|   return
                               //| }
