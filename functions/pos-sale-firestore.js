"use strict";

// All reads and the original sale's creation share one server transaction.
function createSaleStore(db) {
  return {
    run: (fn) => db.runTransaction((transaction) => fn({
      get: async (collection, id) => {
        const snapshot = await transaction.get(db.collection(collection).doc(id));
        return snapshot.exists ? snapshot.data() : null;
      },
      listDay: async (collection, branchId, dateKey) => {
        const result = await transaction.get(db.collection(collection).where("branchId", "==", branchId).where("dateKey", "==", dateKey));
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
