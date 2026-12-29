const { test } = require("node:test");
const assert = require("node:assert/strict");
const { recordPosSale, validateSlipMetadata, MAX_SERVICES, checkoutRequestHash } = require("./pos-sale");
const { reviewPendingPosSale } = require("./pending-sale-review");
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
    "users/admin": { active: true, role: "admin" },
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
        listPendingSaleReviews: async () => [...docs.entries()].filter(([key]) => key.startsWith("pending_sale_reviews/")).map(([,row]) => row),
        listOpenPaidSales: async()=>[...docs.entries()].filter(([key])=>key.startsWith("pending_sale_paid_open/")).map(([,row])=>row),
        listBarber: async(c,id)=>[...docs.entries()].filter(([key,row])=>key.startsWith(c+"/")&&row.barberId===id).map(([key,row])=>({...row,id:key.split("/").at(-1)})),
        listLateSales:async(start,end,cursor)=>[...docs.entries()].filter(([key,row])=>key.startsWith("late_sale_reconciliations/")&&row.dateKey>=start&&row.dateKey<=end&&(!cursor||row.dateKey>cursor.dateKey||row.dateKey===cursor.dateKey&&row.id>cursor.id)).map(([,row])=>row).sort((a,b)=>a.dateKey.localeCompare(b.dateKey)||a.id.localeCompare(b.id)).slice(0,101),
        delete(c,id){writes.push([c+"/"+id,null]);},
        set(c, id, data) { writes.push([c + "/" + id, structuredClone(data)]); },
        create(c, id, data) {
          const key = c + "/" + id;
          assert.ok(!docs.has(key)); writes.push([key, structuredClone(data)]);
        },
      });
      for (const [key, data] of writes) {if(data===null)docs.delete(key);else docs.set(key,data);}
      return value;
    });
    queue = result.catch(() => {});
    return result;
  } };
  const verifySlip = async () => {};
  const run = (data = sale(), override = {}) => recordPosSale({
    uid: "u", data, db, now: () => time, serverTimestamp: () => "SERVER_TIME", verifySlip, ...override,
  });
  const review = (data, uid = "u", verify = verifySlip) => reviewPendingPosSale({ uid, data, db, now:()=>time, verifySlip:verify, serverTimestamp: () => "SERVER_TIME" });
  return { run, docs, review };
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

const requestReview = (f, bill = sale(), uid = "u") => f.review({ action: "request", sale: bill }, uid);
const cancelReview = (f, patch = {}, uid = "admin") => f.review({ action: "cancel", id: "sale",
  checkoutRequestHash: checkoutRequestHash(sale()), disposition: "not_received",
  reason: "Verified cash was never received", confirmed: true, ...patch }, uid);

