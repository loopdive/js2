// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! One function: its MIR with every field as an offset and every type as a row of the type table.
use rustc_abi::{FIRST_VARIANT, TagEncoding, VariantIdx, Variants};
use rustc_middle::mir::{
    AggregateKind, BasicBlock, BinOp, Body, CastKind, ConstOperand, NonDivergingIntrinsic, Operand, Place, ProjectionElem,
    Rvalue, SourceInfo, Statement, StatementKind, traversal,
};
use rustc_middle::ty::adjustment::PointerCoercion;
use rustc_middle::ty::consts::ConstExt;
use rustc_middle::ty::layout::TyAndLayout;
use rustc_middle::ty::{self, EarlyBinder, Instance, Ty, TypeFoldable};
use serde_json::{Value, json};

use crate::constants::{Data, bits};
use crate::program::Program;

/// A function while it is written.
pub struct Function<'a, 'tcx> {
    pub program: &'a mut Program<'tcx>,
    pub instance: Instance<'tcx>,
    pub mir: &'tcx Body<'tcx>,
}

/// A place as its path from a local, with its type.
pub struct Path<'tcx> {
    pub local: usize,
    pub steps: Vec<Value>,
    pub layout: TyAndLayout<'tcx>,
}

impl<'tcx> Path<'tcx> {
    fn offset(&mut self, by: u64) {
        if by == 0 {
            return;
        }
        match self.steps.last_mut().and_then(|step| step.as_u64()) {
            Some(last) => *self.steps.last_mut().unwrap() = json!(last + by),
            None => self.steps.push(json!(by)),
        }
    }
}

impl<'tcx> Program<'tcx> {
    pub fn body(&mut self, instance: Instance<'tcx>) -> Value {
        let mir = self.tcx.instance_mir(instance.def);
        let function = Function { program: self, instance, mir };
        function.write()
    }
}

