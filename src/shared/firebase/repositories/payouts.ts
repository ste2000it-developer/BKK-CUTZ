import {
  collection,
  getDocsFromServer,
  query,
  where,
} from "firebase/firestore";
import { getPreviousPayoutCarryovers } from "../../domain/payout";
export { getPreviousPayoutCarryovers } from "../../domain/payout";
import type {
  PayoutAttendance,
  PayoutCarryoverSource,
  PayoutTransaction,
  PayoutWriteData,
} from "../../domain/payout";
import { app, db } from "../client";
import { getFunctions, httpsCallable } from "firebase/functions";

import { listBarberAdvances, type BarberAdvanceRecord } from "./advances";
import { listLateSales, type LateReceipt } from "./pending-sale-review";

function mergePayrollSources<T extends PayoutTransaction & {id:string}>(original:T[],late:LateReceipt[]) {
  const combined=[...original,...late.filter(row=>row.payoutMode==="unpaid_include")];
  if(new Set(combined.map(row=>row.id)).size!==combined.length)throw new Error("พบเลขบิลซ้ำระหว่างยอดเดิมและยอดตกหล่น");
  return combined;
}

export type FirestoreRecord = {
  id: string;
  [field: string]: unknown;
};

export type PayoutRecord = FirestoreRecord & {
  barberId?: string;
  payoutCycleId?: string;
  payoutDate?: string;
  status?: string;
  totalAmount?: number;
  advanceCarryoverAmount?: number;
};

export type PayoutCycleSources = {
  transactions: FirestoreRecord[];
  attendance: FirestoreRecord[];
  payouts: PayoutRecord[];
  advances?: FirestoreRecord[];
};

export type PayoutCycleData = {
  transactions: PayoutTransaction[];
  attendance: PayoutAttendance[];
  paidPayouts: PayoutRecord[];
  advances: BarberAdvanceRecord[];
  previousCarryovers: PayoutCarryoverSource[];
};

export class PayoutAlreadyExistsError extends Error {
  constructor() {
    super("PAYOUT_ALREADY_EXISTS");
    this.name = "PayoutAlreadyExistsError";
  }
}

export async function createPayoutIfMissing(
  hasExistingPayout: () => Promise<boolean>,
  createPayout: () => void | Promise<void>,
): Promise<void> {
  if (await hasExistingPayout()) {
    throw new PayoutAlreadyExistsError();
  }

  await createPayout();
}

type SnapshotLike<T> = {
  id: string;
  data(): T;
};

export function mapFirestoreRecords<T extends object>(
  documents: readonly SnapshotLike<T>[],
): Array<T & { id: string }> {
  return documents.map((snapshot) => ({
    ...snapshot.data(),
    id: snapshot.id,
  }));
}

export async function listPayoutCycleSources(): Promise<PayoutCycleSources> {
  const [transactionSnapshot, attendanceSnapshot, payoutSnapshot, advanceSnapshot, late] =
    await Promise.all([
      getDocsFromServer(collection(db, "transactions")),
      getDocsFromServer(collection(db, "barber_attendance")),
      getDocsFromServer(collection(db, "barber_payouts")),
      getDocsFromServer(collection(db, "barber_advances")),
      listLateSales("0001-01-01","9999-12-31"),
    ]);

  return {
    transactions: mergePayrollSources(mapFirestoreRecords<PayoutTransaction>(
      transactionSnapshot.docs,
    ),late),
    attendance: mapFirestoreRecords<PayoutAttendance>(
      attendanceSnapshot.docs,
    ),
    payouts: mapFirestoreRecords(payoutSnapshot.docs),
    advances: mapFirestoreRecords(advanceSnapshot.docs),
  };
}

export async function loadPayoutCycleData(
  startKey: string,
  endKey: string,
  payoutCycleId: string,
): Promise<PayoutCycleData> {
  const transactionQuery = query(
    collection(db, "transactions"),
    where("dateKey", ">=", startKey),
    where("dateKey", "<=", endKey),
  );
  const attendanceQuery = query(
    collection(db, "barber_attendance"),
    where("dateKey", ">=", startKey),
    where("dateKey", "<=", endKey),
  );
  const [transactionSnapshot, attendanceSnapshot, payoutSnapshot, advances, late] =
    await Promise.all([
      getDocsFromServer(transactionQuery),
      getDocsFromServer(attendanceQuery),
      getDocsFromServer(collection(db, "barber_payouts")),
      listBarberAdvances(startKey, endKey),
      listLateSales(startKey,endKey),
    ]);

  const payouts = mapFirestoreRecords(payoutSnapshot.docs) as PayoutRecord[];

  return {
    transactions: mergePayrollSources(mapFirestoreRecords<PayoutTransaction>(
      transactionSnapshot.docs,
    ),late),
    attendance: mapFirestoreRecords<PayoutAttendance>(
      attendanceSnapshot.docs,
    ),
    paidPayouts: payouts.filter(
      (record) => (!record.status || record.status === "paid") && String(record.payoutCycleId || record.payoutDate || "") === payoutCycleId,
    ),
    advances,
    previousCarryovers: getPreviousPayoutCarryovers(payouts, payoutCycleId),
  };
}

export async function listPayoutHistory(): Promise<PayoutRecord[]> {
  const snapshot = await getDocsFromServer(collection(db, "barber_payouts"));
  return mapFirestoreRecords(snapshot.docs);
}

export async function savePayoutRecord(
  payoutId: string,
  data: PayoutWriteData,
): Promise<void> {
  const call = httpsCallable<{ id: string; receipt: PayoutWriteData }, { id: string; alreadySaved: boolean }>(getFunctions(app, "asia-southeast1"), "recordPayout");
  try {
    const result = await call({ id: payoutId, receipt: data });
    if (result.data.id !== payoutId) throw new Error("ไม่สามารถยืนยันผลการบันทึกจ่ายได้");
    if (result.data.alreadySaved) throw new PayoutAlreadyExistsError();
  } catch (error) {
    if ((error as { code?: string })?.code === "functions/already-exists") throw new PayoutAlreadyExistsError();
    throw error;
  }
}
