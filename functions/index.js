const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getStorage } = require("firebase-admin/storage");
const { recordPosSale, validateSlipMetadata, SaleError } = require("./pos-sale");
const { createSaleStore } = require("./pos-sale-firestore");
const { reviewPendingPosSale } = require("./pending-sale-review");
const { CashDayError } = require("./cash-day");
const { closeStore } = require("./cash-closing");
const { mutateCash } = require("./cash-mutations");
const { recordPayout } = require("./record-payout");
const { adjustFinance } = require("./financial-adjustments");

initializeApp();
const db = getFirestore();
const ADMIN_URL = "https://ste2000it-developer.github.io/BKK-CUTZ/admin.html";

function chunks(values, size) {
  const rows = [];
  for (let i = 0; i < values.length; i += size) rows.push(values.slice(i, i + size));
  return rows;
}

function bangkokTime(timestamp) {
  if (!timestamp || typeof timestamp.toDate !== "function") return "";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(timestamp.toDate());
}

function pushContent(notification, notificationId) {
  const branch = notification.branchName || notification.branchId || "ไม่ระบุสาขา";
  const time = bangkokTime(notification.eventAt);
  const suffix = `${branch}${time ? ` • ${time}` : ""}`;

  if (notification.type === "store_closed") {
    return {
      title: "BKK-CUTZ • ปิดร้านแล้ว",
      body: `${notification.barberName || "พนักงาน"} ปิดร้านแล้ว • ${suffix}`,
      tag: `store-closed-${notificationId}`,
    };
  }

  return {
    title: "BKK-CUTZ • ช่างเข้างาน",
    body: `${notification.barberName || "ช่าง"} เข้างานแล้ว • ${suffix}`,
    tag: `attendance-${notificationId}`,
  };
}

