"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createSaleStore } = require("./pos-sale-firestore");
const { recordPayout } = require("./record-payout");
const { mutateCash } = require("./cash-mutations");

test("real Firestore serializes payout against an advance and prevents duplicate settlement", {timeout:120000}, async()=>{
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "",/^(127\.0\.0\.1|localhost):\d+$/);
  const app=initializeApp({projectId:"demo-bkk-cutz-security"},"payout-integration");
  const db=getFirestore(app), store=createSaleStore(db);
  const calc=await import("./generated/payout/payout.mjs");
  const uid="payout-integration-admin", barberId="payout-integration-barber";
  const key="2026-12-16", dateKey="2026-12-10", id=key+"_"+barberId, advanceId="payout-integration-advance";
  const attendance={barberId,barberName:"Barber",dateKey,branchId:"one",branchName:"One",attended:true};
  const advance={id:advanceId,barberId,barberName:"Barber",dateKey,branchId:"",branchName:"",
    amount:100,reason:"",note:"",source:"admin",createdAt:"2026-12-10T00:00:00.000Z",
    type:"advance",status:"active",createdByUid:uid,createdByEmail:""};
  const seed=[["users",uid,{active:true,role:"admin"}],["barber_attendance","payout-integration-attendance",attendance]];
  const ref=(c,i)=>db.collection(c).doc(i);
  const cleanup=async()=>{
    const audits=await db.collection("cash_mutation_audit").where("recordId","==",advanceId).get();
    await Promise.all([...seed.map(([c,i])=>ref(c,i).delete()),ref("barber_payouts",id).delete(),
      ref("barber_advances",advanceId).delete(),ref("payout_source_guards",barberId).delete(),...audits.docs.map(d=>d.ref.delete())]);
  };
  const cycle=calc.getPayoutCycle(calc.fromDateKey(key));
  const preview=(advances=[])=>calc.createPayoutWriteData(cycle,calc.buildPayoutRows([], [attendance], advances)[0],{uid:"untrusted"});
  const params={uid,email:"admin@example.com",db:store,now:()=>new Date("2026-12-25T06:00:00Z"),serverTimestamp:()=>FieldValue.serverTimestamp()};
  const pay=(receipt)=>recordPayout({...params,data:{id,receipt}});
  const edit=(record)=>mutateCash({...params,data:{action:"saveAdvance",record}});
  try{
    await cleanup();
    await Promise.all(seed.map(([c,i,row])=>ref(c,i).set(row)));
    const [p,a]=await Promise.allSettled([pay(preview()), edit(advance)]);
    assert.equal([p,a].filter(r=>r.status==="fulfilled").length,1,JSON.stringify([p,a]));
    const rejected=[p,a].find(r=>r.status==="rejected");
    assert.equal(rejected.reason.code,"failed-precondition");
    if(a.status==="fulfilled"){
      assert.equal((await ref("barber_payouts",id).get()).exists,false);
      const fresh=preview([advance]);
      const results=await Promise.all([pay(fresh),pay(fresh)]);
      assert.equal(results.filter(r=>r.alreadySaved).length,1);
      assert.equal((await ref("barber_payouts",id).get()).data().totalAmount,300);
    }else{
      assert.equal((await ref("barber_advances",advanceId).get()).exists,false);
      assert.equal((await pay(preview())).alreadySaved,true);
      assert.equal((await ref("barber_payouts",id).get()).data().totalAmount,400);
    }
    assert.equal((await ref("barber_payouts",id).get()).data().paidByUid,uid);
    await assert.rejects(edit({...advance,amount:200}),{code:"failed-precondition"});
  }finally{await cleanup();await db.terminate();await deleteApp(app);}
});