test("pending review is immutable and scoped; Admin alone may list, inspect and resolve", async () => {
  const f = fixture();
  await assert.rejects(requestReview(f, sale(), null), {code: "unauthenticated"});
  await assert.rejects(requestReview(f, sale({branchId: "other"})), {code: "permission-denied"});
  await assert.rejects(requestReview(f, sale(), "admin"), {code: "permission-denied"});
  assert.deepEqual(await requestReview(f), {id:"sale",status:"pending"});
  const row = structuredClone(f.docs.get("pending_sale_reviews/sale"));
  assert.deepEqual(await requestReview(f), {id:"sale",status:"pending"});
  assert.deepEqual(f.docs.get("pending_sale_reviews/sale"), row);
  await assert.rejects(requestReview(f, sale({grandTotal: 99})), {code:"failed-precondition"});
  f.docs.set("users/u2", { active: true, role: "branch", branchId: "one" });
  await assert.rejects(requestReview(f, sale(), "u2"), {code:"failed-precondition"});
  await assert.rejects(f.review({action:"list"}), {code:"permission-denied"});
  await assert.rejects(f.review({action:"inspect",id:"sale"}), {code:"permission-denied"});
  await assert.rejects(cancelReview(f, {}, "u"), {code:"permission-denied"});
  assert.equal((await f.review({action:"list"}, "admin")).reviews.length,1);
  assert.equal((await f.review({action:"inspect",id:"sale"}, "admin")).status,"pending");
  await assert.rejects(cancelReview(f,{confirmed:false}), {code:"invalid-argument"});
  await assert.rejects(cancelReview(f,{reason:" "}), {code:"invalid-argument"});
  await assert.rejects(cancelReview(f,{disposition:"received"}), {code:"invalid-argument"});
  await assert.rejects(cancelReview(f,{checkoutRequestHash:"0".repeat(64)}), {code:"failed-precondition"});
  await assert.rejects(cancelReview(f,{id:"missing"}), {code:"not-found"});
  f.docs.set("users/admin",{active:false,role:"admin"});
  await assert.rejects(cancelReview(f),{code:"permission-denied"});
  assert.equal(f.docs.has("pending_sale_resolutions/sale"),false);
});
test("approved unrecorded sale creates immutable audit, prevents all later checkout of ID, leaves ledger untouched", async () => {
  const f = fixture(); await requestReview(f);
  assert.equal((await cancelReview(f)).status,"cancelled");
  const audit = structuredClone(f.docs.get("pending_sale_resolutions/sale"));
  assert.equal(audit.resolvedByUid,"admin"); assert.equal(audit.checkoutUid,"u");
  assert.equal(audit.resolvedAt,"SERVER_TIME"); assert.equal(audit.grandTotal,100);
  assert.equal((await requestReview(f)).status,"cancelled");
  assert.equal((await cancelReview(f,{reason:"Different reason, no rewrite"})).reason,audit.reason);
  assert.deepEqual(f.docs.get("pending_sale_resolutions/sale"),audit);
  await reject(f,sale(),"failed-precondition");
  await reject(f,sale({grandTotal:99}),"failed-precondition");
  assert.equal(f.docs.has("transactions/sale"),false);
  assert.equal([...f.docs.keys()].some(k=>k.startsWith("cash_day_guards/")||k.startsWith("payout_source_guards/")),false);
});
test("already recorded exact sale is acknowledged without creating a review; void reports separately",async()=>{
  const f=fixture(); await f.run();
  assert.equal((await requestReview(f)).status,"recorded");
  assert.equal(f.docs.has("pending_sale_reviews/sale"),false);
  f.docs.set("transactions/sale",{...f.docs.get("transactions/sale"),status:"voided"});
  assert.equal((await requestReview(f)).status,"voided");
  await reject(f,sale(),"failed-precondition");
});
test("sale after review wins prevents Admin cancellation and preserves original ledger",async()=>{
  const f=fixture(); await requestReview(f); await f.run();
  const original=structuredClone(f.docs.get("transactions/sale"));
  assert.equal((await f.review({action:"inspect",id:"sale"},"admin")).status,"recorded");
  await assert.rejects(cancelReview(f),{code:"failed-precondition"});
  assert.deepEqual(f.docs.get("transactions/sale"),original);
  assert.equal(f.docs.has("pending_sale_resolutions/sale"),false);
});
test("concurrent cancellation and checkout: only one outcome can be committed",async()=>{
  for(const priority of ["cancel","sale"]){
    const f=fixture();await requestReview(f);
    const jobs=priority==="cancel"?[cancelReview(f),f.run()]:[f.run(),cancelReview(f)];
    const results=await Promise.allSettled(jobs);
    assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
    assert.notEqual(f.docs.has("transactions/sale"),f.docs.has("pending_sale_resolutions/sale"));
  }
});

const markPaid=(f,patch={},uid="admin")=>f.review({action:"markPaid",id:"sale",checkoutRequestHash:checkoutRequestHash(sale()),
  verifiedSatang:10000,evidence:"Cash receipt checked by admin",confirmed:true,...patch},uid);
