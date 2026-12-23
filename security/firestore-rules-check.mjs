// Security regression tests. Never run these against a real Firebase project.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore";

const projectId = "demo-bkk-cutz-security";
let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const guest = () => env.unauthenticatedContext().firestore();
const sale = (branchId, id = "sale") => ({
  id, branchId, dateKey: "2026-12-23", barberId: "fixture-barber",
  serviceTotal: 100, total: 100, tipAmount: 0, grandTotal: 100,
  paymentMethod: "cash", source: "pos",
});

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
      setDoc(doc(db, "transactions", "sale-one"), sale("one", "sale-one")),
      setDoc(doc(db, "transactions", "sale-two"), sale("two", "sale-two")),
      setDoc(doc(db, "daily_closings", "one_2026-12-23"), { branchId: "one", dateKey: "2026-12-23", actualCash: 100 }),
      setDoc(doc(db, "daily_closings", "two_2026-12-23"), { branchId: "two", dateKey: "2026-12-23", actualCash: 100 }),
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
    where("branchId", "==", "one"), where("dateKey", "==", "2026-12-23"))));
  assert.equal(rows.size, 1);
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
  const { deleteDoc } = await import("firebase/firestore");
  await assertFails(deleteDoc(doc(as("branch-one"), "transactions", "sale-one")));
});

// Desired invariants: intentionally red until the related rules/workflows are fixed.
// Do not relax these assertions just to make the suite green.
test("branch cannot overwrite another branch's cash closing", async () => {
  await assertFails(updateDoc(doc(as("branch-one"), "daily_closings", "two_2026-12-23"),
    { branchId: "one", actualCash: 0 }));
});
test("branch cannot edit a submitted cash closing", async () => {
  await assertFails(updateDoc(doc(as("branch-one"), "daily_closings", "one_2026-12-23"),
    { actualCash: 0 }));
});
test("negative sale is rejected at the database boundary", async () => {
  const value = { ...sale("one", "invalid"), serviceTotal: -100, total: -100, grandTotal: -100 };
  await assertFails(setDoc(doc(as("branch-one"), "transactions", "invalid"), value));
});
test("disabled branch cannot create transactions", async () => {
  await assertFails(setDoc(doc(as("disabled-location-user"), "transactions", "disabled-sale"),
    sale("closed", "disabled-sale")));
});
test("anonymous RFID write is rejected after authenticated device migration", async () => {
  await assertFails(setDoc(doc(guest(), "reader_scans", "fixture-device"),
    { branchId: "one", scanId: "fixture", cardUid: "fixture" }));
});
test("POS clients cannot read private PIN-containing barcode profiles", async () => {
  await assertFails(getDoc(doc(as("branch-one"), "barbers", "fixture-barber")));
});
