"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const {createSaleStore}=require("./pos-sale-firestore");
const {adjustFinance}=require("./financial-adjustments");

test("real Firestore: competing approvals preserve one effective amount and immutable originals", {timeout:120000},async()=>{
  assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(127\.0\.0\.1|localhost):\d+$/);
  const app=initializeApp({projectId:"demo-bkk-cutz-security"},"adjustment-integration");
  const db=getFirestore(app),store=createSaleStore(db);
  const uid="adjustment-integration-admin",branchId="adjustment-integration-branch",dateKey="2026-12-10",targetId=branchId+"_"+dateKey;
  const original={branchId,branchName:"Integration",dateKey,businessDate:dateKey,actualCash:100,expectedCash:90,difference:10};
  const base={action:"request",targetType:"cash",targetId,expectedVersion:0,beforeSatang:10000,reason:"Recount cash",evidenceRef:"COUNT-01"};
  const a={...base,id:randomUUID(),afterSatang:11000},b={...base,id:randomUUID(),afterSatang:12000};
  const ref=(c,i)=>db.collection(c).doc(i);
  const head=ref("financial_adjustment_heads","cash_"+targetId);
  const requestRefs=[a,b].map(r=>ref("financial_adjustments",r.id)),decisionRefs=[a,b].map(r=>ref("financial_adjustment_decisions",r.id));
  const cleanup=()=>Promise.all([ref("users",uid),ref("daily_closings",targetId),head,...requestRefs,...decisionRefs].map(r=>r.delete()));
  const run=data=>adjustFinance({uid,data,db:store,now:()=>new Date("2026-12-25T06:00Z"),serverTimestamp:()=>FieldValue.serverTimestamp()});
  const approve=r=>run({action:"decide",id:r.id,decision:"approved",note:""});
  try{
    await cleanup();
    await Promise.all([ref("users",uid).set({role:"admin",active:true}),ref("daily_closings",targetId).set(original)]);
    await Promise.all([run(a),run(b)]);
    assert.equal((await head.get()).exists,false);
    const outcomes=await Promise.allSettled([approve(a),approve(b)]);
    assert.equal(outcomes.filter(o=>o.status==="fulfilled").length,1,JSON.stringify(outcomes));
    assert.equal(outcomes.find(o=>o.status==="rejected").reason.code,"failed-precondition");
    const winner=outcomes[0].status==="fulfilled"?a:b,loser=winner===a?b:a;
    const effective=(await head.get()).data();
    assert.equal(effective.effectiveSatang,winner.afterSatang);
    assert.equal(effective.version,1);
    assert.equal(effective.lastAdjustmentId,winner.id);
    assert.equal((await approve(winner)).alreadySaved,true);
    assert.equal((await run(winner)).alreadySaved,true);
    await run({action:"decide",id:loser.id,decision:"rejected",note:"Stale after another approval"});
    const saved=(await ref("financial_adjustment_decisions",winner.id).get()).data();
    assert.equal(saved.decidedByUid,uid);
    assert.equal(typeof saved.decidedAt.toDate,"function");
    assert.deepEqual((await ref("daily_closings",targetId).get()).data(),original);
    assert.equal((await head.get()).data().version,1);
  } finally { await cleanup();await db.terminate();await deleteApp(app); }
});