const recoverPaid=(f,patch={},uid="admin")=>f.review({action:"recoverPaid",id:"sale",checkoutRequestHash:checkoutRequestHash(sale()),...patch},uid);
test("paid handoff requires exact verified amount, authenticated Admin, immutable frozen payload and evidence",async()=>{
  const f=fixture();await requestReview(f);
  await assert.rejects(markPaid(f,{},"u"),{code:"permission-denied"});
  await assert.rejects(markPaid(f,{verifiedSatang:9999}),{code:"failed-precondition"});
  await assert.rejects(markPaid(f,{confirmed:false}),{code:"invalid-argument"});
  await assert.rejects(markPaid(f,{evidence:"x"}),{code:"invalid-argument"});
  await assert.rejects(markPaid(f,{checkoutRequestHash:"0".repeat(64)}),{code:"failed-precondition"});
  const payload=f.docs.get("pending_sale_payloads/sale");f.docs.delete("pending_sale_payloads/sale");
  await assert.rejects(markPaid(f),{code:"failed-precondition"});
  await requestReview(f);assert.deepEqual(f.docs.get("pending_sale_payloads/sale"),payload);
  assert.equal((await markPaid(f)).status,"paid_pending");
  const claim=structuredClone(f.docs.get("pending_sale_paid_claims/sale"));
  assert.equal(claim.verifiedSatang,10000);assert.equal(claim.confirmedByUid,"admin");
  assert.equal((await markPaid(f)).status,"paid_pending");
  await assert.rejects(markPaid(f,{evidence:"Different evidence"}),{code:"failed-precondition"});
  assert.deepEqual(f.docs.get("pending_sale_paid_claims/sale"),claim);
  assert.equal((await requestReview(f)).status,"paid_pending");
  assert.equal((await f.review({action:"list"},"admin")).paidOpen.length,1);
  assert.equal(f.docs.has("transactions/sale"),false);
  await reject(f,sale(),"failed-precondition");
  await assert.rejects(cancelReview(f),{code:"failed-precondition"});
  await assert.rejects(recoverPaid(f,{},"u"),{code:"permission-denied"});
});
test("Admin records exact paid frozen sale once via canonical checks, keeps immutable payment claim",async()=>{
  const f=fixture();await requestReview(f);await markPaid(f);
  const claim=structuredClone(f.docs.get("pending_sale_paid_claims/sale"));
  const outcomes=await Promise.all([recoverPaid(f),recoverPaid(f)]);
  assert.deepEqual(outcomes.map(v=>v.status),["recorded","recorded"]);
  const receipt=f.docs.get("transactions/sale");
  assert.equal(receipt.checkoutUid,"u");assert.equal(receipt.recoveredByUid,"admin");
  assert.equal(receipt.grandTotal,100);assert.equal(receipt.checkoutRequestHash,checkoutRequestHash(sale()));
  assert.equal(f.docs.has("pending_sale_paid_open/sale"),false);
  assert.deepEqual(f.docs.get("pending_sale_paid_claims/sale"),claim);
  assert.equal((await f.run()).alreadySaved,true);
  assert.equal((await requestReview(f)).status,"recorded");
  await assert.rejects(cancelReview(f,{disposition:"refunded"}),{code:"failed-precondition"});
});
test("paid recovery never bypasses closed-day, changed catalog, paid-cycle or refund controls",async()=>{
  const f=fixture();await requestReview(f);await markPaid(f);
  f.docs.set("daily_closings/one_"+day,{branchId:"one",dateKey:day});
  await assert.rejects(recoverPaid(f),{code:"failed-precondition"});assert.equal(f.docs.has("transactions/sale"),false);
  f.docs.delete("daily_closings/one_"+day);
  f.docs.set("services/cut",catalog({price:120}));
  await assert.rejects(recoverPaid(f),{code:"failed-precondition"});
  f.docs.set("services/cut",catalog());
  f.docs.set("barber_payouts/2027-01-01_b",{payoutCycleId:"2027-01-01",barberId:"b",status:"paid"});
  await assert.rejects(recoverPaid(f),{code:"failed-precondition"});
  assert.equal((await requestReview(f)).status,"paid_pending");
  assert.equal((await cancelReview(f,{disposition:"refunded",reason:"Full refund verified by admin"})).status,"cancelled");
  assert.equal(f.docs.has("pending_sale_paid_open/sale"),false);
  assert.equal(f.docs.has("pending_sale_paid_claims/sale"),true);
  await reject(f,sale(),"failed-precondition");
  assert.equal(f.docs.has("transactions/sale"),false);
});
test("normal checkout vs paid handoff and paid recovery vs refund each have exactly one winner",async()=>{
  for(const order of ["sale","paid"]){
    const f=fixture();await requestReview(f);
    const jobs=order==="sale"?[f.run(),markPaid(f)]:[markPaid(f),f.run()];
    const results=await Promise.allSettled(jobs);
    assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
    assert.notEqual(f.docs.has("transactions/sale"),f.docs.has("pending_sale_paid_open/sale"));
  }
  for(const order of ["recover","refund"]){
    const f=fixture();await requestReview(f);await markPaid(f);
    const refund=()=>cancelReview(f,{disposition:"refunded",reason:"Full refund verified"});
    const jobs=order==="recover"?[recoverPaid(f),refund()]:[refund(),recoverPaid(f)];
    assert.equal((await Promise.allSettled(jobs)).filter(r=>r.status==="fulfilled").length,1);
    assert.notEqual(f.docs.has("transactions/sale"),f.docs.has("pending_sale_resolutions/sale"));
    assert.equal(f.docs.has("pending_sale_paid_open/sale"),false);
  }
});

