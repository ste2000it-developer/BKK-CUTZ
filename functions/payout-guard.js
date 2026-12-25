"use strict";
const { id, validDate, fail } = require("./cash-day");
const calculation = () => import("./generated/payout/payout.mjs");
const paid = row => !!row && (!row.status || row.status === "paid");
const cycleKey = row => String(row.payoutCycleId || row.payoutDate || "");

async function readPayoutGuard(tx, barberId) {
  if (!id(barberId)) fail("invalid-argument", "รหัสช่างไม่ถูกต้อง");
  const row = await tx.get("payout_source_guards", barberId);
  if (row && (row.barberId !== barberId || !Number.isSafeInteger(row.version) || row.version < 1 || row.version >= Number.MAX_SAFE_INTEGER))
    fail("failed-precondition", "ข้อมูลล็อกรอบจ่ายไม่ถูกต้อง");
  return { barberId, version: row?.version || 0 };
}
function touchPayoutGuard(tx, guard, serverTimestamp) {
  tx.set("payout_source_guards", guard.barberId, {
    barberId: guard.barberId, version: guard.version + 1, updatedAt: serverTimestamp(),
  });
}
async function readUnpaidSources(tx, rows, { legacyCheck = false } = {}) {
  const { getPayoutCycleForWorkDate } = await calculation();
  const scopes = new Map();
  for (const row of rows.filter(Boolean)) {
    if (!id(row.barberId) || !validDate(row.dateKey))
      fail("failed-precondition", "รหัสช่างหรือวันที่รายการไม่ถูกต้อง");
    const cycle = getPayoutCycleForWorkDate(row.dateKey);
    if (!cycle) fail("failed-precondition", "ไม่พบรอบจ่ายของรายการ");
    const set = scopes.get(row.barberId) || new Set();
    set.add(cycle.payoutDateKey);
    scopes.set(row.barberId, set);
  }
  const guards = [];
  for (const barberId of [...scopes.keys()].sort()) {
    guards.push(await readPayoutGuard(tx, barberId));
    const dates = scopes.get(barberId);
    for (const cycle of dates) {
      // New and standard historical payouts use this deterministic document ID.
      // The document itself is immutable, and a guard bump forces concurrent retry.
      const existing = await tx.get("barber_payouts", cycle + "_" + barberId);
      if (existing) fail("failed-precondition", "รอบนี้มีประวัติจ่ายแล้ว ไม่สามารถแก้ไขรายการต้นทางได้");
    }
    // Historical advances can be corrected by admin before payout. Also check
    // legacy receipts whose IDs did not follow the deterministic convention. A later paid period also freezes earlier
    // source dates because changing them would bypass chronological carryover.
    if (legacyCheck) {
      const history = await tx.listBarber("barber_payouts", barberId);
      if (history.some(row => paid(row) && [...dates].some(date => cycleKey(row) >= date)))
        fail("failed-precondition", "รอบนี้มีประวัติจ่ายแล้ว ไม่สามารถแก้ไขรายการต้นทางได้");
    }
  }
  return guards;
}
module.exports = { calculation, paid, cycleKey, readPayoutGuard, touchPayoutGuard, readUnpaidSources };
