// Generated from src/shared/domain/transaction-status.ts; do not edit.
                                   
                   
                     
  

/** Legacy transactions have no status. Only explicit void markers remove a sale from money calculations. */
export function isVoidedTransaction(transaction                     )          {
  const status = String(transaction.status || "").trim().toLowerCase();
  return status === "voided" || status === "cancelled" || Boolean(transaction.voidedAt);
}

