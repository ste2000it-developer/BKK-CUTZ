"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {adjustFinance}=require("./financial-adjustments");
const cashId="one_2026-12-10",payoutId="2026-12-16_b";
const original={branchId:"one",branchName:"One",dateKey:"2026-12-10",businessDate:"2026-12-10",actualCash:100,expectedCash:90,difference:10};
const payout={barberId:"b",barberName:"Barber",payoutCycleId:"2026-12-16",payoutDate:"2026-12-16",status:"paid",totalAmount:400};
const req=(overrides={})=>({action:"request",id:randomUUID(),targetType:"cash",targetId:cashId,expectedVersion:0,beforeSatang:10000,afterSatang:11000,reason:"Count correction",evidenceRef:"CASH-001",...overrides});
const decide=(id,decision="approved",note="")=>({action:"decide",id,decision,note});
function fixture(){
  const docs=new Map(Object.entries({"users/admin":{active:true,role:"admin"},"users/other":{active:true,role:"admin"},
    "users/branch":{active:true,role:"branch"},"users/disabled":{active:false,role:"admin"},
    ["daily_closings/"+cashId]:structuredClone(original),["barber_payouts/"+payoutId]:structuredClone(payout)}));
  let queue=Promise.resolve();
  const db={run(fn){
    const work=queue.then(async()=>{
      const writes=[];let wrote=false;
      const tx={get:async(c,i)=>{assert.equal(wrote,false);return docs.get(c+"/"+i)||null;},
        create(c,i,row){assert.equal(docs.has(c+"/"+i),false);wrote=true;writes.push([c+"/"+i,row]);},
        set(c,i,row){wrote=true;writes.push([c+"/"+i,row]);}};
      const result=await fn(tx);
      writes.forEach(([k,v])=>docs.set(k,structuredClone(v)));return result;
    });queue=work.catch(()=>{});return work;
  }};
  return {docs,run:(data,uid="admin")=>adjustFinance({uid,data,db,now:()=>new Date("2026-12-25T06:00Z"),serverTimestamp:()=>"SERVER"})};
}
const reject=(promise,code)=>assert.rejects(promise,{code});
test("request alone has no financial effect; approval records immutable history and leaves the closing unchanged",async()=>{
  const f=fixture(),r=req();
  await f.run(r);
  assert.equal(f.docs.has("financial_adjustment_heads/cash_"+cashId),false);
  assert.equal(f.docs.get("financial_adjustments/"+r.id).requestedByUid,"admin");
  assert.equal(f.docs.get("financial_adjustments/"+r.id).deltaSatang,1000);
  await f.run(decide(r.id),"other");
  assert.deepEqual(f.docs.get("daily_closings/"+cashId),original);
  assert.equal(f.docs.get("financial_adjustment_heads/cash_"+cashId).effectiveSatang,11000);
  assert.equal(f.docs.get("financial_adjustment_decisions/"+r.id).decidedByUid,"other");
  assert.equal(f.docs.get("financial_adjustment_decisions/"+r.id).decidedAt,"SERVER");
});
test("retries are idempotent; a conflicting request or decision cannot overwrite prior history",async()=>{
  const f=fixture(),r=req();
  assert.equal((await f.run(r)).alreadySaved,false);
  assert.equal((await f.run(r)).alreadySaved,true);
  await reject(f.run({...r,afterSatang:12000}),"already-exists");
  await reject(f.run(r,"other"),"already-exists");
  await f.run(decide(r.id));
  assert.equal((await f.run(decide(r.id))).alreadySaved,true);
  await reject(f.run(decide(r.id,"rejected","Invalid")),"already-exists");
  assert.equal(f.docs.get("financial_adjustment_heads/cash_"+cashId).version,1);
});
test("parallel approvals of competing corrections cannot both advance the same version",async()=>{
  const f=fixture(),a=req(),b=req({afterSatang:12000});
  await Promise.all([f.run(a),f.run(b)]);
  const result=await Promise.allSettled([f.run(decide(a.id)),f.run(decide(b.id))]);
  assert.equal(result.filter(x=>x.status==="fulfilled").length,1);
  assert.equal(result.find(x=>x.status==="rejected").reason.code,"failed-precondition");
  assert.equal(f.docs.get("financial_adjustment_heads/cash_"+cashId).version,1);
  await reject(f.run(req({expectedVersion:0,beforeSatang:10000})),"failed-precondition");
});
test("rejection appends a decision and does not change effective amount; stale pending request can be rejected",async()=>{
  const f=fixture(),a=req(),b=req({afterSatang:12000});
  await f.run(a);await f.run(b);await f.run(decide(a.id));
  await reject(f.run(decide(b.id,"rejected","")),"invalid-argument");
  await f.run(decide(b.id,"rejected","Stale correction"));
  assert.equal(f.docs.get("financial_adjustment_heads/cash_"+cashId).effectiveSatang,11000);
  assert.equal(f.docs.get("financial_adjustment_decisions/"+b.id).decision,"rejected");
});
test("second approved correction chains from actual last effective amount; zero is valid and original stays unchanged",async()=>{
  const f=fixture(),r=req();await f.run(r);await f.run(decide(r.id));
  const second=req({expectedVersion:1,beforeSatang:11000,afterSatang:0});
  await f.run(second);await f.run(decide(second.id));
  assert.equal(f.docs.get("financial_adjustment_heads/cash_"+cashId).effectiveSatang,0);
  assert.equal(f.docs.get("financial_adjustment_heads/cash_"+cashId).version,2);
  assert.deepEqual(f.docs.get("daily_closings/"+cashId),original);
});
test("payout correction is independent of commission, carryover and original receipt",async()=>{
  const f=fixture(),r=req({targetType:"payout",targetId:payoutId,beforeSatang:40000,afterSatang:40500});
  await f.run(r);await f.run(decide(r.id));
  assert.deepEqual(f.docs.get("barber_payouts/"+payoutId),payout);
  assert.equal(f.docs.get("financial_adjustment_heads/payout_"+payoutId).effectiveSatang,40500);
});
test("anonymous, inactive, and branch users cannot request or decide, even with spoofed actor fields",async()=>{
  const f=fixture(),r=req();await f.run(r);
  for(const uid of [null,"branch","disabled"]){
    const code=uid?"permission-denied":"unauthenticated";
    await reject(f.run(req(),uid),code);await reject(f.run(decide(r.id),uid),code);
  }
  await reject(f.run(req({requestedByUid:"other"})),"invalid-argument");
  assert.equal(f.docs.has("financial_adjustment_decisions/"+r.id),false);
});
test("invalid amount, reason, evidence, target scope and malformed legacy source fail closed",async()=>{
  const f=fixture();
  for(const patch of [{afterSatang:-1},{afterSatang:1.5},{afterSatang:10000000001},{afterSatang:10000},{reason:" "},{evidenceRef:" "},{evidenceRef:"x".repeat(501)},{targetType:"__proto__"},{targetId:"../wrong"}]){
    await reject(f.run(req(patch)),"invalid-argument");
  }
  // A missing target cannot be manufactured by client data.
  await reject(f.run(req({targetId:"missing"})),"not-found");
  f.docs.set("daily_closings/"+cashId,{...original,branchId:"other"});
  await reject(f.run(req()),"failed-precondition");
  f.docs.set("barber_payouts/"+payoutId,{...payout,status:"pending"});
  await reject(f.run(req({targetType:"payout",targetId:payoutId,beforeSatang:40000})),"failed-precondition");
});
