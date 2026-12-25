const { test } = require("node:test");
const assert = require("node:assert/strict");
const { recordPosSale, validateSlipMetadata, MAX_SERVICES } = require("./pos-sale");
const day = "2026-12-24", time = new Date("2026-12-24T05:00:00.000Z");
const line = (overrides = {}) => ({ id: "cut", serviceCode: "haircut", type: "fixed", name: "Cut", price: 100, basePrice: 100, ...overrides });
const total = (data, amount, tip = 0) => ({ ...data, total: amount, serviceTotal: amount, tipAmount: tip, grandTotal: amount + tip });
const sale = (patch = {}) => ({
  id: "sale", branchId: "one", branchName: "One", serviceGroup: "g", barberId: "b", barberName: "Barber",
  services: [line()], total: 100, serviceTotal: 100, tipAmount: 0, grandTotal: 100,
  paymentMethod: "cash", slipStoragePath: null, dateKey: day, createdAt: time.toISOString(), source: "pos", ...patch,
});
const catalog = (patch = {}) => ({ groupId: "g", active: true, type: "fixed", serviceCode: "haircut", name: "Cut", price: 100, ...patch });
function fixture() {
  const docs = new Map(Object.entries({
    "users/u": { active: true, role: "branch", branchId: "one" },
    "branches/one": { active: true, name: "One", serviceGroup: "g" },
    "barbers/b": { active: true, name: "Barber" },
    "barber_presence/b": { active: true, barberId: "b", branchId: "one", dateKey: day, barberName: "Barber" },
    "services/cut": catalog(),
  }));
  let queue = Promise.resolve();
  const db = { run(fn) {
    const result = queue.then(async () => {
      const writes = [];
      const value = await fn({
        get: async (c, id) => docs.get(c + "/" + id),
        set(c, id, data) { writes.push([c + "/" + id, structuredClone(data)]); },
        create(c, id, data) {
          const key = c + "/" + id;
          assert.ok(!docs.has(key)); writes.push([key, structuredClone(data)]);
        },
      });
      for (const [key, data] of writes) docs.set(key, data);
      return value;
    });
    queue = result.catch(() => {});
    return result;
  } };
  const verifySlip = async () => {};
  const run = (data = sale(), override = {}) => recordPosSale({
    uid: "u", data, db, now: () => time, serverTimestamp: () => "SERVER_TIME", verifySlip, ...override,
  });
  return { run, docs };
}
const reject = (f, data, code, overrides) => assert.rejects(f.run(data, overrides), { code });

