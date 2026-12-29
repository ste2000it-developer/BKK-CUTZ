// Security regression tests. Never run these against a real Firebase project.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where, serverTimestamp, deleteDoc, writeBatch } from "firebase/firestore";

const projectId = "demo-bkk-cutz-security";
let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const guest = () => env.unauthenticatedContext().firestore();
const businessDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
const sale = (branchId, id = "sale") => ({
  id, branchId, branchName: branchId === "one" ? "One" : branchId === "two" ? "Two" : "Closed",
  dateKey: businessDate, barberId: "fixture-barber", barberName: "Fixture",
  serviceGroup: "fixture", createdAt: new Date().toISOString(), createdAtServer: serverTimestamp(),
  services: [{ id: "fixture-service", serviceCode: null, name: "Haircut", type: "fixed", price: 100, basePrice: 100 }],
  serviceTotal: 100, total: 100, tipAmount: 0, grandTotal: 100,
  paymentMethod: "cash", slipStoragePath: null, source: "pos",
});

const closing = (branchId = "one", overrides = {}) => ({
  id: branchId + "_" + businessDate, branchId, branchName: branchId === "one" ? "One" : "Two",
  dateKey: businessDate, businessDate, cashSales: 100, shopExpenses: 0, cashTipWithdrawals: 0,
  expectedCash: 100, actualCash: 100, difference: 0, cashClosingVersion: 1,
  closedByBarberId: "fixture-barber", closedByBarberName: "Fixture",
  closedAt: serverTimestamp(), closedBarberCount: 1, ...overrides,
});
const expense = (id = "expense") => ({
  id, branchId: "one", branchName: "One", barberId: "fixture-barber", barberName: "Fixture",
  dateKey: businessDate, createdAt: new Date().toISOString(), amount: 20, reason: "Shop supplies", note: "", source: "pos",
});
const tip = (id = "tip") => ({ ...expense(id), type: "tip", status: "active", createdByUid: "", createdByEmail: "" });
const voidFields = () => ({
  status: "voided", voidReason: "Mistaken order", voidedAt: serverTimestamp(), voidedByUid: "branch-one",
  voidedByEmail: "", voidedByBarberId: "fixture-barber", voidedByBarberName: "Fixture",
});
async function closeFixtureDay() {
  await env.withSecurityRulesDisabled(async (context) => {
    const row = closing();
    await setDoc(doc(context.firestore(), "daily_closings", row.id), row);
  });
}

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Start a local Firestore emulator before testing");
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):\d+$/);
  env = await initializeTestEnvironment({
    projectId,
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", "admin"), { active: true, role: "admin" }),
      setDoc(doc(db, "users", "branch-one"), { active: true, role: "branch", branchId: "one" }),
      setDoc(doc(db, "users", "branch-two"), { active: true, role: "branch", branchId: "two" }),
      setDoc(doc(db, "users", "disabled-user"), { active: false, role: "branch", branchId: "one" }),
      setDoc(doc(db, "users", "disabled-location-user"), { active: true, role: "branch", branchId: "closed" }),
      setDoc(doc(db, "branches", "one"), { name: "One", active: true, serviceGroup: "fixture" }),
      setDoc(doc(db, "branches", "two"), { name: "Two", active: true, serviceGroup: "fixture" }),
      setDoc(doc(db, "branches", "closed"), { name: "Closed", active: false, serviceGroup: "fixture" }),
      setDoc(doc(db, "barbers", "fixture-barber"), { name: "Fixture", pin: "1234", active: true }),
      setDoc(doc(db, "barber_presence", "fixture-barber"), { barberId: "fixture-barber", barberName: "Fixture", branchId: "one", branchName: "One", dateKey: businessDate, active: true, checkInAt: serverTimestamp(), updatedAt: serverTimestamp(), checkInMethod: "pin" }),
      setDoc(doc(db, "services", "fixture-service"), { groupId: "fixture", name: "Haircut", type: "fixed", price: 100, active: true, sortOrder: 1 }),
      setDoc(doc(db, "transactions", "sale-one"), sale("one", "sale-one")),
      setDoc(doc(db, "transactions", "sale-two"), sale("two", "sale-two")),
      setDoc(doc(db, "daily_closings", "one_2026-12-22"), { branchId: "one", dateKey: "2026-12-22", actualCash: 100 }),
      setDoc(doc(db, "daily_closings", "two_2026-12-22"), { branchId: "two", dateKey: "2026-12-22", actualCash: 100 }),
    ]);
  });
});