test("paid scan recovery still requires the exact slip to be verified and retains the claim on failure",async()=>{
  const f=fixture();
  const bill=sale({paymentMethod:"scan",tipAmount:20,grandTotal:120,slipStoragePath:"payment_slips/one/"+day+"/sale.jpg"});
  await requestReview(f,bill);
  const hash=checkoutRequestHash(bill);
  await markPaid(f,{checkoutRequestHash:hash,verifiedSatang:12000});
  const request={action:"recoverPaid",id:"sale",checkoutRequestHash:hash};
  await assert.rejects(f.review(request,"admin",async()=>{throw new Error("missing slip");}),/missing slip/);
  assert.equal(f.docs.has("pending_sale_paid_open/sale"),true);assert.equal(f.docs.has("transactions/sale"),false);
  let checked=false;
  assert.equal((await f.review(request,"admin",async row=>{assert.deepEqual(row,bill);checked=true;})).status,"recorded");
  assert.equal(checked,true);assert.equal(f.docs.get("transactions/sale").grandTotal,120);
});

const lateInput=(patch={})=>({action:"reconcileLate",id:"sale",checkoutRequestHash:checkoutRequestHash(sale()),
  cashHandling:"separate_cash",cashEvidence:"Original cash evidence verified",serviceEvidence:"Original service and tip verified",
  payoutMode:"unpaid_include",payoutAdjustmentId:"",extraPaidSatang:0,payrollEvidence:"Original barber attendance verified",confirmed:true,...patch});
