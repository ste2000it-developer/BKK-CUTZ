"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { closeStore, summarize } = require("./cash-closing");
const { mutateCash } = require("./cash-mutations");
const { recordPosSale } = require("./pos-sale");
const { bangkokDate } = require("./cash-day");
const now = new Date("2026-12-25T06:00:00.000Z"), dateKey = bangkokDate(now);
const branchId = "one", uid = "u", barberId = "b", dayId = branchId + "_" + dateKey;
const scope = { branchId, dateKey };
const sale = (patch = {}) => ({
  id: "sale", ...scope, branchName: "One", serviceGroup: "g", barberId, barberName: "Barber",
  services: [{id:"cut",serviceCode:"haircut",name:"Cut",type:"fixed",price:100,basePrice:100}],
  total: 100, serviceTotal: 100, tipAmount: 0, grandTotal: 100, paymentMethod: "cash",
  slipStoragePath: null, createdAt: now.toISOString(), source: "pos", ...patch,
});
const expense = (patch = {}) => ({ id: "expense", ...scope, branchName: "One", barberId, barberName: "Barber", amount: 20,
  reason: "Supplies", note: "", source: "pos", createdAt: now.toISOString(), ...patch });
const advance = (patch = {}) => ({ ...expense({ id: "tip", amount: 10, reason: "" }), type: "tip", status: "active", createdByUid: "", createdByEmail: "", ...patch });
const summary = (cashSales=0, shopExpenses=0, cashTipWithdrawals=0) => ({ branchId, businessDate:dateKey, cashSales, shopExpenses, cashTipWithdrawals, expectedCash:cashSales-shopExpenses-cashTipWithdrawals });
const closing = (patch={}) => ({ ...scope, closerId:barberId, closerName:"Barber", summary:summary(), actualCash:0, ...patch });
function fixture() {
  const docs = new Map(Object.entries({
    "users/u":{role:"branch",active:true,branchId}, "users/admin":{role:"admin",active:true}, "users/other":{role:"branch",active:true,branchId:"two"},
    "branches/one":{name:"One",active:true,serviceGroup:"g"}, "barbers/b":{name:"Barber",active:true},
    "barber_presence/b":{...scope,barberId,barberName:"Barber",active:true,checkInAt:"CHECK_IN"},
    ["barber_attendance/"+dateKey+"_one_b"]:{...scope,barberId,barberName:"Barber",active:true,attended:true,checkInAt:"CHECK_IN"},
    "services/cut":{active:true,groupId:"g",name:"Cut",type:"fixed",serviceCode:"haircut",price:100},
  }));
  let queue = Promise.resolve();
  const db={run(fn) {
    const work=queue.then(async()=>{
      const changes=new Map(); let wrote=false;
      function key(c,i){return c+"/"+i;}
      function checkRead(){assert.equal(wrote,false,"reads must precede writes");}
      function write(c,i,row){wrote=true;changes.set(key(c,i),row);}
      const result=await fn({
        get:async(c,i)=>{checkRead();return docs.get(key(c,i));},
        listDay:async(c,b,d)=>{checkRead();return [...docs].filter(([k,v])=>k.startsWith(c+"/")&&v.branchId===b&&v.dateKey===d).map(([k,v])=>({...v,id:k.slice(c.length+1)}));},
        listBarber:async(c,b)=>{checkRead();return [...docs].filter(([k,v])=>k.startsWith(c+"/")&&v.barberId===b).map(([k,v])=>({...v,id:k.slice(c.length+1)}));},
        set:write, create(c,i,row){assert.ok(!docs.has(key(c,i)));write(c,i,row);},
        update(c,i,row){assert.ok(docs.has(key(c,i)));write(c,i,{...docs.get(key(c,i)),...row});},
        delete(c,i){write(c,i,null);},
      });
      for(const [k,v] of changes){if(v===null)docs.delete(k);else docs.set(k,structuredClone(v));}
      return result;
    });
    queue=work.catch(()=>{});return work;
  }};
  const args={uid,db,now:()=>now,serverTimestamp:()=>"SERVER_TIME"};
  return {docs, close:(data=closing(),actor=uid)=>closeStore({...args,uid:actor,data}),
    mutate:(action,actor=uid)=>mutateCash({...args,uid:actor,data:action}),
    sell:(data=sale())=>recordPosSale({...args,data,verifySlip:async()=>{}})};
}
const reject = (promise,code)=>assert.rejects(promise,{code});
test("server recalculates from cash only, excludes cancelled bills, transfer tips and owner advances, counts satang",()=>{
  const result=summarize(branchId,dateKey,[sale({grandTotal:0.3}),sale({paymentMethod:"scan"}),sale({status:" Cancelled "})],
    [expense({amount:0.1}),expense({branchId:"other"})],[advance({amount:0.1,status:"deducted"}),advance({source:"admin"})]);
  assert.equal(result.expectedCash,0.1);
  assert.throws(()=>summarize(branchId,dateKey,[sale({grandTotal:NaN})],[],[]));
});
test("closing commits the actual summary, presence, attendance, notification and version atomically; retry is idempotent",async()=>{
  const f=fixture();
  await f.sell(); await f.mutate({action:"saveExpense",record:expense()}); await f.mutate({action:"saveAdvance",record:advance()});
  const data=closing({summary:summary(100,20,10),actualCash:65});
  const result=await f.close(data);
  assert.equal(result.alreadyClosed,false);
  const row=f.docs.get("daily_closings/"+dayId);
  assert.equal(row.expectedCash,70);assert.equal(row.difference,-5);assert.equal(row.cashDayVersion,4);
  assert.equal(f.docs.get("cash_day_guards/"+dayId).version,4);
  assert.equal(f.docs.get("barber_presence/b").active,false);
  assert.equal(f.docs.get("barber_attendance/"+dateKey+"_one_b").checkInAt,"CHECK_IN");
  assert.equal(f.docs.get("admin_notifications/store-closed_"+dayId).type,"store_closed");
  assert.equal((await f.close(data)).alreadyClosed,true);
  assert.equal(f.docs.get("cash_day_guards/"+dayId).version,4);
  await reject(f.close({...data,actualCash:66}),"already-exists");
});
test("stale preview, another branch, bad date, invalid cash and incomplete attendance fail without writes",async()=>{
  const f=fixture();await f.sell();
  await reject(f.close(),"failed-precondition");
  await reject(f.close(closing({summary:summary(100),actualCash:100}),"other"),"permission-denied");
  await reject(f.close(closing({actualCash:-1})),"invalid-argument");
  await reject(f.close(closing({dateKey:"2026-12-24",summary:{...summary(),businessDate:"2026-12-24"}})),"failed-precondition");
  f.docs.delete("barber_attendance/"+dateKey+"_one_b");
  await reject(f.close(closing({summary:summary(100),actualCash:100})),"failed-precondition");
  assert.equal(f.docs.get("barber_presence/b").active,true);
  assert.equal(f.docs.has("daily_closings/"+dayId),false);
});
test("sale and close ordering: sale first invalidates stale close; close first prevents sale",async()=>{
  const f=fixture(); const first=await Promise.allSettled([f.sell(),f.close()]);
  assert.equal(first[0].status,"fulfilled");assert.equal(first[1].status,"rejected");
  assert.equal(f.docs.has("daily_closings/"+dayId),false);
  const g=fixture();const second=await Promise.allSettled([g.close(),g.sell()]);
  assert.equal(second[0].status,"fulfilled");assert.equal(second[1].status,"rejected");
  assert.equal(g.docs.has("transactions/sale"),false);
});
test("void retains original fields and audit; cannot alter closed day or another branch",async()=>{
  const f=fixture();await f.sell();
  const action={action:"voidSale",id:"sale",barberId,barberName:"Barber",reason:"Wrong order"};
  await reject(f.mutate(action,"other"),"permission-denied");
  await f.mutate(action);
  assert.equal(f.docs.get("transactions/sale").total,100);
  assert.equal(f.docs.get("transactions/sale").status,"voided");
  assert.equal([...f.docs.keys()].filter(k=>k.startsWith("cash_mutation_audit/")).length,1);
  assert.equal((await f.mutate(action)).alreadySaved,true);
  await f.close();
  const g=fixture();await g.sell();await g.close(closing({summary:summary(100),actualCash:100}));
  await reject(g.mutate(action),"failed-precondition");
});
test("cash expenses and tip withdrawals have guarded retries and reject invalid role/type",async()=>{
  const f=fixture();
  await reject(f.mutate({action:"saveExpense",record:expense({amount:-1})}),"invalid-argument");
  await reject(f.mutate({action:"saveExpense",record:expense()},"other"),"permission-denied");
  await reject(f.mutate({action:"saveAdvance",record:advance({type:"advance"})}),"permission-denied");
  await f.mutate({action:"saveExpense",record:expense()});
  assert.equal((await f.mutate({action:"saveExpense",record:expense()})).alreadySaved,true);
  await reject(f.mutate({action:"saveExpense",record:expense({amount:25})}),"already-exists");
  await f.mutate({action:"saveAdvance",record:advance()});
  assert.equal(f.docs.get("cash_day_guards/"+dayId).version,2);
  await f.close(closing({summary:summary(0,20,10)}));
  await reject(f.mutate({action:"saveExpense",record:expense({id:"new"})}),"failed-precondition");
  await reject(f.mutate({action:"saveAdvance",record:advance({id:"new"})}),"failed-precondition");
  await reject(f.mutate({action:"deleteExpense",id:"expense"},"admin"),"failed-precondition");
  await reject(f.mutate({action:"saveAdvance",record:advance({amount:11})},"admin"),"failed-precondition");
  await reject(f.mutate({action:"deleteAdvance",id:"tip"},"admin"),"failed-precondition");
});
test("open admin expense edits are audited; cannot move a closed expense to an open date",async()=>{
  const f=fixture();await f.mutate({action:"saveExpense",record:expense()});
  await f.mutate({action:"saveExpense",record:expense({amount:25})},"admin");
  const audits=[...f.docs].filter(([k])=>k.startsWith("cash_mutation_audit/")).map(([,v])=>v);
  assert.equal(audits[1].before.amount,20);assert.equal(audits[1].after.amount,25);
  await f.close(closing({summary:summary(0,25)}));
  await reject(f.mutate({action:"saveExpense",record:expense({dateKey:"2026-12-26"})},"admin"),"failed-precondition");
});
test("owner advance and status-only settlement do not alter closed till totals",async()=>{
  const f=fixture();await f.mutate({action:"saveAdvance",record:advance()});
  await f.close(closing({summary:summary(0,0,10)}));
  const version=f.docs.get("cash_day_guards/"+dayId).version;
  await f.mutate({action:"saveAdvance",record:advance({status:"deducted"})},"admin");
  const salary=advance({id:"salary",type:"advance",source:"admin",branchId:"",branchName:""});
  await f.mutate({action:"saveAdvance",record:salary},"admin");
  await f.mutate({action:"deleteAdvance",id:"salary"},"admin");
  assert.equal(f.docs.get("cash_day_guards/"+dayId).version,version);
  assert.equal(f.docs.get("daily_closings/"+dayId).cashTipWithdrawals,10);
  await reject(f.mutate({action:"saveAdvance",record:advance({status:"cancelled"})},"admin"),"failed-precondition");
});

test("unresolved verified paid bill blocks fresh close, without editing the existing receipt",async()=>{
  const f=fixture();
  f.docs.set("pending_sale_paid_open/pending",{...scope,barberId,grandTotal:100});
  await reject(f.close(),"failed-precondition");
  assert.equal(f.docs.has("daily_closings/"+dayId),false);
  f.docs.delete("pending_sale_paid_open/pending");
  assert.equal((await f.close()).alreadyClosed,false);
  f.docs.set("pending_sale_paid_open/late",{...scope,barberId,grandTotal:100});
  assert.equal((await f.close()).alreadyClosed,true);
  assert.equal(f.docs.get("daily_closings/"+dayId).expectedCash,0);
});