after(async () => {
  if (env) await env.cleanup();
});

// Compatibility checks must remain green when rules are hardened.
test("anonymous users cannot read sales", async () => {
  await assertFails(getDoc(doc(guest(), "transactions", "sale-one")));
});
test("branch can query its own daily sales", async () => {
  const db = as("branch-one");
  const rows = await assertSucceeds(getDocs(query(collection(db, "transactions"),
    where("branchId", "==", "one"), where("dateKey", "==", businessDate))));
  assert.equal(rows.size, 1);
});
test("even well-formed sales cannot bypass the trusted checkout callable", async () => {
  for (const db of [as("branch-one"), as("admin"), guest()]) {
    await assertFails(setDoc(doc(db, "transactions", "new-sale"), sale("one", "new-sale")));
  }
});
test("admin can read sales in all branches", async () => {
  const rows = await assertSucceeds(getDocs(collection(as("admin"), "transactions")));
  assert.equal(rows.size, 2);
});
test("branch cannot read another branch's sales", async () => {
  await assertFails(getDoc(doc(as("branch-one"), "transactions", "sale-two")));
});
test("inactive user cannot read sales", async () => {
  await assertFails(getDoc(doc(as("disabled-user"), "transactions", "sale-one")));
});
test("branch cannot promote its own account", async () => {
  await assertFails(updateDoc(doc(as("branch-one"), "users", "branch-one"), { role: "admin" }));
});
test("branch cannot hard-delete original sale", async () => {
  await assertFails(deleteDoc(doc(as("branch-one"), "transactions", "sale-one")));
});

// Desired invariants: intentionally red until the related rules/workflows are fixed.
// Do not relax these assertions just to make the suite green.
test("branch cannot overwrite another branch's cash closing", async () => {
  await assertFails(updateDoc(doc(as("branch-one"), "daily_closings", "two_2026-12-22"),
    { branchId: "one", actualCash: 0 }));
});
test("branch cannot edit a submitted cash closing", async () => {
  await assertFails(updateDoc(doc(as("branch-one"), "daily_closings", "one_2026-12-22"),
    { actualCash: 0 }));
});
test("negative sale is rejected at the database boundary", async () => {
  const value = { ...sale("one", "invalid"), serviceTotal: -100, total: -100, grandTotal: -100 };
  await assertFails(setDoc(doc(as("branch-one"), "transactions", "invalid"), value));
});
test("disabled branch cannot create transactions even with valid presence and sale fields", async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "barber_presence", "fixture-barber"), {
      branchId: "closed", branchName: "Closed",
    });
  });
  await assertFails(setDoc(doc(as("disabled-location-user"), "transactions", "disabled-sale"),
    sale("closed", "disabled-sale")));
});
test("branch account immediately loses financial access when its branch is disabled", async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "branches", "one"), { active: false });
  });
  await assertFails(getDoc(doc(as("branch-one"), "transactions", "sale-one")));
});
test("anonymous RFID write is rejected after authenticated device migration", async () => {
  await assertFails(setDoc(doc(guest(), "reader_scans", "fixture-device"),
    { branchId: "one", scanId: "fixture", cardUid: "fixture" }));
});
test("POS clients cannot read private PIN-containing barcode profiles", async () => {
  await assertFails(getDoc(doc(as("branch-one"), "barbers", "fixture-barber")));
});

