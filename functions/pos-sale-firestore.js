"use strict";
const { fail } = require("./cash-day");
const { FieldPath }=require("firebase-admin/firestore");

// All reads and the original sale's creation share one server transaction.
function createSaleStore(db) {
  return {
    run: (fn) => db.runTransaction((transaction) => fn({
      get: async (collection, id) => {
        const snapshot = await transaction.get(db.collection(collection).doc(id));
        return snapshot.exists ? snapshot.data() : null;
      },
      listPendingSaleReviews: async () => {
        const result = await transaction.get(db.collection("pending_sale_reviews").orderBy("reportedAt", "desc").limit(50));
        return result.docs.map(row => ({ ...row.data(), id: row.id }));
      },
      listOpenPaidSales: async () => {
        const result = await transaction.get(db.collection("pending_sale_paid_open").orderBy("confirmedAt","desc").limit(101));
        return result.docs.map(row => ({...row.data(),id:row.id}));
      },
      listLateSales: async(start,end,cursor)=>{
        let query=db.collection("late_sale_reconciliations").where("dateKey",">=",start).where("dateKey","<=",end)
          .orderBy("dateKey").orderBy(FieldPath.documentId()).limit(101);
        if(cursor)query=query.startAfter(cursor.dateKey,cursor.id);
        const result=await transaction.get(query);
        return result.docs.map(row=>({...row.data(),id:row.id}));
      },
      listDay: async (collection, branchId, dateKey) => {
        const result = await transaction.get(db.collection(collection).where("branchId", "==", branchId).where("dateKey", "==", dateKey));
        return result.docs.map(row => ({ ...row.data(), id: row.id }));
      },
      listBarber: async (collection, barberId) => {
        const result = await transaction.get(db.collection(collection).where("barberId", "==", barberId).limit(10001));
        if (result.size > 10000) fail("failed-precondition", "ประวัติรอบจ่ายมากเกินไป กรุณาตรวจสอบ");
        return result.docs.map(row => ({ ...row.data(), id: row.id }));
      },
      listBarberRange: async (collection, barberId, start, end) => {
        const result = await transaction.get(db.collection(collection).where("barberId", "==", barberId)
          .where("dateKey", ">=", start).where("dateKey", "<=", end).limit(20001));
        if (result.size > 20000) fail("failed-precondition", "รายการรอบจ่ายมากเกินไป กรุณาตรวจสอบ");
        return result.docs.map(row => ({ ...row.data(), id: row.id }));
      },
      create: (collection, id, data) => transaction.create(db.collection(collection).doc(id), data),
      set: (collection, id, data) => transaction.set(db.collection(collection).doc(id), data),
      update: (collection, id, data) => transaction.update(db.collection(collection).doc(id), data),
      delete: (collection, id) => transaction.delete(db.collection(collection).doc(id)),
    })),
  };
}

module.exports = { createSaleStore };