test("cash: trusted checkout records the catalog snapshot and server timestamp", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), { id: "sale", alreadySaved: false });
  const row = f.docs.get("transactions/sale");
  assert.deepEqual(row.services, [line()]);
  assert.equal(row.grandTotal, 100);
  assert.equal(row.createdAtServer, "SERVER_TIME");
  assert.equal(row.checkoutUid, "u");
  assert.match(row.checkoutRequestHash, /^[a-f0-9]{64}$/);
});
test("same request, including concurrent retry, creates only one sale", async () => {
  const f = fixture();
  const results = await Promise.all([f.run(), f.run()]);
  assert.deepEqual(results.map(r => r.alreadySaved), [false, true]);
  f.docs.set("daily_closings/one_" + day, {});
  f.docs.delete("services/cut");
  assert.equal((await f.run(sale(), { now: () => new Date("2026-12-25T05:00:00Z") })).alreadySaved, true);
  assert.equal([...f.docs.keys()].filter(k => k.startsWith("transactions/")).length, 1);
});
test("same ID with different contents or user cannot overwrite a bill", async () => {
  const f = fixture(); await f.run();
  await reject(f, sale({ createdAt: "2026-12-24T06:00:00.000Z" }), "already-exists");
  f.docs.set("users/u2", { active: true, role: "branch", branchId: "one" });
  await reject(f, sale(), "already-exists", { uid: "u2" });
  assert.equal(f.docs.get("transactions/sale").createdAt, time.toISOString());
});
test("anonymous, admin, inactive and cross-branch callers cannot create sales", async () => {
  const f = fixture();
  await reject(f, sale(), "unauthenticated", { uid: null });
  await reject(f, sale({ branchId: "two" }), "permission-denied");
  f.docs.set("users/u", { active: false, role: "branch", branchId: "one" });
  await reject(f, sale(), "permission-denied");
  f.docs.set("users/u", { active: true, role: "admin", branchId: "one" });
  await reject(f, sale(), "permission-denied");
});
test("inactive branch or mismatched service group is rejected", async () => {
  const f = fixture();
  f.docs.set("branches/one", { active: false, serviceGroup: "g", name: "One" });
  await reject(f, sale(), "permission-denied");
  f.docs.set("branches/one", { active: true, serviceGroup: "other", name: "One" });
  await reject(f, sale(), "failed-precondition");
});
test("closing, disabled barber, another branch's presence and forged date are rejected", async () => {
  const f = fixture();
  f.docs.set("daily_closings/one_" + day, {});
  await reject(f, sale(), "failed-precondition");
  f.docs.delete("daily_closings/one_" + day);
  f.docs.set("barbers/b", { active: false });
  await reject(f, sale(), "failed-precondition");
  f.docs.set("barbers/b", { active: true });
  f.docs.set("barber_presence/b", { ...f.docs.get("barber_presence/b"), branchId: "two" });
  await reject(f, sale(), "failed-precondition");
  await reject(f, sale({ dateKey: "2026-12-23", createdAt: "2026-12-23T05:00:00.000Z" }), "failed-precondition");
});
test("rejects forged price even if all forged totals agree, stale price and inactive catalog", async () => {
  const f = fixture();
  await reject(f, total(sale({ services: [line({ price: 1 })] }), 1), "failed-precondition");
  f.docs.set("services/cut", catalog({ price: 200 }));
  await reject(f, sale(), "failed-precondition");
  f.docs.set("services/cut", catalog({ active: false }));
  await reject(f, sale(), "failed-precondition");
  f.docs.set("services/cut", catalog({ groupId: "other" }));
  await reject(f, sale(), "failed-precondition");
});
test("rejects mismatched totals, missing service, duplicate IDs, malformed or extra nested fields", async () => {
  const f = fixture();
  for (const data of [sale({ grandTotal: 99 }), sale({ serviceTotal: 99 }), sale({ total: 99 }),
    sale({ services: [line({ id: "missing" })] })]) await reject(f, data, "failed-precondition");
  for (const data of [sale({ services: [line(), line()] }), sale({ services: [line({ price: "100" })] }),
    sale({ services: [line({ unexpected: true })] }), sale({ services: [line({ name: "x".repeat(257) })] }),
    sale({ createdAtServer: "forged" }), sale({ total: -1 })]) await reject(f, data, "invalid-argument");
  assert.equal(f.docs.has("transactions/sale"), false);
});
test("valid choice, shave range and manual-price custom service work; bad options are rejected", async () => {
  const f = fixture();
  f.docs.set("services/choice", catalog({ type: "choice", name: "Wash", serviceCode: "wash", price: 0, choices: [30, 50] }));
  f.docs.set("services/range", catalog({ type: "choice", name: "Shave", serviceCode: "shave", price: 0, choices: [150, 200] }));
  f.docs.set("services/custom", catalog({ type: "custom", name: "Custom", serviceCode: "custom", price: 0 }));
  const choice = line({ id: "choice", type: "choice", name: "Wash", serviceCode: "wash", price: 50, basePrice: 0 });
  const range = line({ id: "range", type: "choice", name: "Shave", serviceCode: "shave", price: 175, basePrice: 0 });
  const custom = line({ id: "custom", type: "custom", name: "Custom", serviceCode: "custom", price: 12.25, basePrice: 0, detail: "Extra" });
  for (const bad of [line({ ...choice, price: 49 }), line({ ...range, price: 201 }), line({ ...range, price: 150.5 })]) {
    await reject(f, total(sale({ services: [bad] }), bad.price), "failed-precondition");
  }
  await reject(f, total(sale({ services: [{ ...custom, detail: "" }] }), custom.price), "invalid-argument");
  await f.run(total(sale({ services: [choice, range, custom] }), 237.25));
  assert.equal(f.docs.get("transactions/sale").total, 237.25);
});
test("valid free haircut and percent discounts are retained", async () => {
  for (const [type, percent, amount, name] of [["free_cut", 0, 100, "ตัดผมฟรี 1 ครั้ง"], ["half_cut", 50, 50, "ส่วนลดค่าตัดผม 50%"]]) {
    const f = fixture();
    f.docs.set("services/discount", catalog({ type, name: "Discount", serviceCode: type, price: 0, discountPercent: percent }));
    const discount = line({ id: "discount", type, name, serviceCode: type, basePrice: 0, price: -amount,
      discountAmount: amount, discountPercent: percent, targetServiceCode: "haircut" });
    await reject(f, total(sale({ services: [discount] }), 0), "failed-precondition");
    await reject(f, total(sale({ services: [line(), { ...discount, price: -1, discountAmount: 1 }] }), 99), "failed-precondition");
    f.docs.set("services/discount2", f.docs.get("services/discount"));
    await reject(f, total(sale({ services: [line(), discount, { ...discount, id: "discount2" }] }), Math.max(0, 100 - amount * 2)), "invalid-argument");
    await f.run(total(sale({ services: [line(), discount] }), 100 - amount));
  }
});
test("scan requires matching path and slip; valid scan tip and metadata work", async () => {
  const f = fixture();
  const data = total(sale({ paymentMethod: "scan", slipStoragePath: "payment_slips/one/" + day + "/sale.jpg" }), 100, 20);
  const metadata = { size: "200", contentType: "image/jpeg", metadata: { transactionId: data.id, branchId: data.branchId,
    barberId: data.barberId, barberName: data.barberName, serviceTotal: "100", tipAmount: "20", grandTotal: "120", paymentMethod: "scan", createdAt: data.createdAt } };
  await reject(f, { ...data, slipStoragePath: "payment_slips/two/" + day + "/sale.jpg" }, "invalid-argument");
  await reject(f, { ...data, tipAmount: 20.5 }, "invalid-argument");
  await reject(f, data, "failed-precondition", { verifySlip: async (d) => validateSlipMetadata(d, { ...metadata, metadata: {} }) });
  await f.run(data, { verifySlip: async (d) => validateSlipMetadata(d, metadata) });
  assert.equal(f.docs.get("transactions/sale").grandTotal, 120);
});
test("cash cannot record a tip; large receipts up to the new limit remain valid", async () => {
  const f = fixture();
  await reject(f, total(sale(), 100, 20), "invalid-argument");
  const services = Array.from({ length: MAX_SERVICES + 1 }, (_, i) => {
    const id = "service-" + i; f.docs.set("services/" + id, catalog()); return line({ id });
  });
  await reject(f, total(sale({ services }), services.length * 100), "invalid-argument");
  await f.run(total(sale({ services: services.slice(0, MAX_SERVICES) }), MAX_SERVICES * 100));
  assert.equal(f.docs.get("transactions/sale").services.length, MAX_SERVICES);
});