test("valid sale rejects discrepancies between totals and service lines", async () => {
  for (const patch of [{ grandTotal: 99 }, { serviceTotal: 99, total: 99, grandTotal: 99 }, { total: 99 }]) {
    const id = "inconsistent-" + Object.keys(patch).join("-");
    await assertFails(setDoc(doc(as("branch-one"), "transactions", id), { ...sale("one", id), ...patch }));
  }
});
test("valid sale rejects malformed and extraneous nested service fields", async () => {
  const data = sale("one", "bad-service");
  const line = data.services[0];
  for (const row of [{ ...line, price: "100" }, { ...line, unexpected: true }, { ...line, name: "x".repeat(257) }]) {
    await assertFails(setDoc(doc(as("branch-one"), "transactions", data.id), { ...data, services: [row] }));
  }
});
// Positive checkout cases are now tested in functions/pos-sale.test.cjs. Direct writes must fail
// even for valid discounts, scan receipts and long receipts.
test("discount and scan receipts cannot bypass the trusted checkout callable", async () => {
  const db = as("branch-one");
  const discount = sale("one", "discount");
  discount.services.push({ id: "free", serviceCode: "free_cut", name: "Free haircut",
    type: "free_cut", price: -100, basePrice: 0, discountAmount: 100, targetServiceCode: "haircut", discountPercent: 0 });
  Object.assign(discount, { serviceTotal: 0, total: 0, grandTotal: 0 });
  await assertFails(setDoc(doc(db, "transactions", discount.id), discount));
  const scan = { ...sale("one", "scan-sale"), paymentMethod: "scan", tipAmount: 20, grandTotal: 120,
    slipStoragePath: "payment_slips/one/" + businessDate + "/scan-sale.jpg" };
  await assertFails(setDoc(doc(db, "transactions", scan.id), scan));
});
test("long receipts cannot bypass the trusted checkout callable", async () => {
  const data = sale("one", "many-services");
  data.services = Array.from({ length: 50 }, (_, i) => ({ ...data.services[0], id: "service-" + i }));
  Object.assign(data, { serviceTotal: 5000, total: 5000, grandTotal: 5000 });
  await assertFails(setDoc(doc(as("branch-one"), "transactions", data.id), data));
});
test("new sales cannot use a forged date, branch, or inactive barber", async () => {
  for (const [id, patch] of [
    ["fake-date", { dateKey: "2025-01-01" }], ["wrong-branch", { branchId: "two" }],
    ["unknown-barber", { barberId: "unknown" }],
  ]) {
    await assertFails(setDoc(doc(as("branch-one"), "transactions", id), { ...sale("one", id), ...patch }));
  }
});
test("even a valid-looking closing batch cannot bypass the server transaction", async () => {
  const db = as("branch-one");
  const row = closing();
  const batch = writeBatch(db);
  batch.set(doc(db, "daily_closings", row.id), row);
  batch.set(doc(db, "admin_notifications", "store-closed_" + row.id), {
    id: "store-closed_" + row.id, type: "store_closed", closingId: row.id,
    barberId: row.closedByBarberId, barberName: row.closedByBarberName,
    branchId: row.branchId, branchName: row.branchName,
    eventAt: serverTimestamp(), createdAt: serverTimestamp(), read: false, message: "Fixture ปิดร้านแล้ว",
  });
  batch.set(doc(db, "barber_presence", "fixture-barber"), {
    active: false, checkOutAt: serverTimestamp(), updatedAt: serverTimestamp(), checkOutReason: "store_closed",
  }, { merge: true });
  batch.set(doc(db, "barber_attendance", businessDate + "_one_fixture-barber"), {
    barberId: "fixture-barber", barberName: "Fixture", branchId: "one", branchName: "One",
    dateKey: businessDate, attended: true, active: false, checkOutAt: serverTimestamp(),
    updatedAt: serverTimestamp(), checkOutReason: "store_closed",
  }, { merge: true });
  await assertFails(batch.commit());
});
test("invalid closing totals and mismatched document IDs are rejected", async () => {
  const db = as("branch-one");
  const row = closing();
  await assertFails(setDoc(doc(db, "daily_closings", row.id), { ...row, actualCash: 0, difference: 0 }));
  await assertFails(setDoc(doc(db, "daily_closings", "wrong-id"), row));
  await assertFails(setDoc(doc(db, "daily_closings", row.id), { ...row, branchId: "two" }));
});
test("admin cannot silently rewrite or delete a completed closing", async () => {
  await closeFixtureDay();
  const ref = doc(as("admin"), "daily_closings", "one_" + businessDate);
  await assertFails(updateDoc(ref, { actualCash: 0 }));
  await assertFails(deleteDoc(ref));
});
test("POS and admin cannot bypass the guarded cash mutation callable", async () => {
  for (const db of [as("branch-one"), as("admin"), guest()]) {
    await assertFails(setDoc(doc(db, "shop_expenses", "expense"), expense()));
    await assertFails(setDoc(doc(db, "barber_advances", "tip"), tip()));
  }
});
test("POS expense cannot use an invalid amount", async () => {
  await assertFails(setDoc(doc(as("branch-one"), "shop_expenses", "expense"), { ...expense(), amount: -1 }));
});
test("valid-looking void cannot bypass the guarded callable", async () => {
  for (const db of [as("branch-one"), as("admin")]) await assertFails(updateDoc(doc(db, "transactions", "sale-one"), voidFields()));
});
test("after close no new sale, void, expense or tip can change the POS totals", async () => {
  await closeFixtureDay();
  const db = as("branch-one");
  await assertFails(setDoc(doc(db, "transactions", "new-sale"), sale("one", "new-sale")));
  await assertFails(updateDoc(doc(db, "transactions", "sale-one"), voidFields()));
  await assertFails(setDoc(doc(db, "shop_expenses", "expense"), expense()));
  await assertFails(setDoc(doc(db, "barber_advances", "tip"), tip()));
});

