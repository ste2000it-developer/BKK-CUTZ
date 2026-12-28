"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { recordPayout } = require("./record-payout");
const { mutateCash } = require("./cash-mutations");
const now = new Date("2026-12-25T06:00:00Z");
const barberId = "b", day = "2026-12-10", key = "2026-12-16", id = key+"_"+barberId;
const attendance = {barberId, barberName:"Barber", branchId:"one",branchName:"One", dateKey:day, attended:true};
const advance = (patch={}) => ({id:"advance",barberId,barberName:"Barber",branchId:"",branchName:"",
  amount:100,reason:"",note:"",dateKey:day,createdAt:"2026-12-10T00:00:00.000Z",source:"admin",
  type:"advance",status:"active",createdByUid:"admin",createdByEmail:"",...patch});
function fixture() {
  const docs = new Map(Object.entries({
    "users/admin":{role:"admin",active:true}, "users/branch":{role:"branch",active:true,branchId:"one"},
    "users/disabled":{role:"admin",active:false}, "barber_attendance/a":attendance,
  }));
  let queue = Promise.resolve();
  const db = {run(fn) {
    const work = queue.then(async()=>{
      let wrote=false; const changes=new Map();
      const read = ()=>assert.equal(wrote,false,"reads must precede writes");
      const docKey = (c,i)=>c+"/"+i;
      const write = (c,i,row)=>{wrote=true;changes.set(docKey(c,i),row);};
      const list=(c,b,start="",end="9999-12-31")=>{
        read();
        return [...docs].filter(([k,v])=>k.startsWith(c+"/")&&v.barberId===b&&(!start||(v.dateKey>=start&&v.dateKey<=end)))
          .map(([k,v])=>({...v,id:k.slice(c.length+1)}));
      };
      const result=await fn({
        get:async(c,i)=>{read();return docs.get(docKey(c,i));},
        listBarber:async(c,b)=>list(c,b),listBarberRange:async(c,b,s,e)=>list(c,b,s,e),
        set:write,create(c,i,row){assert.ok(!docs.has(docKey(c,i)));write(c,i,row);},
        delete(c,i){write(c,i,null);},
      });
      for(const [k,v] of changes){if(v===null)docs.delete(k);else docs.set(k,structuredClone(v));}
      return result;
    });
    queue=work.catch(()=>{});return work;
  }};
  const args = {uid:"admin",email:"admin@example.com",db,now:()=>now,serverTimestamp:()=>"SERVER"};
  return {docs, run:(receipt,opts={})=>recordPayout({...args,data:{id:receipt.payoutCycleId+"_"+receipt.barberId,receipt},...opts}),
    mutate:(record=advance())=>mutateCash({...args,data:{action:"saveAdvance",record}})};
}
async function preview(advances=[],history=[],date=key) {
  const calc = await import("./generated/payout/payout.mjs");
  const cycle = calc.getPayoutCycle(calc.fromDateKey(date));
  // Normal fixture attendance is dated the tenth, not the first day.
  const actual = calc.buildPayoutRows([], [{...attendance,dateKey:date===key?day:cycle.startKey}], advances, calc.getPreviousPayoutCarryovers(history,date))[0];
  assert.ok(actual);
  return calc.createPayoutWriteData(cycle,actual,{uid:"untrusted",email:"fake"});
}
test("canonical payout uses the shared formula and authenticated actor, and retry is immutable",async()=>{
  const f=fixture(),receipt=await preview();
  assert.equal(receipt.totalAmount,400);
  const results=await Promise.all([f.run(receipt),f.run(receipt)]);
  assert.deepEqual(results.map(r=>r.alreadySaved),[false,true]);
  const stored=f.docs.get("barber_payouts/"+id);
  assert.equal(stored.paidByUid,"admin");assert.equal(stored.paidByEmail,"admin@example.com");
  assert.equal(stored.paidAt,"SERVER");assert.equal(stored.totalAmount,400);
  assert.equal(f.docs.get("payout_source_guards/b").version,1);
  await assert.rejects(f.run({...receipt,totalAmount:401}),{code:"already-exists"});
});
test("forged receipt and unexpected caller roles fail without any writes",async()=>{
  const f=fixture(),receipt=await preview();
  await assert.rejects(f.run({...receipt,totalAmount:401}),{code:"failed-precondition"});
  for(const uid of ["branch","disabled",null]) await assert.rejects(f.run(receipt,{uid}),{code:uid?"permission-denied":"unauthenticated"});
  await assert.rejects(f.run(receipt,{data:{id:"wrong",receipt}}),{code:"invalid-argument"});
  assert.equal(f.docs.has("barber_payouts/"+id),false);
  assert.equal(f.docs.has("payout_source_guards/b"),false);
});
test("new advance invalidates the stale receipt; fresh amount saves and later edits are denied",async()=>{
  const f=fixture(),receipt=await preview();
  await f.mutate();
  await assert.rejects(f.run(receipt),{code:"failed-precondition"});
  const fresh=await preview([advance()]);
  assert.equal(fresh.totalAmount,300);
  await f.run(fresh);
  await assert.rejects(f.mutate(advance({amount:200})),{code:"failed-precondition"});
  await assert.rejects(f.mutate(advance({id:"earlier",dateKey:"2026-11-10"})),{code:"failed-precondition"});
  assert.equal(f.docs.get("barber_advances/advance").amount,100);
  assert.equal(f.docs.get("payout_source_guards/b").version,2);
});
test("simultaneous payout and advance permit only one compatible write",async()=>{
  const f=fixture(),receipt=await preview();
  const results=await Promise.allSettled([f.run(receipt),f.mutate()]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.filter(r=>r.status==="rejected")[0].reason.code,"failed-precondition");
  assert.notEqual(f.docs.has("barber_advances/advance"),f.docs.has("barber_payouts/"+id));
});
test("future, skipped unpaid, duplicate legacy and out-of-order later paid periods fail closed",async()=>{
  const f=fixture(),receipt=await preview();
  await assert.rejects(f.run(receipt,{now:()=>new Date("2026-12-15T06:00:00Z")}),{code:"failed-precondition"});
  f.docs.set("barber_attendance/earlier",{...attendance,dateKey:"2026-11-10"});
  await assert.rejects(f.run(receipt),{code:"failed-precondition"});
  f.docs.delete("barber_attendance/earlier");
  f.docs.set("barber_payouts/legacy",{barberId,status:"paid",payoutDate:key,totalAmount:400});
  await assert.rejects(f.run(receipt),{code:"already-exists"});
  f.docs.set("barber_payouts/legacy",{barberId,status:"paid",payoutDate:"2027-01-01",totalAmount:400});
  await assert.rejects(f.run(receipt),{code:"failed-precondition"});
});
test("prior advance carryover is included, not silently discarded",async()=>{
  const f=fixture(),history=[{barberId,status:"paid",payoutDate:"2026-12-01",totalAmount:0,advanceCarryoverAmount:150}];
  f.docs.set("barber_payouts/legacy",history[0]);
  const receipt=await preview([],history);
  assert.equal(receipt.totalAmount,250);
  await f.run(receipt);
  assert.equal(f.docs.get("barber_payouts/"+id).previousAdvanceCarryoverAmount,150);
});