impl<'tcx> Function<'_, 'tcx> {
    fn write(mut self) -> Value {
        let (tcx, mir) = (self.program.tcx, self.mir);
        let locals: Vec<usize> = mir
            .local_decls
            .iter()
            .map(|local| {
                let ty = self.monomorphic(local.ty);
                self.program.type_index(ty)
            })
            .collect();
        let mut blocks = vec![Value::Null; mir.basic_blocks.len()];
        for block in traversal::mono_reachable_reverse_postorder(mir, tcx, self.instance) {
            blocks[block.as_usize()] = self.block(block);
        }
        let mut row = json!({ "locals": locals, "parameters": mir.arg_count, "blocks": blocks });
        if let Some(local) = mir.spread_arg {
            let ty = self.monomorphic(mir.local_decls[local].ty);
            let layout = self.program.layout(ty);
            row["spread"] = json!({ "local": local.as_usize(), "fields": self.fields(layout) });
        }
        if self.instance.def.requires_caller_location(tcx) {
            row["callerLocation"] = json!(self.program.type_index(tcx.caller_location_ty()));
        }
        row
    }

    pub fn monomorphic<T: TypeFoldable<ty::TyCtxt<'tcx>>>(&self, value: T) -> T {
        let program = &self.program;
        self.instance.instantiate_mir_and_normalize_erasing_regions(
            program.tcx,
            ty::TypingEnv::fully_monomorphized(),
            EarlyBinder::bind(program.tcx, value),
        )
    }

    /// Each field with its offset and type.
    fn fields(&mut self, layout: TyAndLayout<'tcx>) -> Vec<Value> {
        (0..layout.fields.count())
            .map(|field| {
                let ty = layout.field(self.program, field).ty;
                json!([layout.fields.offset(field).bytes(), self.program.type_index(ty)])
            })
            .collect()
    }

    fn block(&mut self, block: BasicBlock) -> Value {
        let data = &self.mir.basic_blocks[block];
        let mut code = vec![];
        for statement in &data.statements {
            self.statement(statement, &mut code);
        }
        let end = self.terminator(data.terminator(), &mut code);
        json!({ "code": code, "end": end })
    }

    fn statement(&mut self, statement: &Statement<'tcx>, code: &mut Vec<Value>) {
        match &statement.kind {
            StatementKind::Assign(assignment) => {
                let (place, value) = &**assignment;
                let to = self.path(*place);
                if to.layout.is_zst() {
                    return;
                }
                let row = match self.library_call(value) {
                    Some(call) => call,
                    None => json!({ "value": self.rvalue(value, &to) }),
                };
                code.push(row);
                code.last_mut().unwrap()["to"] = self.place(&to);
            }
            StatementKind::SetDiscriminant { place, variant_index } => {
                let to = self.path(**place);
                if let Some((offset, tag)) = self.tag(to.layout, *variant_index) {
                    let value = json!({ "parts": [[offset, tag]], "partial": true });
                    code.push(json!({ "to": self.place(&to), "value": value }));
                }
            }
            StatementKind::Intrinsic(intrinsic) => match &**intrinsic {
                NonDivergingIntrinsic::Assume(_) => {}
                NonDivergingIntrinsic::CopyNonOverlapping(copy) => {
                    let pointee = self.monomorphic(copy.src.ty(self.mir, self.program.tcx)).builtin_deref(true);
                    code.push(json!({ "intrinsic": "copy_nonoverlapping",
                        "types": [self.program.type_index(pointee.unwrap())],
                        "arguments": [self.operand(&copy.src), self.operand(&copy.dst), self.operand(&copy.count)] }));
                }
            },
            _ => {}
        }
    }

    pub fn path(&mut self, place: Place<'tcx>) -> Path<'tcx> {
        let ty = self.monomorphic(self.mir.local_decls[place.local].ty);
        let mut path = Path { local: place.local.as_usize(), steps: vec![], layout: self.program.layout(ty) };
        for step in place.projection {
            self.step(&mut path, step);
        }
        path
    }

    fn step(&mut self, path: &mut Path<'tcx>, step: ProjectionElem<rustc_middle::mir::Local, Ty<'tcx>>) {
        let layout = path.layout;
        match step {
            ProjectionElem::Deref => {
                path.steps.push(json!("*"));
                path.layout = self.program.layout(layout.ty.builtin_deref(true).expect("a pointer"));
            }
            ProjectionElem::Field(field, _) => {
                let field = field.as_usize();
                let to = layout.field(self.program, field);
                let offset = layout.fields.offset(field).bytes();
                // Where the tail of a `dyn` begins depends on the alignment of the value.
                if to.is_unsized() && matches!(self.program.tcx.struct_tail_for_codegen(to.ty, ty::TypingEnv::fully_monomorphized()).kind(), ty::Dynamic(..)) {
                    path.steps.push(json!({ "dynField": offset }));
                } else {
                    path.offset(offset);
                }
                path.layout = to;
            }
            ProjectionElem::Index(index) => {
                path.layout = layout.field(self.program, 0);
                path.steps.push(json!({ "index": index.as_usize(), "stride": path.layout.size.bytes() }));
            }
            ProjectionElem::ConstantIndex { offset, from_end, .. } => {
                path.layout = layout.field(self.program, 0);
                let stride = path.layout.size.bytes();
                match layout.ty.kind() {
                    ty::Array(..) if from_end => path.offset((layout.fields.count() as u64 - offset) * stride),
                    _ if from_end => path.steps.push(json!({ "fromEnd": offset, "stride": stride })),
                    _ => path.offset(offset * stride),
                }
            }
            ProjectionElem::Subslice { from, to, from_end } => {
                let stride = layout.field(self.program, 0).size.bytes();
                path.offset(from * stride);
                match layout.ty.kind() {
                    ty::Array(element, length) => {
                        let length = length.try_to_target_usize(self.program.tcx).unwrap();
                        let count = if from_end { length - from - to } else { to - from };
                        path.layout = self.program.layout(Ty::new_array(self.program.tcx, *element, count));
                    }
                    _ => path.steps.push(json!({ "shorter": from + to })),
                }
            }
            ProjectionElem::Downcast(_, variant) => path.layout = layout.for_variant(self.program, variant),
            ProjectionElem::OpaqueCast(ty) | ProjectionElem::UnwrapUnsafeBinder(ty) => {
                let ty = self.monomorphic(ty);
                path.layout = self.program.layout(ty);
            }
            ProjectionElem::PhantomDeref => unreachable!("only for the borrow checker"),
        }
    }

    pub fn place(&mut self, path: &Path<'tcx>) -> Value {
        json!({ "local": path.local, "path": path.steps, "type": self.program.type_index(path.layout.ty) })
    }

    pub fn operand(&mut self, operand: &Operand<'tcx>) -> Value {
        match operand {
            Operand::Copy(place) => {
                let path = self.path(*place);
                json!({ "copy": self.place(&path) })
            }
            Operand::Move(place) => {
                let path = self.path(*place);
                json!({ "copy": self.place(&path), "moved": true })
            }
            Operand::Constant(constant) => self.constant(constant),
            Operand::RuntimeChecks(checks) => {
                let on = checks.value(self.program.tcx.sess);
                self.number(self.program.tcx.types.bool, on.into())
            }
        }
    }

    fn constant(&mut self, constant: &ConstOperand<'tcx>) -> Value {
        let value = self.monomorphic(constant.const_);
        let ty = value.ty();
        let evaluated = value
            .eval(self.program.tcx, ty::TypingEnv::fully_monomorphized(), constant.span)
            .unwrap_or_else(|_| panic!("a constant of {} has no value", self.instance));
        json!({ "constant": self.program.constant(evaluated, ty), "type": self.program.type_index(ty) })
    }

    pub fn number(&mut self, ty: Ty<'tcx>, value: u128) -> Value {
        let size = self.program.layout(ty).size;
        json!({ "constant": bits(value, size), "type": self.program.type_index(ty) })
    }

    pub fn caller_location(&mut self, source: SourceInfo) -> Value {
        let tcx = self.program.tcx;
        let given = self.instance.def.requires_caller_location(tcx).then(|| json!("callerLocation"));
        let mut own = None;
        let location = self.mir.caller_location_span(source, given, tcx, |span| {
            own = Some(span);
            Value::Null
        });
        match own {
            Some(span) => {
                let ty = tcx.caller_location_ty();
                json!({ "constant": self.program.constant(tcx.span_as_caller_location(span), ty),
                    "type": self.program.type_index(ty) })
            }
            None => location,
        }
    }

    /// The call that calculates what no instruction does: the remainder of floats, and some with 128 bits.
    fn library_call(&mut self, value: &Rvalue<'tcx>) -> Option<Value> {
        let tcx = self.program.tcx;
        let types = &tcx.types;
        let (name, operands) = match value {
            Rvalue::BinaryOp(op @ (BinOp::Div | BinOp::Rem | BinOp::MulWithOverflow), operands) => {
                let ty = self.monomorphic(operands.0.ty(self.mir, tcx));
                let name = match (op, ty) {
                    (BinOp::Div, ty) if ty == types.u128 => "__udivti3",
                    (BinOp::Div, ty) if ty == types.i128 => "__divti3",
                    (BinOp::Rem, ty) if ty == types.u128 => "__umodti3",
                    (BinOp::Rem, ty) if ty == types.i128 => "__modti3",
                    (BinOp::MulWithOverflow, ty) if ty == types.u128 => "js2_multiply_u128",
                    (BinOp::MulWithOverflow, ty) if ty == types.i128 => "js2_multiply_i128",
                    (BinOp::Rem, ty) if ty == types.f64 => "fmod",
                    (BinOp::Rem, ty) if ty == types.f32 => "fmodf",
                    _ => return None,
                };
                (name, vec![&operands.0, &operands.1])
            }
            Rvalue::Cast(CastKind::IntToFloat | CastKind::FloatToInt, operand, to) => {
                let from = self.monomorphic(operand.ty(self.mir, tcx));
                let to = self.monomorphic(*to);
                let of = |ty: Ty<'tcx>| match () {
                    _ if ty == types.u128 => "u128",
                    _ if ty == types.i128 => "i128",
                    _ if ty == types.f32 => "f32",
                    _ if ty == types.f64 => "f64",
                    _ => "",
                };
                let name = match (of(from), of(to)) {
                    ("u128", "f64") => "__floatuntidf",
                    ("i128", "f64") => "__floattidf",
                    ("u128", "f32") => "__floatuntisf",
                    ("i128", "f32") => "__floattisf",
                    ("f64", "u128") => "__fixunsdfti",
                    ("f64", "i128") => "__fixdfti",
                    ("f32", "u128") => "__fixunssfti",
                    ("f32", "i128") => "__fixsfti",
                    _ => return None,
                };
                (name, vec![operand])
            }
            _ => return None,
        };
        let function = self.program.library_function(name)?;
        let arguments: Vec<Value> = operands.into_iter().map(|operand| self.operand(operand)).collect();
        Some(json!({ "call": function, "arguments": arguments }))
    }

    fn rvalue(&mut self, value: &Rvalue<'tcx>, to: &Path<'tcx>) -> Value {
        match value {
            Rvalue::Use(operand, _) | Rvalue::WrapUnsafeBinder(operand, _) => json!({ "use": self.operand(operand) }),
            Rvalue::Repeat(operand, count) => {
                let count = self.monomorphic(*count).try_to_target_usize(self.program.tcx).unwrap();
                json!({ "repeat": self.operand(operand), "count": count })
            }
            Rvalue::Ref(_, _, place) | Rvalue::RawPtr(_, place) => {
                let path = self.path(*place);
                json!({ "addressOf": self.place(&path) })
            }
            Rvalue::CopyForDeref(place) | Rvalue::Reborrow(_, _, place) => {
                let path = self.path(*place);
                json!({ "use": { "copy": self.place(&path) } })
            }
            Rvalue::ThreadLocalRef(def) => {
                let ty = to.layout.ty;
                let address = self.program.data(Data::Static(*def), 0);
                json!({ "use": { "constant": [address], "type": self.program.type_index(ty) } })
            }
            Rvalue::Cast(kind, operand, ty) => self.cast(*kind, operand, *ty),
            Rvalue::BinaryOp(op, operands) => {
                let mut row = json!({ "binary": format!("{op:?}"), "left": self.operand(&operands.0),
                    "right": self.operand(&operands.1) });
                if *op == BinOp::Offset {
                    let pointee = to.layout.ty.builtin_deref(true).unwrap();
                    row["stride"] = json!(self.program.layout(pointee).size.bytes());
                }
                row
            }
            Rvalue::UnaryOp(op, operand) => json!({ "unary": format!("{op:?}"), "operand": self.operand(operand) }),
            Rvalue::Discriminant(place) => self.discriminant(*place, to.layout.ty),
            Rvalue::Aggregate(kind, operands) => {
                let layout = to.layout;
                let (inner, variant, only) = match **kind {
                    AggregateKind::RawPtr(..) => {
                        let parts: Vec<Value> =
                            operands.iter().enumerate().map(|(i, part)| json!([i * 4, self.operand(part)])).collect();
                        return json!({ "parts": parts });
                    }
                    AggregateKind::Adt(_, variant, _, _, only) => {
                        (layout.for_variant(self.program, variant), variant, only)
                    }
                    // What it captures lies outside of its variants, which are the places where it waits.
                    _ => (layout, FIRST_VARIANT, None),
                };
                let mut parts: Vec<Value> = operands
                    .iter_enumerated()
                    .map(|(field, operand)| {
                        let offset = inner.fields.offset(only.unwrap_or(field).as_usize()).bytes();
                        json!([offset, self.operand(operand)])
                    })
                    .collect();
                if let Some((offset, tag)) = self.tag(layout, variant) {
                    parts.push(json!([offset, tag]));
                }
                json!({ "parts": parts })
            }
        }
    }

    /// Where a value of `variant` says so, and with which number. None: it does not have to say it.
    fn tag(&mut self, layout: TyAndLayout<'tcx>, variant: VariantIdx) -> Option<(u64, Value)> {
        let Variants::Multiple { tag_field, ref tag_encoding, .. } = layout.variants else { return None };
        if layout.for_variant(self.program, variant).is_uninhabited() {
            return None;
        }
        let tag = layout.field(self.program, tag_field.as_usize());
        let value = match *tag_encoding {
            TagEncoding::Direct => layout.ty.discriminant_for_variant(self.program.tcx, variant).unwrap().val,
            TagEncoding::Niche { untagged_variant, .. } if variant == untagged_variant => return None,
            TagEncoding::Niche { ref niche_variants, niche_start, .. } => {
                niche_start.wrapping_add((variant.as_u32() - niche_variants.start.as_u32()).into())
            }
        };
        let value = self.number(tag.ty, tag.size.truncate(value));
        Some((layout.fields.offset(tag_field.as_usize()).bytes(), value))
    }

    fn discriminant(&mut self, place: Place<'tcx>, result: Ty<'tcx>) -> Value {
        let mut path = self.path(place);
        let layout = path.layout;
        match layout.variants {
            Variants::Empty => json!({ "use": self.number(result, 0) }),
            Variants::Single { index } => {
                let value = layout.ty.discriminant_for_variant(self.program.tcx, index);
                let value = value.map_or(index.as_u32().into(), |discriminant| discriminant.val);
                let value = self.program.layout(result).size.truncate(value);
                json!({ "use": self.number(result, value) })
            }
            Variants::Multiple { tag_field, ref tag_encoding, .. } => {
                path.offset(layout.fields.offset(tag_field.as_usize()).bytes());
                path.layout = layout.field(self.program, tag_field.as_usize());
                let mut row = json!({ "tag": self.place(&path) });
                if let TagEncoding::Niche { untagged_variant, ref niche_variants, niche_start } = *tag_encoding {
                    let first = niche_variants.start.as_u32();
                    row["niche"] = json!({
                        "start": path.layout.size.truncate(niche_start).to_string(), "first": first,
                        "last": niche_variants.last.as_u32(), "otherwise": untagged_variant.as_u32(),
                    });
                }
                row
            }
        }
    }

    fn cast(&mut self, kind: CastKind, operand: &Operand<'tcx>, to: Ty<'tcx>) -> Value {
        let tcx = self.program.tcx;
        let to = self.monomorphic(to);
        let from = self.monomorphic(operand.ty(self.mir, tcx));
        let function = |this: &mut Self, instance| {
            let target = json!({ "function": this.program.function(instance) });
            json!({ "use": { "constant": [target], "type": this.program.type_index(to) } })
        };
        match kind {
            CastKind::PointerCoercion(PointerCoercion::ReifyFnPointer(_), _) => {
                let ty::FnDef(def, args) = *from.kind() else { panic!("not a function: {from}") };
                let args = args.no_bound_vars().unwrap();
                let env = ty::TypingEnv::fully_monomorphized();
                function(self, Instance::resolve_for_fn_ptr(tcx, env, def, args).unwrap())
            }
            CastKind::PointerCoercion(PointerCoercion::ClosureFnPointer(_), _) => {
                let ty::Closure(def, args) = *from.kind() else { panic!("not a closure: {from}") };
                function(self, Instance::resolve_closure(tcx, def, args, ty::ClosureKind::FnOnce))
            }
            CastKind::PointerCoercion(PointerCoercion::Unsize, _) => {
                let operand = self.operand(operand);
                self.unsize(operand, from, to)
            }
            CastKind::IntToInt | CastKind::FloatToInt | CastKind::FloatToFloat | CastKind::IntToFloat => {
                json!({ "cast": self.operand(operand), "from": self.program.type_index(from) })
            }
            // The same bits; a thin pointer from a wide one is its first piece.
            _ => json!({ "transmute": self.operand(operand) }),
        }
    }

    /// The pointer inside of `operand` gets the metadata that its type loses.
    fn unsize(&mut self, operand: Value, from: Ty<'tcx>, to: Ty<'tcx>) -> Value {
        let mut parts = vec![];
        self.unsize_field(&operand, (0, from), (0, to), &mut parts);
        json!({ "parts": parts })
    }

    fn unsize_field(&mut self, operand: &Value, from: (u64, Ty<'tcx>), to: (u64, Ty<'tcx>), parts: &mut Vec<Value>) {
        let tcx = self.program.tcx;
        if let (Some(a), Some(b)) = (from.1.builtin_deref(true), to.1.builtin_deref(true)) {
            let env = ty::TypingEnv::fully_monomorphized();
            let (a, b) = tcx.struct_lockstep_tails_for_codegen(a, b, env);
            parts.push(json!([to.0, self.part(operand, from.0, tcx.types.usize)]));
            let metadata = match (a.kind(), b.kind()) {
                (ty::Array(_, length), ty::Slice(_)) => {
                    let length = length.try_to_target_usize(tcx).unwrap();
                    self.number(tcx.types.usize, length.into())
                }
                (ty::Dynamic(old, _), ty::Dynamic(new, _)) => {
                    let vtable = self.part(operand, from.0 + 4, tcx.types.usize);
                    let new = new.principal_def_id();
                    match tcx.supertrait_vtable_slot((a, b)) {
                        Some(slot) if new.is_some() && old.principal_def_id() != new => {
                            json!({ "load": vtable, "offset": slot * 4 })
                        }
                        _ => vtable,
                    }
                }
                (_, ty::Dynamic(predicates, _)) => {
                    let vtable = self.program.vtable(a, predicates);
                    json!({ "constant": [vtable], "type": self.program.type_index(tcx.types.usize) })
                }
                _ => panic!("cannot unsize {a} to {b}"),
            };
            parts.push(json!([to.0 + 4, metadata]));
            return;
        }
        let (a, b) = (self.program.layout(from.1), self.program.layout(to.1));
        for field in 0..a.fields.count() {
            let (old, new) = (a.field(self.program, field), b.field(self.program, field));
            if new.is_zst() {
                continue;
            }
            let start = from.0 + a.fields.offset(field).bytes();
            let end = to.0 + b.fields.offset(field).bytes();
            if old.ty == new.ty {
                parts.push(json!([end, self.part(operand, start, old.ty)]));
            } else {
                self.unsize_field(operand, (start, old.ty), (end, new.ty), parts);
            }
        }
    }

    /// The value of type `ty` that lies at `offset` in an operand.
    fn part(&mut self, operand: &Value, offset: u64, ty: Ty<'tcx>) -> Value {
        json!({ "part": operand, "offset": offset, "type": self.program.type_index(ty) })
    }
}