const postLate=(f,patch={},uid="admin")=>f.review(lateInput(patch),uid);
const closedLateFixture=async()=>{
  const f=fixture();await requestReview(f);await markPaid(f);
  f.docs.set("daily_closings/one_"+day,{branchId:"one",dateKey:day,expectedCash:0,actualCash:0,difference:0});
  f.docs.set("barber_attendance/"+day+"_one_b",{branchId:"one",dateKey:day,barberId:"b",attended:true});
  return f;
};
test("closed unrecorded paid sale reconciles once separately, preserves close and releases open index",async()=>{
  const f=await closedLateFixture();
  const original=structuredClone(f.docs.get("daily_closings/one_"+day));
  const detail=await f.review({action:"inspect",id:"sale"},"admin");
  assert.equal(detail.latePreview.allowed,true);assert.equal(detail.latePreview.paid,false);
  await assert.rejects(postLate(f,{},"u"),{code:"permission-denied"});
  await assert.rejects(postLate(f,{confirmed:false}),{code:"invalid-argument"});
  await assert.rejects(postLate(f,{cashHandling:"bank_verified"}),{code:"failed-precondition"});
  await assert.rejects(postLate(f,{payoutMode:"paid_no_difference"}),{code:"failed-precondition"});
  assert.equal((await postLate(f)).status,"reconciled");
  const record=structuredClone(f.docs.get("late_sale_reconciliations/sale"));
  assert.equal(record.grandTotal,100);assert.equal(record.payoutMode,"unpaid_include");
  assert.equal(record.reconciledByUid,"admin");assert.equal(record.checkoutUid,"u");
  assert.equal(f.docs.has("pending_sale_paid_open/sale"),false);
  assert.equal(f.docs.has("transactions/sale"),false);
  assert.deepEqual(f.docs.get("daily_closings/one_"+day),original);
  assert.equal((await postLate(f)).status,"reconciled");
  await assert.rejects(postLate(f,{cashEvidence:"Changed evidence after approval"}),{code:"failed-precondition"});
  assert.deepEqual(f.docs.get("late_sale_reconciliations/sale"),record);
  assert.equal((await requestReview(f)).status,"reconciled");
  await reject(f,sale(),"failed-precondition");
  await assert.rejects(recoverPaid(f),{code:"failed-precondition"});
  await assert.rejects(cancelReview(f,{disposition:"refunded"}),{code:"failed-precondition"});
  const page=await f.review({action:"listLate",start:day,end:day,cursor:null},"admin");
  assert.equal(page.rows.length,1);assert.equal(page.rows[0].grandTotal,100);
  assert.deepEqual(page.rows[0].services,[{price:100}]);assert.equal(page.next,null);
  await assert.rejects(f.review({action:"listLate",start:day,end:day,cursor:null}),{code:"permission-denied"});
});
test("cannot use late route on open-day normal checkout, missing attendance, or inconsistent totals",async()=>{
  const f=fixture();await requestReview(f);await markPaid(f);
  await assert.rejects(postLate(f),{code:"failed-precondition"});
  f.docs.set("daily_closings/one_"+day,{branchId:"one",dateKey:day});
  await assert.rejects(postLate(f),{code:"failed-precondition"});
  const bad=fixture(),bill=sale({grandTotal:90});
  await requestReview(bad,bill);await markPaid(bad,{checkoutRequestHash:checkoutRequestHash(bill),verifiedSatang:9000});
  bad.docs.set("daily_closings/one_"+day,{branchId:"one",dateKey:day});
  bad.docs.set("barber_attendance/"+day+"_one_b",{branchId:"one",dateKey:day,barberId:"b",attended:true});
  await assert.rejects(postLate(bad,{checkoutRequestHash:checkoutRequestHash(bill)}),{code:"failed-precondition"});
  assert.equal(bad.docs.has("late_sale_reconciliations/sale"),false);
  assert.equal(bad.docs.has("pending_sale_paid_open/sale"),true);
});
const payoutKey="2027-01-01",payoutId=payoutKey+"_b",adjId="12345678-1234-4123-8123-123456789abc";
test("paid cycle requires matching approved payout adjustment or explicit verified zero difference",async()=>{
  const f=await closedLateFixture();
  const receipt={barberId:"b",payoutCycleId:payoutKey,payoutDate:payoutKey,status:"paid",totalAmount:400,transactionIds:["other"]};
  f.docs.set("barber_payouts/"+payoutId,receipt);
  await assert.rejects(postLate(f),{code:"failed-precondition"});
  const patch={payoutMode:"paid_adjustment",payoutAdjustmentId:adjId,extraPaidSatang:5000,payrollEvidence:"Actual 50 baht supplementary payout verified"};
  await assert.rejects(postLate(f,patch),{code:"failed-precondition"});
  const key="payout_"+payoutId;
  const adj={id:adjId,targetType:"payout",targetId:payoutId,targetKey:key,subjectId:"b",dateKey:payoutKey,
    originalSatang:40000,expectedVersion:0,beforeSatang:40000,afterSatang:45000,deltaSatang:5000,evidenceRef:"other-case"};
  f.docs.set("financial_adjustments/"+adjId,adj);
  f.docs.set("financial_adjustment_decisions/"+adjId,{id:adjId,targetKey:key,decision:"approved",version:1});
  f.docs.set("financial_adjustment_heads/"+key,{targetId:payoutId,lastAdjustmentId:adjId,version:1,effectiveSatang:45000});
  await assert.rejects(postLate(f,patch),{code:"failed-precondition"});
  f.docs.set("financial_adjustments/"+adjId,{...adj,evidenceRef:"late-sale:sale"});
  await assert.rejects(postLate(f,{...patch,extraPaidSatang:4999}),{code:"failed-precondition"});
  f.docs.set("late_sale_payout_links/"+adjId,{billId:"other"});
  await assert.rejects(postLate(f,patch),{code:"failed-precondition"});
  f.docs.delete("late_sale_payout_links/"+adjId);
  assert.equal((await postLate(f,patch)).status,"reconciled");
  assert.equal(f.docs.get("late_sale_payout_links/"+adjId).billId,"sale");
  assert.equal(f.docs.get("late_sale_reconciliations/sale").payoutMode,"paid_adjustment");
  assert.deepEqual(f.docs.get("barber_payouts/"+payoutId),receipt);
  const zero=await closedLateFixture();zero.docs.set("barber_payouts/"+payoutId,receipt);
  assert.equal((await postLate(zero,{payoutMode:"paid_no_difference",payrollEvidence:"Checked guarantee already covers the service"})).status,"reconciled");
  assert.equal(zero.docs.get("late_sale_reconciliations/sale").extraPaidSatang,0);
});
test("late posting vs full refund cannot both win",async()=>{
  for(const order of ["late","refund"]){
    const f=await closedLateFixture();
    const refund=()=>cancelReview(f,{disposition:"refunded",reason:"Full refund verified"});
    const jobs=order==="late"?[postLate(f),refund()]:[refund(),postLate(f)];
    assert.equal((await Promise.allSettled(jobs)).filter(r=>r.status==="fulfilled").length,1);
    assert.notEqual(f.docs.has("late_sale_reconciliations/sale"),f.docs.has("pending_sale_resolutions/sale"));
    assert.equal(f.docs.has("pending_sale_paid_open/sale"),false);
  }
});
