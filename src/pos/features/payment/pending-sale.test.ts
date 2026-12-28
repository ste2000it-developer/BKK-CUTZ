import { describe, expect, it } from "vitest";
import { acknowledgePendingSale, pendingSaleKey, readPendingSale, stagePendingSale, verifyPendingSale } from "./pending-sale";
import { makeTransaction } from "../../../shared/domain/pos-payment";
const scope={uid:"cashier",branchId:"branch-one"}, other={...scope,uid:"other"};
const branch={id:scope.branchId,name:"Branch",serviceGroup:"g"};
const bill=makeTransaction(branch,{barber:{id:"b",name:"Barber"},services:[{id:"s",serviceCode:"haircut",name:"Cut",type:"fixed",price:100,basePrice:100}]},"cash",0,"sale-1");
function fixture(){
  const data=new Map<string,string>();
  const storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v)},removeItem:(k:string)=>{data.delete(k)}};
  return {data,storage};
}
describe("durable checkout journal",()=>{
  it("recovers exact payload after reload and keeps it until operator acknowledgement",()=>{
    const {storage}=fixture();stagePendingSale(storage,scope,bill);
    expect(readPendingSale(storage,scope)).toEqual(bill);
    stagePendingSale(storage,scope,bill);verifyPendingSale(storage,scope,bill);
    acknowledgePendingSale(storage,scope,bill);expect(readPendingSale(storage,scope)).toBeNull();
  });
  it("does not overwrite another pending bill or clear a different receipt",()=>{
    const {storage}=fixture();stagePendingSale(storage,scope,bill);
    expect(()=>stagePendingSale(storage,scope,{...bill,id:"other-sale"})).toThrow();
    expect(()=>acknowledgePendingSale(storage,scope,{...bill,grandTotal:999})).toThrow();
    expect(readPendingSale(storage,scope)).toEqual(bill);
  });
  it("isolates uid and branch and refuses mismatched payload",()=>{
    const {storage}=fixture();stagePendingSale(storage,scope,bill);
    expect(readPendingSale(storage,other)).toBeNull();
    expect(readPendingSale(storage,{...scope,branchId:"other"})).toBeNull();
    expect(()=>stagePendingSale(storage,{...scope,branchId:"other"},bill)).toThrow();
  });
  it("fails closed with corrupt or blocked browser storage",()=>{
    const {storage}=fixture();storage.setItem(pendingSaleKey(scope),"{bad");
    expect(()=>readPendingSale(storage,scope)).toThrow();
    expect(()=>stagePendingSale(storage,scope,bill)).toThrow();
    const blocked={...storage,setItem:()=>{throw new Error("quota")},getItem:()=>null};
    expect(()=>stagePendingSale(blocked,scope,bill)).toThrow("quota");
  });
});
