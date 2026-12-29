import { collection, getDocsFromServer, query, where } from "firebase/firestore";
import { db } from "../client";

export type TransactionHistoryRecord = {
  id: string;
  branchId?: string;
  branchName?: string;
  barberId?: string;
  barberName?: string;
  dateKey?: string;
  createdAt?: string;
  services?: unknown;
  serviceTotal?: number;
  total?: number;
  tipAmount?: number;
  grandTotal?: number;
  paymentMethod?: string;
  status?: string;
  voidReason?: string;
  voidedAt?: unknown;
  voidedByUid?: string;
  voidedByEmail?: string;
  voidedByBarberId?: string;
  voidedByBarberName?: string;
  [field: string]: unknown;
};

export async function listTransactionsByDate(
  dateKey: string,
): Promise<TransactionHistoryRecord[]> {
  const result = await getDocsFromServer(
    query(collection(db, "transactions"), where("dateKey", "==", dateKey)),
  );

  const transactions = result.docs
    .map((snapshot) => ({
      ...snapshot.data(),
      id: snapshot.id,
    })) as TransactionHistoryRecord[];

  return transactions.sort((first, second) => {
      const firstDate = new Date(String(first.createdAt || "")).getTime() || 0;
      const secondDate = new Date(String(second.createdAt || "")).getTime() || 0;
      return secondDate - firstDate;
    });
}

export async function listTransactionsByDateRange(
  startDateKey: string,
  endDateKey: string,
): Promise<TransactionHistoryRecord[]> {
  const result = await getDocsFromServer(
    query(
      collection(db, "transactions"),
      where("dateKey", ">=", startDateKey),
      where("dateKey", "<=", endDateKey),
    ),
  );

  const transactions = result.docs
    .map((snapshot) => ({
      ...snapshot.data(),
      id: snapshot.id,
    })) as TransactionHistoryRecord[];

  return transactions.sort((first, second) => {
    const firstDate = new Date(String(first.createdAt || "")).getTime() || 0;
    const secondDate = new Date(String(second.createdAt || "")).getTime() || 0;
    return secondDate - firstDate;
  });
}
