import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../client";

type CashMutation =
  | { action: "voidSale"; id: string; barberId: string; barberName: string; reason: string }
  | { action: "saveExpense" | "saveAdvance"; record: { id: string } }
  | { action: "deleteExpense" | "deleteAdvance"; id: string };

export async function callCashMutation(input: CashMutation): Promise<void> {
  const mutate = httpsCallable<CashMutation, { id: string; alreadySaved: boolean }>(
    getFunctions(app, "asia-southeast1"), "mutateCash");
  const result = await mutate(input);
  const id = "record" in input ? input.record.id : input.id;
  if (result.data.id !== id) throw new Error("ไม่สามารถยืนยันรายการที่บันทึกได้ กรุณาตรวจสอบอีกครั้ง");
}