test("admin and branches cannot modify lock or append-only audit records directly", async () => {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "cash_day_guards", "one_" + businessDate), { branchId: "one", dateKey: businessDate, version: 1 });
    await setDoc(doc(db, "cash_mutation_audit", "audit"), { uid: "branch-one", action: "saveExpense" });
    await setDoc(doc(db, "shop_expenses", "expense"), expense());
    await setDoc(doc(db, "barber_advances", "tip"), tip());
  });
  for (const db of [as("admin"), as("branch-one"), as("branch-two"), guest()]) {
    const guard = doc(db, "cash_day_guards", "one_" + businessDate);
    await assertFails(getDoc(guard)); await assertFails(updateDoc(guard, { version: 2 })); await assertFails(deleteDoc(guard));
    await assertFails(setDoc(doc(db, "cash_day_guards", "other"), { version: 1 }));
    const audit = doc(db, "cash_mutation_audit", "audit");
    await assertFails(updateDoc(audit, { action: "changed" })); await assertFails(deleteDoc(audit));
    await assertFails(setDoc(doc(db, "cash_mutation_audit", "forged"), { action: "fake" }));
    await assertFails(updateDoc(doc(db, "shop_expenses", "expense"), { amount: 0 }));
    await assertFails(deleteDoc(doc(db, "shop_expenses", "expense")));
    await assertFails(updateDoc(doc(db, "barber_advances", "tip"), { amount: 0 }));
    await assertFails(deleteDoc(doc(db, "barber_advances", "tip")));
  }
  await assertSucceeds(getDoc(doc(as("admin"), "cash_mutation_audit", "audit")));
  await assertFails(getDoc(doc(as("branch-one"), "cash_mutation_audit", "audit")));
  await assertFails(getDoc(doc(guest(), "cash_mutation_audit", "audit")));
});

