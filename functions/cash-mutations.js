"use strict";
const { randomUUID } = require("node:crypto");
const { fail, invalid, text, id, validDate, bangkokDate, iso, money, exactKeys, currentDate, profile, branchAccount,
  activeBarber, readDay, requireOpen, touchDay, voided, tillTip } = require("./cash-day");
const { readUnpaidSources, touchPayoutGuard } = require("./payout-guard");
const EXPENSE_KEYS = ["id", "branchId", "branchName", "barberId", "barberName", "amount", "reason", "note", "dateKey", "createdAt", "source"];
const ADVANCE_KEYS = EXPENSE_KEYS.concat(["type", "status", "createdByUid", "createdByEmail"]);
function sameRecord(a, b, keys) { return !!a && keys.every(k => a[k] === b[k]); }
function validateRecord(row, expense) {
  if (!exactKeys(row, expense ? EXPENSE_KEYS : ADVANCE_KEYS) || !id(row.id) || !money(row.amount) || row.amount <= 0 ||
      !["pos", "admin"].includes(row.source) || !text(row.barberName) || !text(row.note, 1000, 0) ||
      !text(row.reason, 500, expense ? 1 : 0) || !iso(row.createdAt) || !validDate(row.dateKey) ||
      !text(row.branchName, 256, expense ? 1 : 0) ||
      !(expense ? id(row.branchId) : row.branchId === "" || id(row.branchId)) ||
      !(expense ? row.barberId === "" || id(row.barberId) : id(row.barberId))) invalid();
  if (!expense && (!["advance", "tip"].includes(row.type) || !["active", "approved", "deducted", "cancelled"].includes(row.status) ||
      !text(row.createdByUid, 256, 0) || !text(row.createdByEmail, 320, 0) ||
      (tillTip(row) && (!id(row.branchId) || !text(row.branchName))))) invalid();
}
async function lockDays(tx, rows) {
  const unique = new Map();
  for (const row of rows.filter(Boolean)) {
    if (!id(row.branchId) || !validDate(row.dateKey)) fail("failed-precondition", "ข้อมูลสาขาหรือวันที่ของรายการเดิมไม่ถูกต้อง");
    unique.set(row.branchId + "_" + row.dateKey, row);
  }
  const days = [];
  for (const key of [...unique.keys()].sort()) {
    const row = unique.get(key);
    const day = await readDay(tx, row.branchId, row.dateKey);
    requireOpen(day);
    days.push(day);
  }
  return days;
}
function audit(tx, auditId, uid, action, collection, recordId, before, after, serverTimestamp) {
  tx.create("cash_mutation_audit", auditId, { id: auditId, uid, action, collection, recordId,
    before: before || null, after: after || null, createdAt: serverTimestamp() });
}
async function voidSale({ tx, uid, user, data, email, now, serverTimestamp, auditId }) {
  if (!exactKeys(data, ["action", "id", "barberId", "barberName", "reason"]) ||
      !id(data.id) || !id(data.barberId) || !text(data.barberName) || !text(data.reason, 200)) invalid();
  const sale = await tx.get("transactions", data.id);
  if (!sale) fail("not-found", "ไม่พบเลขรายการที่ต้องการยกเลิก");
  await branchAccount(tx, user, sale.branchId);
  if (voided(sale)) {
    if (sale.voidedByUid === uid && sale.voidedByBarberId === data.barberId &&
        sale.voidedByBarberName === data.barberName && sale.voidReason === data.reason)
      return { id: data.id, alreadySaved: true };
    fail("already-exists", "รายการนี้ถูกยกเลิกแล้ว");
  }
  currentDate(sale.dateKey, now);
  const days = await lockDays(tx, [sale]);
  await activeBarber(tx, data.barberId, data.barberName, sale.branchId, sale.dateKey);
  const payoutGuards = await readUnpaidSources(tx, [sale]);
  const patch = { status: "voided", voidReason: data.reason, voidedAt: serverTimestamp(), voidedByUid: uid,
    voidedByEmail: typeof email === "string" ? email.slice(0, 320) : "", voidedByBarberId: data.barberId, voidedByBarberName: data.barberName };
  for (const day of days) touchDay(tx, day, serverTimestamp);
  for (const guard of payoutGuards) touchPayoutGuard(tx, guard, serverTimestamp);
  tx.update("transactions", data.id, patch);
  audit(tx, auditId, uid, data.action, "transactions", data.id, sale, { ...sale, ...patch }, serverTimestamp);
  return { id: data.id, alreadySaved: false };
}
async function mutateCash({ uid, email, data, db, now = () => new Date(), serverTimestamp }) {
  const action = data?.action;
  if (!["voidSale", "saveExpense", "deleteExpense", "saveAdvance", "deleteAdvance"].includes(action)) invalid();
  const auditId = randomUUID();
  return db.run(async tx => {
    const user = await profile(tx, uid);
    if (action === "voidSale") return voidSale({ tx, uid, email, user, data, now, serverTimestamp, auditId });
    const expense = action.endsWith("Expense"), deleting = action.startsWith("delete");
    const collection = expense ? "shop_expenses" : "barber_advances";
    const keys = expense ? EXPENSE_KEYS : ADVANCE_KEYS;
    if (!exactKeys(data, deleting ? ["action", "id"] : ["action", "record"])) invalid();
    const record = deleting ? null : data.record;
    if (!deleting) validateRecord(record, expense);
    const recordId = deleting ? data.id : record.id;
    if (!id(recordId)) invalid();
    const existing = await tx.get(collection, recordId);
    if (user.role === "branch") {
      if (deleting) fail("permission-denied", "บัญชีสาขาไม่สามารถลบรายการได้");
      const branch = await branchAccount(tx, user, record.branchId);
      if (record.source !== "pos" || (branch.name || record.branchId) !== record.branchName ||
          (!expense && (record.type !== "tip" || record.status !== "active" ||
          (record.createdByUid !== "" && record.createdByUid !== uid))))
        fail("permission-denied", "บัญชีสาขาไม่มีสิทธิ์บันทึกรายการประเภทนี้");
      if (existing) {
        if (sameRecord(existing, record, keys)) return { id: recordId, alreadySaved: true };
        fail("already-exists", "เลขรายการนี้ถูกใช้แล้ว ไม่สามารถเขียนทับได้");
      }
      currentDate(record.dateKey, now);
      if (bangkokDate(new Date(record.createdAt)) !== record.dateKey) invalid();
      if (!expense) await activeBarber(tx, record.barberId, record.barberName, record.branchId, record.dateKey);
    } else if (user.role !== "admin") fail("permission-denied", "ไม่มีสิทธิ์ทำรายการ");
    if (deleting && !existing) return { id: recordId, alreadySaved: true };
    if (!deleting && sameRecord(existing, record, keys)) return { id: recordId, alreadySaved: true };

    // Salary advances and admin-funded tips do not affect physical till cash.
    // An included POS tip may change status between active/approved/deducted,
    // without changing the immutable cash contribution even after closing.
    const statusOnly = !expense && tillTip(existing) && tillTip(record) &&
      keys.filter(k => k !== "status").every(k => existing[k] === record[k]);
    const affected = expense ? [existing, record] : statusOnly ? [] : [tillTip(existing) ? existing : null, tillTip(record) ? record : null];
    const days = await lockDays(tx, affected);
    const payoutGuards = expense ? [] : await readUnpaidSources(tx, [existing, record], { legacyCheck: true });
    for (const day of days) touchDay(tx, day, serverTimestamp);
    for (const guard of payoutGuards) touchPayoutGuard(tx, guard, serverTimestamp);
    if (deleting) tx.delete(collection, recordId);
    else if (existing) tx.set(collection, recordId, record);
    else tx.create(collection, recordId, record);
    audit(tx, auditId, uid, action, collection, recordId, existing, record, serverTimestamp);
    return { id: recordId, alreadySaved: false };
  });
}
module.exports = { mutateCash };
