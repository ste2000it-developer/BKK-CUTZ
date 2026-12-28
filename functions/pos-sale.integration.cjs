"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createSaleStore } = require("./pos-sale-firestore");
const { recordPosSale, bangkokDate, checkoutRequestHash } = require("./pos-sale");
const { reviewPendingPosSale } = require("./pending-sale-review");

test("trusted checkout commits original receipt once in a real Firestore demo transaction", async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^(127\.0\.0\.1|localhost):\d+$/);
  const app = initializeApp({ projectId: "demo-bkk-cutz-security" }, "checkout-integration");
  const db = getFirestore(app);
  const now = new Date(), dateKey = bangkokDate(now);
  const branchId = "integration-branch", uid = "integration-user", barberId = "integration-barber", serviceId = "integration-cut";
  const seed = [
    ["users", uid, { active: true, role: "branch", branchId }],
    ["branches", branchId, { active: true, serviceGroup: "integration-group", name: "Integration" }],
    ["barbers", barberId, { active: true, name: "Barber" }],
    ["barber_presence", barberId, { active: true, branchId, dateKey, barberId, barberName: "Barber" }],
    ["services", serviceId, { active: true, groupId: "integration-group", serviceCode: "haircut", type: "fixed", price: 120, name: "Haircut" }],
  ];
  const data = {
    id: "integration-receipt", branchId, branchName: "Integration", serviceGroup: "integration-group", barberId, barberName: "Barber",
    services: [{ id: serviceId, serviceCode: "haircut", name: "Haircut", type: "fixed", price: 120, basePrice: 120 }],
    serviceTotal: 120, total: 120, tipAmount: 0, grandTotal: 120,
    paymentMethod: "cash", slipStoragePath: null, dateKey, createdAt: now.toISOString(), source: "pos",
  };
  seed.push(["users","integration-review-admin",{active:true,role:"admin"}]);
  const raceId="integration-review-race";
  const raceSale={...data,id:raceId};
  const review=(data, actor=uid)=>reviewPendingPosSale({uid:actor,data,db:createSaleStore(db),now:()=>now,serverTimestamp:()=>FieldValue.serverTimestamp()});
  const reviewCollections=["transactions","pending_sale_reviews","pending_sale_resolutions","pending_sale_payloads","pending_sale_paid_claims","pending_sale_paid_open"];
  const raceRefs=reviewCollections.map(c=>db.collection(c).doc(raceId));
  const paidId="integration-paid-race",paidSale={...data,id:paidId};
  const paidRefs=reviewCollections.map(c=>db.collection(c).doc(paidId));
  const lateId="integration-late-race",lateSale={...data,id:lateId},lateHash=checkoutRequestHash(lateSale);
  const lateRefs=[...reviewCollections,"late_sale_reconciliations"].map(c=>db.collection(c).doc(lateId));
  seed.push(["barber_attendance",dateKey+"_"+branchId+"_"+barberId,{branchId,dateKey,barberId,attended:true}]);
  const admin="integration-review-admin",hash=checkoutRequestHash(paidSale);
  const mark=()=>review({action:"markPaid",id:paidId,checkoutRequestHash:hash,verifiedSatang:12000,evidence:"Demo payment independently checked",confirmed:true},admin);
  const recover=()=>review({action:"recoverPaid",id:paidId,checkoutRequestHash:hash},admin);
  const refund=()=>review({action:"cancel",id:paidId,checkoutRequestHash:hash,disposition:"refunded",reason:"Demo full refund",confirmed:true},admin);
  const closingId = branchId + "_" + dateKey;
  const ref = (c, id) => db.collection(c).doc(id);
  const run = (sale = data) => recordPosSale({
    uid, data: sale, db: createSaleStore(db), now: () => now,
    serverTimestamp: () => FieldValue.serverTimestamp(),
    verifySlip: async () => { throw new Error("Cash checkout must not check slips"); },
  });
  try {
    await Promise.all([...raceRefs.map(r=>r.delete()),...paidRefs.map(r=>r.delete()),...lateRefs.map(r=>r.delete()),ref("transactions", data.id).delete(), ref("transactions", "integration-new-sale").delete(),
      ref("daily_closings", closingId).delete(), ref("payout_source_guards", barberId).delete(), ...seed.map(([c, id, row]) => ref(c, id).set(row))]);
    const results = await Promise.all([run(), run()]);
    assert.equal(results.filter(r => !r.alreadySaved).length, 1);
    assert.equal(results.filter(r => r.alreadySaved).length, 1);
    const row = (await ref("transactions", data.id).get()).data();
    assert.equal(row.total, 120);
    assert.equal(row.services[0].name, "Haircut");
    assert.equal(typeof row.createdAtServer.toDate, "function");
    assert.equal(row.checkoutUid, uid);
    // Verify both operations contend on the same absent sale/resolution in a real transaction.
    assert.equal((await review({action:"request",sale:raceSale})).status,"pending");
    const outcomes=await Promise.allSettled([run(raceSale),review({action:"cancel",id:raceId,
      checkoutRequestHash:checkoutRequestHash(raceSale),disposition:"not_received",reason:"Demo payment not received",confirmed:true},"integration-review-admin")]);
    assert.equal(outcomes.filter(r=>r.status==="fulfilled").length,1);
    const [raceReceipt,,raceResolution]=await Promise.all(raceRefs.map(r=>r.get()));
    assert.notEqual(raceReceipt.exists,raceResolution.exists);
    assert.equal((await review({action:"request",sale:raceSale})).status,raceReceipt.exists?"recorded":"cancelled");
    // A verified paid handoff holds the original ID; recovery vs refund races
    // on actual Firestore documents, not only an in-memory mutex.
    await review({action:"request",sale:paidSale});
    assert.equal((await mark()).status,"paid_pending");
    await assert.rejects(run(paidSale),{code:"failed-precondition"});
    const paidRace=await Promise.allSettled([recover(),refund()]);
    assert.equal(paidRace.filter(r=>r.status==="fulfilled").length,1);
    const [paidReceipt,,paidResolution,,claim,open]=await Promise.all(paidRefs.map(r=>r.get()));
    assert.notEqual(paidReceipt.exists,paidResolution.exists);
    assert.equal(claim.exists,true);assert.equal(open.exists,false);
    assert.equal((await review({action:"request",sale:paidSale})).status,paidReceipt.exists?"recorded":"cancelled");
    await ref("daily_closings", closingId).set({ branchId, dateKey });
    await review({action:"request",sale:lateSale});
    await review({action:"markPaid",id:lateId,checkoutRequestHash:lateHash,verifiedSatang:12000,evidence:"Demo late payment",confirmed:true},admin);
    const lateInput={action:"reconcileLate",id:lateId,checkoutRequestHash:lateHash,cashHandling:"separate_cash",
      cashEvidence:"Demo separately held cash",serviceEvidence:"Demo service verified",payoutMode:"unpaid_include",
      payoutAdjustmentId:"",extraPaidSatang:0,payrollEvidence:"Demo attendance verified",confirmed:true};
    const lateOutcome=await Promise.allSettled([review(lateInput,admin),review({action:"cancel",id:lateId,
      checkoutRequestHash:lateHash,disposition:"refunded",reason:"Demo refund verified",confirmed:true},admin)]);
    assert.equal(lateOutcome.filter(r=>r.status==="fulfilled").length,1);
    const [lateReceipt,,lateResolution,,,lateOpen,supplement]=await Promise.all(lateRefs.map(r=>r.get()));
    assert.equal(lateReceipt.exists,false);assert.equal(lateOpen.exists,false);assert.notEqual(lateResolution.exists,supplement.exists);
    const listed=await review({action:"listLate",start:dateKey,end:dateKey,cursor:null},admin);
    assert.equal(listed.rows.some(row=>row.id===lateId),supplement.exists);
    assert.equal((await review({action:"request",sale:lateSale})).status,supplement.exists?"reconciled":"cancelled");
    assert.deepEqual((await ref("daily_closings",closingId).get()).data(),{branchId,dateKey});
    await assert.rejects(run({ ...data, id: "integration-new-sale" }), { code: "failed-precondition" });
    assert.equal((await ref("transactions", "integration-new-sale").get()).exists, false);
    assert.equal((await run()).alreadySaved, true);
  } finally {
    await Promise.all([...raceRefs.map(r=>r.delete()),...paidRefs.map(r=>r.delete()),...lateRefs.map(r=>r.delete()),ref("transactions", data.id).delete(), ref("transactions", "integration-new-sale").delete(),
      ref("daily_closings", closingId).delete(), ref("payout_source_guards", barberId).delete(), ...seed.map(([c, id]) => ref(c, id).delete())]);
    await db.terminate();
    await deleteApp(app);
  }
});
