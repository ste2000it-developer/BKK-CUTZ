"use strict";
const { id, validDate, bangkokDate, profile, fail, exactKeys } = require("./cash-day");
const { calculation, paid, cycleKey, readPayoutGuard, touchPayoutGuard } = require("./payout-guard");
const { voided } = require("./cash-day");

function normalize(v, depth = 0, key = "") {
  if (depth > 8) fail("invalid-argument", "ข้อมูลรอบจ่ายไม่ถูกต้อง");
  if (Array.isArray(v)) {
    const items = v.map(item => normalize(item, depth + 1));
    if (["transactionIds", "advanceIds", "branches"].includes(key))
      return items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (key === "dailyBreakdown" || key === "advanceDetails")
      return items.sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return items;
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, normalize(v[k], depth + 1, k)]));
  }
  return v;
}
function equalSnapshot(a, b) {
  function receipt(row) {
    const { paidByUid, paidByEmail, paidAt, id, payoutSourceVersion, ...data } = row;
    return JSON.stringify(normalize(data));
  }
  return receipt(a) === receipt(b);
}
function validCycleKey(key) { return validDate(key) && (key.endsWith("-01") || key.endsWith("-16")); }

async function recordPayout({ uid, email, data, db, now = () => new Date(), serverTimestamp }) {
  if (!exactKeys(data, ["id", "receipt"]) || !id(data.id) || !data.receipt || typeof data.receipt !== "object" ||
      Array.isArray(data.receipt) || JSON.stringify(data.receipt).length > 500000)
    fail("invalid-argument", "ข้อมูลรอบจ่ายไม่ถูกต้อง");
  const requested = data.receipt;
  const barberId = requested.barberId, key = requested.payoutCycleId;
  if (!id(barberId) || !validCycleKey(key) || data.id !== key + "_" + barberId)
    fail("invalid-argument", "รหัสช่างหรือรอบจ่ายไม่ถูกต้อง");
  const { getPayoutCycle, fromDateKey, getPayoutCycleForWorkDate, buildPayoutRows, createPayoutWriteData, getPreviousPayoutCarryovers } = await calculation();
  const cycle = getPayoutCycle(fromDateKey(key));
  if (requested.payoutDate !== key || requested.periodStart !== cycle.startKey || requested.periodEnd !== cycle.endKey ||
      requested.status !== "paid") fail("invalid-argument", "ช่วงวันที่รอบจ่ายไม่ถูกต้อง");
  return db.run(async tx => {
    const user = await profile(tx, uid);
    if (user.role !== "admin") fail("permission-denied", "เฉพาะแอดมินที่มีสิทธิ์บันทึกจ่ายเงินช่าง");
    const guard = await readPayoutGuard(tx, barberId);
    const existing = await tx.get("barber_payouts", data.id);
    if (existing) {
      if (paid(existing) && equalSnapshot(existing, requested)) return { id: data.id, alreadySaved: true };
      fail("already-exists", "งวดนี้มีบันทึกจ่ายให้ช่างคนนี้แล้ว");
    }
    if (key > bangkokDate(now())) fail("failed-precondition", "ยังไม่ถึงวันจ่ายของงวดนี้ กรุณารอให้จบรอบก่อน");
    const history = (await tx.listBarber("barber_payouts", barberId)).filter(paid);
    if (history.some(p => !validCycleKey(cycleKey(p)))) fail("failed-precondition", "พบประวัติจ่ายเดิมที่ไม่ระบุรอบอย่างถูกต้อง กรุณาตรวจสอบ");
    if (history.some(p => cycleKey(p) === key)) fail("already-exists", "งวดนี้มีบันทึกจ่ายให้ช่างคนนี้แล้ว");
    if (history.some(p => cycleKey(p) > key)) fail("failed-precondition", "มีการจ่ายงวดถัดไปแล้ว กรุณาตรวจสอบประวัติและยอดยกมาก่อน");
    const seen = new Set();
    for (const p of history) {
      const k = cycleKey(p);
      if (seen.has(k)) fail("failed-precondition", "พบประวัติจ่ายเดิมซ้ำในงวดเดียวกัน กรุณาตรวจสอบ");
      seen.add(k);
      if (p.advanceCarryoverAmount != null && (typeof p.advanceCarryoverAmount !== "number" || !Number.isFinite(p.advanceCarryoverAmount) || p.advanceCarryoverAmount < 0))
        fail("failed-precondition", "ยอดยกมาจากงวดเดิมไม่ถูกต้อง");
      if (p.advanceCarryoverAmount == null && (typeof p.totalAmount !== "number" || !Number.isFinite(p.totalAmount)))
        fail("failed-precondition", "ยอดจ่ายของงวดเดิมไม่ถูกต้อง");
    }
    const latest = [...seen].sort().at(-1);
    // Read only as far back as the most recent settled period. If no history
    // exists, older payable cycles must be reconciled before committing a later one.
    const start = latest || "0001-01-01";
    const rows = async name => tx.listBarberRange(name, barberId, start, cycle.endKey);
    if ((await rows("pending_sale_paid_open")).length)
      fail("failed-precondition", "ช่างมีบิลที่รับเงินแล้วรอกระทบยอดในรอบที่ยังไม่จ่าย กรุณาตรวจสอบก่อนบันทึกจ่าย");
    const original = await rows("transactions");
    const supplemental=(await rows("late_sale_reconciliations")).filter(row=>row.payoutMode==="unpaid_include");
    const transactions=[...original,...supplemental];
    if(new Set(transactions.map(row=>row.id)).size!==transactions.length)
      fail("failed-precondition","พบเลขบิลซ้ำระหว่างยอดเดิมและยอดตกหล่น");
    const attendance = await rows("barber_attendance");
    const advances = await rows("barber_advances");
    const hasEarlier = [
      ...transactions.filter(row => !voided(row)),
      ...attendance.filter(row => row.attended !== false),
      ...advances.filter(row => !["cancelled","deducted"].includes(row.status)),
    ].some(row => {
      const previous = getPayoutCycleForWorkDate(row.dateKey);
      return !previous || (previous.payoutDateKey < key && !seen.has(previous.payoutDateKey));
    });
    if (hasEarlier) fail("failed-precondition", "ยังมีรอบก่อนหน้าที่ยังไม่บันทึกจ่าย กรุณาตรวจสอบและจ่ายตามลำดับงวด");
    const within = row => row.dateKey >= cycle.startKey && row.dateKey <= cycle.endKey;
    let canonical;
    try {
      const row = buildPayoutRows(transactions.filter(within), attendance.filter(within), advances.filter(within),
        getPreviousPayoutCarryovers(history, key)).find(r => r.barberId === barberId);
      if (!row) fail("failed-precondition", "ไม่พบข้อมูลที่ต้องจ่ายในงวดนี้");
      canonical = createPayoutWriteData(cycle, row, { uid, email: typeof email === "string" ? email : "" });
    } catch (error) {
      if (error.code) throw error;
      fail("failed-precondition", "ข้อมูลสำหรับคำนวณเงินช่างไม่ถูกต้อง กรุณาตรวจสอบ");
    }
    if (!equalSnapshot(canonical, requested))
      fail("failed-precondition", "ยอดหรือรายการต้นทางเปลี่ยนแล้ว กรุณาโหลดรอบจ่ายใหม่ก่อนยืนยัน");
    touchPayoutGuard(tx, guard, serverTimestamp);
    tx.create("barber_payouts", data.id, {
      ...canonical, paidAt: serverTimestamp(), payoutSourceVersion: guard.version + 1,
    });
    return { id: data.id, alreadySaved: false };
  });
}
module.exports = { recordPayout, equalSnapshot };