exports.pushAdminAttendance = onCall({ region: "asia-southeast1" }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "กรุณาเข้าสู่ระบบก่อนส่ง Push");

  const notificationId = String(request.data?.notificationId || "").trim();
  const validId = notificationId.startsWith("attendance-checkin_") || notificationId.startsWith("store-closed_");
  if (!validId) {
    throw new HttpsError("invalid-argument", "notificationId ไม่ถูกต้อง");
  }

  const profileSnapshot = await db.collection("users").doc(uid).get();
  if (!profileSnapshot.exists) throw new HttpsError("permission-denied", "ไม่พบบัญชีผู้ใช้งาน");
  const profile = profileSnapshot.data() || {};
  if (profile.active !== true || !["branch", "admin"].includes(String(profile.role || ""))) {
    throw new HttpsError("permission-denied", "บัญชีนี้ไม่มีสิทธิ์ส่ง Push");
  }

  const notificationRef = db.collection("admin_notifications").doc(notificationId);
  const notificationSnapshot = await notificationRef.get();
  if (!notificationSnapshot.exists) throw new HttpsError("not-found", "ไม่พบการแจ้งเตือน");
  const notification = notificationSnapshot.data() || {};
  if (!["attendance_checkin", "store_closed"].includes(String(notification.type || ""))) {
    throw new HttpsError("failed-precondition", "ประเภทการแจ้งเตือนไม่รองรับ Push");
  }

  if (String(profile.role || "") === "branch"
      && String(profile.branchId || "") !== String(notification.branchId || "")) {
    throw new HttpsError("permission-denied", "ไม่สามารถส่ง Push ของสาขาอื่นได้");
  }

  if (notification.pushSentAt) {
    return {
      alreadySent: true,
      successCount: Number(notification.pushSuccessCount || 0),
      failureCount: Number(notification.pushFailureCount || 0),
    };
  }

  const deviceSnapshot = await db.collection("admin_push_devices").where("active", "==", true).get();
  const deviceRows = deviceSnapshot.docs
    .map((doc) => ({ ref: doc.ref, ...doc.data() }))
    .filter((row) => typeof row.fid === "string" && row.fid.trim());
  const uniqueFids = [...new Set(deviceRows.map((row) => row.fid.trim()))];

  if (!uniqueFids.length) {
    await notificationRef.set({
      pushSentAt: FieldValue.serverTimestamp(),
      pushSuccessCount: 0,
      pushFailureCount: 0,
    }, { merge: true });
    return { alreadySent: false, successCount: 0, failureCount: 0 };
  }

  const { title, body, tag } = pushContent(notification, notificationId);
  const invalidFids = new Set();
  let successCount = 0;
  let failureCount = 0;

  for (const group of chunks(uniqueFids, 500)) {
    const result = await getMessaging().sendEachForMulticast({
      fids: group,
      notification: { title, body },
      data: {
        title,
        body,
        tag,
        url: ADMIN_URL,
        notificationId,
        type: String(notification.type || ""),
        branchId: String(notification.branchId || ""),
        barberId: String(notification.barberId || ""),
      },
      webpush: {
        headers: {
          Urgency: "high",
          TTL: "86400",
        },
        fcmOptions: { link: ADMIN_URL },
      },
    });
    successCount += result.successCount;
    failureCount += result.failureCount;
    result.responses.forEach((response, index) => {
      if (response.success) return;
      const code = response.error?.code || "";
      if (code.includes("not-registered") || code.includes("invalid-argument") || code.includes("not-found")) {
        invalidFids.add(group[index]);
      }
    });
  }

  if (invalidFids.size) {
    const batch = db.batch();
    for (const row of deviceRows) {
      if (invalidFids.has(row.fid.trim())) {
        batch.set(row.ref, { active: false, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
    }
    await batch.commit();
  }

  await notificationRef.set({
    pushSentAt: FieldValue.serverTimestamp(),
    pushSuccessCount: successCount,
    pushFailureCount: failureCount,
  }, { merge: true });

  return { alreadySent: false, successCount, failureCount };
});


async function verifySaleSlip(sale) {
        let metadata;
        try {
          [metadata] = await getStorage().bucket().file(sale.slipStoragePath).getMetadata();
        } catch (error) {
          if (String(error?.code) === "404") {
            throw new SaleError("failed-precondition", "ไม่พบไฟล์สลิป กรุณาตรวจสอบการอัปโหลด");
          }
          throw error;
        }
        validateSlipMetadata(sale, metadata);
      }

// All sale creation follows the trusted canonical transaction.
exports.recordPosSale = onCall({ region: "asia-southeast1" }, async (request) => {
  try {
    return await recordPosSale({
      uid: request.auth?.uid,
      data: request.data,
      serverTimestamp: () => FieldValue.serverTimestamp(),
      db: createSaleStore(db),
      verifySlip: verifySaleSlip,
    });
  } catch (error) {
    if (error instanceof SaleError || error instanceof CashDayError) throw new HttpsError(error.code, error.message);
    console.error("recordPosSale failed", error);
    throw new HttpsError("internal", "ไม่สามารถบันทึกการขายได้ กรุณาลองใหม่ด้วยบิลเดิม");
  }
});


function cashCallable(operation) {
  return onCall({ region: "asia-southeast1" }, async (request) => {
    try {
      return await operation({
        uid: request.auth?.uid, email: request.auth?.token?.email, data: request.data,
        db: createSaleStore(db), serverTimestamp: () => FieldValue.serverTimestamp(),
      });
    } catch (error) {
      if (error instanceof CashDayError) throw new HttpsError(error.code, error.message);
      console.error("cash operation failed", error);
      throw new HttpsError("internal", "ไม่สามารถบันทึกรายการได้ กรุณาตรวจสอบก่อนลองใหม่");
    }
  });
}

exports.closeStore = cashCallable(closeStore);
exports.mutateCash = cashCallable(mutateCash);
exports.recordPayout = cashCallable(recordPayout);
exports.adjustFinance = cashCallable(adjustFinance);


exports.reviewPendingPosSale = onCall({ region: "asia-southeast1" }, async (request) => {
  try {
    return await reviewPendingPosSale({
      uid: request.auth?.uid, data: request.data, db: createSaleStore(db),
      serverTimestamp: () => FieldValue.serverTimestamp(), verifySlip: verifySaleSlip,
    });
  } catch (error) {
    if (error instanceof SaleError || error instanceof CashDayError) throw new HttpsError(error.code, error.message);
    console.error("reviewPendingPosSale failed", error);
    throw new HttpsError("internal", "ยังตรวจสอบบิลไม่ได้ กรุณาลองใหม่");
  }
});