test("verified paid unresolved bill prevents payout for unsettled cycle until cleared",async()=>{
  const f=fixture(),receipt=await preview();
  f.docs.set("pending_sale_paid_open/pending",{barberId,branchId:"one",dateKey:day,grandTotal:100});
  await assert.rejects(f.run(receipt),{code:"failed-precondition"});
  assert.equal(f.docs.has("barber_payouts/"+id),false);
  f.docs.delete("pending_sale_paid_open/pending");
  assert.equal((await f.run(receipt)).alreadySaved,false);
  f.docs.set("pending_sale_paid_open/late",{barberId,branchId:"one",dateKey:day,grandTotal:100});
  assert.equal((await f.run(receipt)).alreadySaved,true);
});

test("unpaid supplemental receipt enters canonical payroll once; settled supplement stays out",async()=>{
  const f=fixture();
  const late={id:"late",barberId,barberName:"Barber",branchId:"one",branchName:"One",dateKey:day,
    services:[{price:100}],tipAmount:20,payoutMode:"unpaid_include"};
  f.docs.set("late_sale_reconciliations/late",late);
  f.docs.set("late_sale_reconciliations/other",{...late,id:"other",tipAmount:99,payoutMode:"paid_adjustment"});
  const stale=await preview();
  await assert.rejects(f.run(stale),{code:"failed-precondition"});
  const calc=await import("./generated/payout/payout.mjs"),cycle=calc.getPayoutCycle(calc.fromDateKey(key));
  const row=calc.buildPayoutRows([late],[attendance],[])[0];
  const receipt=calc.createPayoutWriteData(cycle,row,{uid:"admin",email:"admin@example.com"});
  assert.deepEqual(receipt.transactionIds,["late"]);
  assert.equal((await f.run(receipt)).alreadySaved,false);
  assert.deepEqual(f.docs.get("barber_payouts/"+id).transactionIds,["late"]);
  assert.equal((await f.run(receipt)).alreadySaved,true);
});