test("payout and its source guard cannot be written directly by admin or branch", async () => {
  for (const db of [as("admin"),as("branch-one")]) {
    await assertFails(setDoc(doc(db,"barber_payouts","fixture"),{barberId:"fixture-barber",status:"paid"}));
    await assertFails(setDoc(doc(db,"payout_source_guards","fixture-barber"),{version:1}));
    await assertFails(getDoc(doc(db,"payout_source_guards","fixture-barber")));
  }
});
test("past attendance is immutable and only a correctly scoped current attendance can be created", async () => {
  const old = {dateKey:"2025-01-01",branchId:"one",barberId:"fixture-barber",attended:true};
  const oldId = old.dateKey+"_one_fixture-barber";
  await env.withSecurityRulesDisabled(async context=>setDoc(doc(context.firestore(),"barber_attendance",oldId),old));
  for (const db of [as("admin"),as("branch-one")]) {
    await assertFails(updateDoc(doc(db,"barber_attendance",oldId),{attended:false}));
    await assertFails(deleteDoc(doc(db,"barber_attendance",oldId)));
    await assertFails(setDoc(doc(db,"barber_attendance","2025-01-01_one_other"),{...old,barberId:"other"}));
    await assertFails(setDoc(doc(db,"barber_attendance","forged"),{...old,dateKey:businessDate}));
  }
  await assertSucceeds(setDoc(doc(as("branch-one"),"barber_attendance",businessDate+"_one_fixture-barber"),{...old,dateKey:businessDate}));
});

test("reconciliation requests, decisions and effective heads are admin-readable but server-write-only", async () => {
  const names=["financial_adjustments","financial_adjustment_decisions","financial_adjustment_heads"];
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore();
    await Promise.all(names.map(name=>setDoc(doc(db,name,"fixture"),{targetKey:"cash_one",requestedByUid:"admin",version:1})));
  });
  for(const name of names){
    await assertSucceeds(getDoc(doc(as("admin"),name,"fixture")));
    await assertSucceeds(getDocs(query(collection(as("admin"),name),where("targetKey","==","cash_one"))));
    for(const db of [guest(),as("branch-one"),as("branch-two"),as("disabled-user")]){
      await assertFails(getDoc(doc(db,name,"fixture")));
      await assertFails(getDocs(collection(db,name)));
    }
    for(const db of [guest(),as("branch-one"),as("admin")]){
      await assertFails(setDoc(doc(db,name,"new"),{targetKey:"cash_one",requestedByUid:"admin",version:2}));
      await assertFails(updateDoc(doc(db,name,"fixture"),{requestedByUid:"other",version:2}));
      await assertFails(deleteDoc(doc(db,name,"fixture")));
    }
  }
});

test("a closed day cannot be reactivated by branch attendance or presence writes", async () => {
  const row={barberId:"fixture-barber",branchId:"one",dateKey:businessDate,active:false,attended:true};
  const attendanceId=businessDate+"_one_fixture-barber";
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore();
    await setDoc(doc(db,"barber_attendance",attendanceId),row);
    await setDoc(doc(db,"barber_presence","fixture-barber"),row);
  });
  await closeFixtureDay();
  for(const db of [as("branch-one"),as("admin")]){
    await assertFails(updateDoc(doc(db,"barber_attendance",attendanceId),{active:true}));
    await assertFails(setDoc(doc(db,"barber_attendance",businessDate+"_one_other"),{...row,barberId:"other",active:true}));
  }
  await assertFails(updateDoc(doc(as("branch-one"),"barber_presence","fixture-barber"),{active:true}));
  await assertFails(setDoc(doc(as("branch-one"),"barber_presence","other"),{...row,barberId:"other",active:true}));
});

test("pending sale reviews and cancellation tombstones are callable-only for all client roles", async () => {
  const names=["pending_sale_reviews","pending_sale_resolutions","pending_sale_payloads","pending_sale_paid_claims","pending_sale_paid_open","late_sale_reconciliations","late_sale_payout_links"];
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore();
    await Promise.all(names.map(name=>setDoc(doc(db,name,"fixture"),{id:"fixture",branchId:"one",checkoutUid:"branch-one"})));
  });
  for(const name of names) for(const db of [guest(),as("branch-one"),as("branch-two"),as("admin"),as("disabled-user")]){
    await assertFails(getDoc(doc(db,name,"fixture")));
    await assertFails(getDocs(collection(db,name)));
    await assertFails(setDoc(doc(db,name,"new"),{id:"new"}));
    await assertFails(updateDoc(doc(db,name,"fixture"),{checkoutUid:"other"}));
    await assertFails(deleteDoc(doc(db,name,"fixture")));
  }
});
