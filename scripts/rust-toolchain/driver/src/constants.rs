// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! Constants and the memory they point to.
use rustc_abi::Size;
use rustc_middle::mir::ConstValue;
use rustc_middle::mir::interpret::{AllocId, Allocation, GlobalAlloc, Pointer, Scalar};
use rustc_middle::ty::{ExistentialPredicate, List, PolyExistentialPredicate, Ty, TyCtxt};
use rustc_span::def_id::DefId;
use serde_json::{Value, json};

use crate::program::Program;

type Predicates<'tcx> = &'tcx List<PolyExistentialPredicate<'tcx>>;

/// Something with an address that the program's memory image holds.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Data {
    Constant(AllocId),
    Static(DefId),
}

/// An integer or the bits of a float as decimal text, one of 128 bits as two halves.
pub fn bits(value: u128, size: Size) -> Value {
    if size == Size::from_bytes(16) {
        json!([(value as u64).to_string(), ((value >> 64) as u64).to_string()])
    } else {
        json!([value.to_string()])
    }
}

impl<'tcx> Program<'tcx> {
    pub fn constant(&mut self, value: ConstValue, ty: Ty<'tcx>) -> Value {
        let layout = self.layout(ty);
        if layout.is_zst() {
            return json!([]);
        }
        match value {
            ConstValue::ZeroSized => json!([]),
            ConstValue::Scalar(scalar) => self.scalar(scalar),
            ConstValue::Slice { alloc_id, meta } => json!([self.data(Data::Constant(alloc_id), 0), meta.to_string()]),
            // The value lies in memory; its reader loads the pieces it needs.
            ConstValue::Indirect { alloc_id, offset } => {
                json!({ "stored": self.data(Data::Constant(alloc_id), offset.bytes()) })
            }
        }
    }

    fn scalar(&mut self, scalar: Scalar) -> Value {
        match scalar {
            Scalar::Int(int) => bits(int.to_bits(int.size()), int.size()),
            Scalar::Ptr(pointer, _) => json!([self.address(pointer)]),
        }
    }

    fn address(&mut self, pointer: Pointer<rustc_middle::mir::interpret::CtfeProvenance>) -> Value {
        let (provenance, offset) = pointer.prov_and_relative_offset();
        self.target(provenance.alloc_id(), offset.bytes()).unwrap_or_else(|| json!(offset.bytes().to_string()))
    }

    /// None: a type id, whose bytes are already what the program compares.
    fn target(&mut self, id: AllocId, offset: u64) -> Option<Value> {
        Some(match self.tcx.global_alloc(id) {
            GlobalAlloc::Memory(_) => self.data(Data::Constant(id), offset),
            GlobalAlloc::Static(def) => self.data(Data::Static(def), offset),
            GlobalAlloc::Function { instance, .. } => json!({ "function": self.function(instance) }),
            GlobalAlloc::VTable(ty, predicates) => self.vtable(ty, predicates),
            GlobalAlloc::TypeId { .. } => return None,
        })
    }

    pub fn vtable(&mut self, ty: Ty<'tcx>, predicates: Predicates<'tcx>) -> Value {
        let principal = predicates.iter().find_map(|predicate| match predicate.skip_binder() {
            ExistentialPredicate::Trait(trait_ref) => {
                Some(self.tcx.instantiate_bound_regions_with_erased(predicate.rebind(trait_ref)))
            }
            _ => None,
        });
        let id = self.tcx.vtable_allocation((ty, principal));
        self.data(Data::Constant(id), 0)
    }

    pub fn data(&mut self, data: Data, offset: u64) -> Value {
        let data = match data {
            Data::Static(def) if self.tcx.is_foreign_item(def) => Data::Static(self.with_name_of(def).unwrap_or(def)),
            _ => data,
        };
        let next = self.data_indexes.len();
        let index = *self.data_indexes.entry(data).or_insert(next);
        if index == next {
            self.data_queue.push(data);
        }
        json!({ "data": index, "offset": offset })
    }

    /// The bytes of `data`, and the addresses among them.
    pub fn data_row(&mut self, data: Data) -> Value {
        let tcx: TyCtxt<'tcx> = self.tcx;
        let allocation: &Allocation = match data {
            Data::Constant(id) => tcx.global_alloc(id).unwrap_memory().inner(),
            Data::Static(def) if tcx.is_foreign_item(def) => {
                return json!({ "extern": tcx.item_name(def).as_str() });
            }
            Data::Static(def) => match tcx.eval_static_initializer(def) {
                Ok(allocation) => allocation.inner(),
                Err(_) => return json!({ "extern": tcx.def_path_str(def) }),
            },
        };
        let bytes = allocation.inspect_with_uninit_and_ptr_outside_interpreter(0..allocation.len());
        let mut addresses = vec![];
        for &(at, provenance) in allocation.provenance().ptrs().iter() {
            let at = at.bytes();
            let addend = u32::from_le_bytes(bytes[at as usize..at as usize + 4].try_into().unwrap());
            if let Some(target) = self.target(provenance.alloc_id(), addend.into()) {
                addresses.push(json!([at, target]));
            }
        }
        let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        json!({ "align": allocation.align.bytes(), "bytes": hex, "addresses": addresses })
    }
}
