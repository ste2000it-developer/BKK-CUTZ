"use strict";
const { fail, invalid, text, id, validDate, money, cents, exactKeys, currentDate, profile, branchAccount,
  activeBarber, readDay, touchDay, voided, tillTip } = require("./cash-day");
const SUMMARY = ["branchId", "businessDate", "cashSales", "shopExpenses", "cashTipWithdrawals", "expectedCash"];
const AMOUNTS = ["cashSales", "shopExpenses", "cashTipWithdrawals", "expectedCash"];
function summarize(branchId, dateKey, sales, expenses, tips) {
  const inDay = r => r.branchId === branchId && r.dateKey === dateKey;
  const sum = values => values.reduce((n, value) => {
    // Keep compatibility with existing historical money recorded with floating residue.
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) fail("failed-precondition", "พบรายการจำนวนเงินไม่ถูกต้อง กรุณาตรวจสอบ");
    const next = n + Math.round((value + Number.EPSILON) * 100);
    if (!Number.isSafeInteger(next) || Math.abs(next) > 10000000000) fail("failed-precondition", "ยอดรวมเกินขอบเขตที่รองรับ");
    return next;
  }, 0);
  const cash = sum(sales.filter(r => inDay(r) && r.paymentMethod === "cash" && !voided(r)).map(r => {
    if (r.grandTotal != null) return r.grandTotal;
    const service = r.serviceTotal ?? r.total;
    if (typeof service !== "number" || !Number.isFinite(service) || service < 0 ||
        (r.tipAmount != null && (typeof r.tipAmount !== "number" || !Number.isFinite(r.tipAmount) || r.tipAmount < 0)))
      fail("failed-precondition", "พบยอดขายเดิมไม่ถูกต้อง กรุณาตรวจสอบ");
    return (Math.round((service + Number.EPSILON) * 100) + Math.round(((r.tipAmount ?? 0) + Number.EPSILON) * 100)) / 100;
  }));
  const shop = sum(expenses.filter(inDay).map(r => r.amount));
  const tip = sum(tips.filter(r => inDay(r) && tillTip(r)).map(r => r.amount));
  return { branchId, businessDate: dateKey, cashSales: cash / 100, shopExpenses: shop / 100,
    cashTipWithdrawals: tip / 100, expectedCash: (cash - shop - tip) / 100 };
}
function sameSummary(a, b) {
  return a.branchId === b.branchId && a.businessDate === b.businessDate &&
    AMOUNTS.every(k => a[k] === b[k]);
}
function validate(data) {
  if (!exactKeys(data, ["branchId", "dateKey", "closerId", "closerName", "summary", "actualCash"]) ||
      !id(data.branchId) || !id(data.closerId) || !text(data.closerName) || !validDate(data.dateKey) ||
      typeof data.actualCash !== "number" || !Number.isFinite(data.actualCash) || data.actualCash < 0 || data.actualCash > 100000000 ||
      !exactKeys(data.summary, SUMMARY) || data.summary.branchId !== data.branchId || data.summary.businessDate !== data.dateKey ||
      !AMOUNTS.every(k => money(data.summary[k], k === "expectedCash" ? -100000000 : 0))) invalid();
}
async function closeStore({ uid, data, db, now = () => new Date(), serverTimestamp }) {
  validate(data);
  const actualCash = Math.round((data.actualCash + Number.EPSILON) * 100) / 100;
  return db.run(async tx => {
    const user = await profile(tx, uid);
    const branch = await branchAccount(tx, user, data.branchId);
    const day = await readDay(tx, data.branchId, data.dateKey);
    const notificationId = "store-closed_" + day.key;
    // A response lost to networking can be retried; do not recreate notifications or attendance.
    if (day.closing) {
      const c = day.closing;
      if (c.closedByUid === uid && c.closedByBarberId === data.closerId && c.closedByBarberName === data.closerName &&
          c.actualCash === actualCash && sameSummary(c, data.summary)) return { id: day.key, notificationId, alreadyClosed: true };
      fail("already-exists", "สาขานี้มีประวัติปิดร้านของวันนี้แล้ว ไม่สามารถบันทึกซ้ำได้");
    }
    currentDate(data.dateKey, now);
    await activeBarber(tx, data.closerId, data.closerName, data.branchId, data.dateKey);
    const rows = collection => tx.listDay(collection, data.branchId, data.dateKey);
    if ((await rows("pending_sale_paid_open")).length)
      fail("failed-precondition", "มีบิลที่รับเงินแล้วรอกระทบยอด กรุณาให้แอดมินจัดการก่อนปิดร้าน");
    const sales = await rows("transactions"), expenses = await rows("shop_expenses"), tips = await rows("barber_advances");
    const summary = summarize(data.branchId, data.dateKey, sales, expenses, tips);
    if (!sameSummary(summary, data.summary)) fail("failed-precondition", "รายการเงินสดเปลี่ยนแล้ว กรุณาย้อนกลับและเปิดสรุปใหม่");
    const active = (await rows("barber_presence")).filter(p => p.active === true);
    if (!active.length || active.length > 200 || !active.some(p => p.barberId === data.closerId && p.barberName === data.closerName))
      fail("failed-precondition", "รายชื่อช่างเปลี่ยนแล้ว กรุณาเปิดสรุปใหม่");
    const attendees = [];
    for (const p of active) {
      if (!id(p.barberId) || p.id !== p.barberId || !text(p.barberName)) invalid();
      const attendanceId = data.dateKey + "_" + data.branchId + "_" + p.barberId;
      const attendance = await tx.get("barber_attendance", attendanceId);
      if (!attendance || attendance.barberId !== p.barberId || attendance.branchId !== data.branchId ||
          attendance.dateKey !== data.dateKey || attendance.attended !== true)
        fail("failed-precondition", "พบประวัติเข้างานไม่ตรงกับรายชื่อช่าง กรุณาตรวจสอบก่อนปิดร้าน");
      attendees.push({ p, attendanceId });
    }
    const difference = (cents(actualCash) - cents(summary.expectedCash, -100000000)) / 100;
    const stamp = serverTimestamp();
    touchDay(tx, day, serverTimestamp);
    tx.create("daily_closings", day.key, {
      id: day.key, ...summary, actualCash, difference, cashClosingVersion: 2, branchName: branch.name || data.branchId,
      dateKey: data.dateKey, closedByBarberId: data.closerId, closedByBarberName: data.closerName,
      closedByUid: uid, closedAt: stamp, closedBarberCount: attendees.length,
      cashDayVersion: day.version + 1,
    });
    tx.create("admin_notifications", notificationId, {
      id: notificationId, type: "store_closed", closingId: day.key, barberId: data.closerId, barberName: data.closerName,
      branchId: data.branchId, branchName: branch.name || data.branchId, eventAt: stamp, createdAt: stamp,
      read: false, message: data.closerName + " ปิดร้านแล้ว",
    });
    for (const {p, attendanceId} of attendees) {
      const patch = { active: false, checkOutAt: stamp, updatedAt: stamp, checkOutReason: "store_closed" };
      tx.update("barber_presence", p.barberId, patch);
      tx.update("barber_attendance", attendanceId, patch);
    }
    return { id: day.key, notificationId, alreadyClosed: false };
  });
}
module.exports = { closeStore, summarize };
