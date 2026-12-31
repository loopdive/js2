// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! The ends of blocks: jumps, and calls with the function that they mean.
use rustc_abi::ExternAbi;
use rustc_hir::attrs::lang_items::LangItem;
use rustc_middle::mir::{AssertKind, BasicBlock, Operand, Place, SourceInfo, Terminator, TerminatorKind};
use rustc_middle::ty::{self, Instance, InstanceKind, ShimKind, Ty};
use rustc_span::{Span, Spanned};
use serde_json::{Value, json};

use crate::body::Function;

impl<'tcx> Function<'_, 'tcx> {
    pub fn terminator(&mut self, terminator: &Terminator<'tcx>, code: &mut Vec<Value>) -> Value {
        let source = terminator.source_info;
        let goto = |target: BasicBlock| json!({ "goto": target.as_usize() });
        match &terminator.kind {
            TerminatorKind::Goto { target } => goto(*target),
            TerminatorKind::Return => json!("return"),
            TerminatorKind::SwitchInt { discr, targets } => {
                let cases: Vec<Value> =
                    targets.iter().map(|(value, target)| json!([value.to_string(), target.as_usize()])).collect();
                json!({ "switch": self.operand(discr), "cases": cases, "otherwise": targets.otherwise().as_usize() })
            }
            TerminatorKind::Assert { cond, expected, msg, target, .. } => {
                if self.program.tcx.sess.overflow_checks() || !msg.is_optional_overflow_check() {
                    let panic = self.panic(msg, source);
                    code.push(json!({ "assert": self.operand(cond), "expected": expected, "panic": panic }));
                }
                goto(*target)
            }
            TerminatorKind::Drop { place, target, .. } => {
                self.drop(*place, source, code);
                goto(*target)
            }
            TerminatorKind::Call { func, args, destination, target, fn_span, .. } => {
                let source = SourceInfo { span: *fn_span, ..source };
                self.call(func, args, *destination, source, code);
                target.map_or(json!("unreachable"), goto)
            }
            TerminatorKind::InlineAsm { .. } => {
                code.push(json!({ "unsupported": "inline assembly" }));
                json!("unreachable")
            }
            TerminatorKind::TailCall { .. } => {
                code.push(json!({ "unsupported": "a guaranteed tail call" }));
                json!("unreachable")
            }
            _ => json!("unreachable"),
        }
    }

    fn panic(&mut self, message: &AssertKind<Operand<'tcx>>, source: SourceInfo) -> Value {
        let (item, operands) = match message {
            AssertKind::BoundsCheck { len, index } => (LangItem::PanicBoundsCheck, vec![index, len]),
            AssertKind::MisalignedPointerDereference { required, found } => {
                (LangItem::PanicMisalignedPointerDereference, vec![required, found])
            }
            AssertKind::NullPointerDereference => (LangItem::PanicNullPointerDereference, vec![]),
            AssertKind::NullReferenceConstructed => (LangItem::PanicNullReferenceConstructed, vec![]),
            AssertKind::InvalidEnumConstruction(source) => (LangItem::PanicInvalidEnumConstruction, vec![source]),
            _ => (message.panic_function(), vec![]),
        };
        let mut arguments: Vec<Value> = operands.into_iter().map(|operand| self.operand(operand)).collect();
        arguments.push(self.caller_location(source));
        let tcx = self.program.tcx;
        let instance = Instance::mono(tcx, tcx.require_lang_item(item, source.span));
        json!({ "function": self.program.function(instance), "arguments": arguments })
    }

    fn drop(&mut self, place: Place<'tcx>, source: SourceInfo, code: &mut Vec<Value>) {
        let tcx = self.program.tcx;
        let path = self.path(place);
        let instance = Instance::resolve_drop_glue(tcx, path.layout.ty);
        if let InstanceKind::Shim(ShimKind::DropGlue(_, None)) = instance.def {
            return;
        }
        let pointer = self.program.type_index(Ty::new_mut_ptr(tcx, path.layout.ty));
        let address = json!({ "addressOf": self.place(&path), "type": pointer });
        if let ty::Dynamic(..) = path.layout.ty.kind() {
            code.push(json!({ "dropDyn": address }));
            return;
        }
        let mut arguments = vec![address];
        if instance.def.requires_caller_location(tcx) {
            arguments.push(self.caller_location(source));
        }
        code.push(json!({ "call": self.program.function(instance), "arguments": arguments }));
    }

    fn call(
        &mut self,
        callee: &Operand<'tcx>,
        operands: &[Spanned<Operand<'tcx>>],
        destination: Place<'tcx>,
        source: SourceInfo,
        code: &mut Vec<Value>,
    ) {
        let tcx = self.program.tcx;
        let ty = self.monomorphic(callee.ty(self.mir, tcx));
        let to = self.path(destination);
        let to = self.place(&to);
        let instance = match *ty.kind() {
            ty::FnDef(def, args) => Some(self.resolve(def, args.no_bound_vars().unwrap(), source.span)),
            _ => None,
        };
        let spread = ty.fn_sig(tcx).abi() == ExternAbi::RustCall;
        let mut arguments = self.arguments(operands, spread);
        let Some(mut instance) = instance else {
            let target = self.operand(callee);
            code.push(json!({ "callPointer": target, "arguments": arguments, "to": to }));
            return;
        };
        if let InstanceKind::Intrinsic(def) = instance.def {
            let intrinsic = tcx.intrinsic(def).unwrap();
            let types: Vec<usize> = instance.args.types().map(|ty| self.program.type_index(ty)).collect();
            let mut row = json!({ "intrinsic": intrinsic.name.as_str(), "types": types, "arguments": arguments, "to": to });
            if intrinsic.name.as_str() == "caller_location" {
                row = json!({ "to": row["to"], "value": { "use": self.caller_location(source) } });
            } else if let Some(value) = self.known_type_question(intrinsic.name.as_str(), instance) {
                row = json!({ "to": row["to"], "value": { "use": value } });
            } else if !intrinsic.must_be_overridden {
                instance = Instance::new_raw(def, instance.args);
                row["body"] = json!(self.program.function(instance));
                if instance.def.requires_caller_location(tcx) {
                    row["arguments"].as_array_mut().unwrap().push(self.caller_location(source));
                }
            } else if let Some(function) = self.program.library_function(library_name(intrinsic.name.as_str())) {
                row["body"] = json!(function);
                if intrinsic.name.as_str() == "raw_eq" {
                    let size = self.known_type_question("size_of", instance).unwrap();
                    row["arguments"].as_array_mut().unwrap().push(size);
                }
            }
            code.push(row);
            return;
        }
        if let InstanceKind::Shim(ShimKind::DropGlue(_, None)) = instance.def {
            return;
        }
        if instance.def.requires_caller_location(tcx) {
            arguments.push(self.caller_location(source));
        }
        match instance.def {
            InstanceKind::Virtual(_, slot) => {
                code.push(json!({ "callVirtual": slot, "arguments": arguments, "to": to }));
            }
            InstanceKind::LlvmIntrinsic(_) => {
                let name = tcx.symbol_name(instance).name;
                code.push(json!({ "intrinsic": name, "types": [], "arguments": arguments, "to": to }));
            }
            _ => code.push(json!({ "call": self.program.function(instance), "arguments": arguments, "to": to })),
        }
    }

    fn resolve(&self, def: rustc_span::def_id::DefId, args: ty::GenericArgsRef<'tcx>, span: Span) -> Instance<'tcx> {
        Instance::expect_resolve(self.program.tcx, ty::TypingEnv::fully_monomorphized(), def, args, span)
    }

    /// `spread`: a call of a closure has its arguments as one tuple, and the closure takes them one by one.
    fn arguments(&mut self, operands: &[Spanned<Operand<'tcx>>], spread: bool) -> Vec<Value> {
        let mut arguments: Vec<Value> = operands.iter().map(|operand| self.operand(&operand.node)).collect();
        if spread {
            let tuple = arguments.pop().unwrap();
            let ty = self.monomorphic(operands.last().unwrap().node.ty(self.mir, self.program.tcx));
            let layout = self.program.layout(ty);
            for field in 0..layout.fields.count() {
                let ty: Ty<'tcx> = layout.field(self.program, field).ty;
                arguments.push(json!({ "part": tuple, "offset": layout.fields.offset(field).bytes(),
                    "type": self.program.type_index(ty) }));
            }
        }
        arguments
    }

    /// The answer of an intrinsic that only asks something about a type.
    fn known_type_question(&mut self, name: &str, instance: Instance<'tcx>) -> Option<Value> {
        let tcx = self.program.tcx;
        let ty = instance.args.types().next()?;
        let answer = match name {
            "size_of" => self.program.layout(ty).size.bytes().into(),
            "align_of" | "min_align_of" | "pref_align_of" => self.program.layout(ty).align.abi.bytes().into(),
            "needs_drop" => ty.needs_drop(tcx, ty::TypingEnv::fully_monomorphized()).into(),
            _ => return None,
        };
        let result = if name == "needs_drop" { tcx.types.bool } else { tcx.types.usize };
        Some(self.number(result, answer))
    }
}

/// The C function that an intrinsic without a body in Rust stands for: `sinf64` is `sin`, `sinf32` is `sinf`.
fn library_name(intrinsic: &str) -> &str {
    match intrinsic {
        "compare_bytes" => "memcmp",
        "raw_eq" => "js2_same_bytes",
        _ => intrinsic.strip_suffix("f64").or_else(|| intrinsic.strip_suffix("32")).unwrap_or(intrinsic),
    }
}
