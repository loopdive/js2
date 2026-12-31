// `+` on operands of unknown type, and a property read of an object literal.
function join(a, b) {          //| func @join(%0: externref a, %1: externref b) -> string {
  const pair = { x: a, y: b }; //|   %2: externref = coerce.to_externref %0
                               //|   %3: externref = coerce.to_externref %1
  return pair.x + pair.y;      //|   %4: bool = intrinsic js.value.is_number (%2)
                               //|   %5: bool = intrinsic js.value.is_number (%3)
                               //|   %6: bool = binary i32.and %4, %5
                               //|   %7: externref = if %6
                               //|   then {
                               //|     %8: f64 = intrinsic js.number.unbox (%2)
                               //|     %9: f64 = intrinsic js.number.unbox (%3)
                               //|     %10: f64 = binary f64.add %8, %9
                               //|     %11: externref = intrinsic js.number.box (%10)
                               //|   } else {
                               //|     %12: externref = call @__dynamic_add (%2, %3) effects={reads=["call frame", "object state", "vector elements", "vector length"], writes=["call frame", "object state", "vector elements", "vector length"], throws=true, creates=true, runsClosures=true}
                               //|   } thenValue=%11 elseValue=%12
                               //|   %13: string = intrinsic js.value.as_string (%7)
                               //|   return %13
                               //| }
}
join(1, "2"); join("1", 2);    //| func @<module-init>() {
                               //|   %0: closure(externref,externref,externref)->externref = closure.new @__realm_builtin_caller () captureFieldTypes=[] signature=closure(externref,externref,externref)->externref
                               //|   %1: callable(externref,externref,externref)->externref = coerce.to_externref %0
                               //|   %2: externref = coerce.to_externref %1
                               //|   call @js.closure.install-builtin-caller (%2)
                               //|   %3: f64 = const f64 1
                               //|   %4: externref = intrinsic js.number.box (%3)
                               //|   %5: string = string.const "2"
                               //|   %6: externref = coerce.to_externref %5
                               //|   %7: string = call @join (%4, %6) effects={reads=["call frame", "object state", "vector elements", "vector length"], writes=["call frame", "object state", "vector elements", "vector length"], throws=true, creates=true, runsClosures=true}
                               //|   %8: string = string.const "1"
                               //|   %9: externref = coerce.to_externref %8
                               //|   %10: f64 = const f64 2
                               //|   %11: externref = intrinsic js.number.box (%10)
                               //|   %12: string = call @join (%9, %11) effects={reads=["call frame", "object state", "vector elements", "vector length"], writes=["call frame", "object state", "vector elements", "vector length"], throws=true, creates=true, runsClosures=true}
                               //|   return
                               //| }
