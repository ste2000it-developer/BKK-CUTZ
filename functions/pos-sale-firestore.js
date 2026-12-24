"use strict";

// All reads and the original sale's creation share one server transaction.
function createSaleStore(db) {
  return {
    run: (fn) => db.runTransaction((transaction) => fn({
      get: async (collection, id) => {
        const snapshot = await transaction.get(db.collection(collection).doc(id));
        return snapshot.exists ? snapshot.data() : null;
      },
      create: (collection, id, data) => transaction.create(db.collection(collection).doc(id), data),
    })),
  };
}

module.exports = { createSaleStore };
