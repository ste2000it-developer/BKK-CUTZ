"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createSaleStore } = require("./pos-sale-firestore");
const { recordPosSale, bangkokDate } = require("./pos-sale");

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
  const closingId = branchId + "_" + dateKey;
  const ref = (c, id) => db.collection(c).doc(id);
  const run = (sale = data) => recordPosSale({
    uid, data: sale, db: createSaleStore(db), now: () => now,
    serverTimestamp: () => FieldValue.serverTimestamp(),
    verifySlip: async () => { throw new Error("Cash checkout must not check slips"); },
  });
  try {
    await Promise.all([ref("transactions", data.id).delete(), ref("transactions", "integration-new-sale").delete(),
      ref("daily_closings", closingId).delete(), ref("payout_source_guards", barberId).delete(), ...seed.map(([c, id, row]) => ref(c, id).set(row))]);
    const results = await Promise.all([run(), run()]);
    assert.equal(results.filter(r => !r.alreadySaved).length, 1);
    assert.equal(results.filter(r => r.alreadySaved).length, 1);
    const row = (await ref("transactions", data.id).get()).data();
    assert.equal(row.total, 120);
    assert.equal(row.services[0].name, "Haircut");
    assert.equal(typeof row.createdAtServer.toDate, "function");
    assert.equal(row.checkoutUid, uid);
    await ref("daily_closings", closingId).set({ branchId, dateKey });
    await assert.rejects(run({ ...data, id: "integration-new-sale" }), { code: "failed-precondition" });
    assert.equal((await ref("transactions", "integration-new-sale").get()).exists, false);
    assert.equal((await run()).alreadySaved, true);
  } finally {
    await Promise.all([ref("transactions", data.id).delete(), ref("transactions", "integration-new-sale").delete(),
      ref("daily_closings", closingId).delete(), ref("payout_source_guards", barberId).delete(), ...seed.map(([c, id]) => ref(c, id).delete())]);
    await db.terminate();
    await deleteApp(app);
  }
});
