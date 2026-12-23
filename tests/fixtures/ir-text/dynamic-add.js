// `+` on operands of unknown type, and a property read of an object literal.
function join(a, b) {          //| func @join(%0: externref a, %1: externref b) -> externref {
  const pair = { x: a, y: b }; //|   %2: externref = call @js.object.create-default ()
                               //|   %3: string = string.const "x"
                               //|   %4: externref = coerce.to_externref %3
                               //|   %5: externref = coerce.to_externref %0
                               //|   %6: f64 = const f64 191
                               //|   call @js.object.define-data (%2, %4, %5, %6)
                               //|   %7: string = string.const "y"
                               //|   %8: externref = coerce.to_externref %7
                               //|   %9: externref = coerce.to_externref %1
                               //|   %10: f64 = const f64 191
                               //|   call @js.object.define-data (%2, %8, %9, %10)
                               //|   %11: externref = coerce.to_externref %2
  return pair.x + pair.y;      //|   %12: string = string.const "x"
                               //|   %13: externref = coerce.to_externref %12
                               //|   %14: externref = call @js.object.get (%11, %13, %11)
                               //|   %15: string = string.const "y"
                               //|   %16: externref = coerce.to_externref %15
                               //|   %17: externref = call @js.object.get (%11, %16, %11)
                               //|   %18: i32 = intrinsic js.value.is_number (%14)
                               //|   %19: i32 = intrinsic js.value.is_number (%17)
                               //|   %20: bool = binary i32.and %18, %19
                               //|   %21: externref = if %20
                               //|   then {
                               //|     %22: f64 = intrinsic js.number.unbox (%14)
                               //|     %23: f64 = intrinsic js.number.unbox (%17)
                               //|     %24: f64 = binary f64.add %22, %23
                               //|     %25: externref = intrinsic js.number.box (%24)
                               //|   } else {
                               //|     %26: externref = call @__dynamic_add (%14, %17)
                               //|   } thenValue=%25 elseValue=%26
                               //|   return %21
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
