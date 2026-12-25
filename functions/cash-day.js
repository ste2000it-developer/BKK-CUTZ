"use strict";

class CashDayError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fail(code, message) { throw new CashDayError(code, message); }
function invalid() { fail("invalid-argument", "ข้อมูลรายการเงินสดไม่ถูกต้อง"); }
function text(v, max = 256, min = 1) { return typeof v === "string" && v.length <= max && v.trim().length >= min; }
function id(v) { return text(v, 256) && v.trim() === v && !v.includes("/") && v !== "." && v !== ".." && !/[\x00-\x1f]/.test(v); }
function validDate(v) {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
}
function bangkokDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"].map(type => parts.find(p => p.type === type).value).join("-");
}
function iso(v) { return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)); }
function money(v, min = 0) {
  return typeof v === "number" && Number.isFinite(v) && v >= min && Math.abs(v) <= 100000000 &&
    Math.abs(v * 100 - Math.round(v * 100)) < 0.00001;
}
function cents(v, min = 0) { if (!money(v, min)) invalid(); return Math.round(v * 100); }
function exactKeys(v, keys) {
  return v !== null && typeof v === "object" && !Array.isArray(v) &&
    Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
}
function currentDate(date, now) {
  if (date !== bangkokDate(now())) fail("failed-precondition", "วันที่เปลี่ยนแล้ว กรุณาเปิดหน้ารายการใหม่");
}
async function profile(tx, uid) {
  if (!uid) fail("unauthenticated", "กรุณาเข้าสู่ระบบก่อนทำรายการ");
  const user = await tx.get("users", uid);
  if (!user || user.active !== true || !["admin", "branch"].includes(user.role)) fail("permission-denied", "บัญชีนี้ไม่มีสิทธิ์ทำรายการ");
  return user;
}
async function branchAccount(tx, user, branchId) {
  if (user.role !== "branch" || user.branchId !== branchId) fail("permission-denied", "บัญชีนี้ไม่มีสิทธิ์ทำรายการสาขานี้");
  const branch = await tx.get("branches", branchId);
  if (!branch || branch.active !== true) fail("permission-denied", "สาขานี้ปิดใช้งานแล้ว");
  return branch;
}
async function activeBarber(tx, barberId, barberName, branchId, dateKey) {
  const barber = await tx.get("barbers", barberId);
  const p = await tx.get("barber_presence", barberId);
  if (!barber || barber.active !== true || !p || p.barberId !== barberId || p.barberName !== barberName ||
      p.active !== true || p.branchId !== branchId || p.dateKey !== dateKey) {
    fail("failed-precondition", "ช่างไม่ได้เข้างานที่สาขานี้ในวันทำการปัจจุบัน");
  }
  return p;
}
// This document is server-only. Every till mutation reads it and increments the
// same version in its transaction; closing reads and advances it as well.
async function readDay(tx, branchId, dateKey) {
  if (!id(branchId) || !validDate(dateKey)) invalid();
  const key = branchId + "_" + dateKey;
  const guard = await tx.get("cash_day_guards", key);
  const closing = await tx.get("daily_closings", key);
  if (guard && (guard.branchId !== branchId || guard.dateKey !== dateKey ||
      !Number.isSafeInteger(guard.version) || guard.version < 1 || guard.version >= Number.MAX_SAFE_INTEGER))
    fail("failed-precondition", "ข้อมูลล็อกวันทำการไม่ถูกต้อง");
  return { key, branchId, dateKey, version: guard?.version || 0, closing };
}
function requireOpen(day) {
  if (day.closing) fail("failed-precondition", "สาขาปิดยอดของวันนี้แล้ว ไม่สามารถแก้ไขรายการเงินสดเดิมได้");
}
function touchDay(tx, day, serverTimestamp) {
  tx.set("cash_day_guards", day.key, {
    branchId: day.branchId, dateKey: day.dateKey, version: day.version + 1, updatedAt: serverTimestamp(),
  });
}
function voided(row) {
  return ["voided", "cancelled"].includes(String(row.status || "").trim().toLowerCase()) || Boolean(row.voidedAt);
}
function tillTip(row) {
  return !!row && row.type === "tip" && row.source === "pos" && ["active", "approved", "deducted"].includes(row.status);
}
module.exports = { CashDayError, fail, invalid, text, id, validDate, bangkokDate, iso, money, cents, exactKeys,
  currentDate, profile, branchAccount, activeBarber, readDay, requireOpen, touchDay, voided, tillTip };
