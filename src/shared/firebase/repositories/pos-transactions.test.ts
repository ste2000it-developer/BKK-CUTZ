import { expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ getDocs: vi.fn(), setDoc: vi.fn(), updateDoc: vi.fn(), getFunctions: vi.fn(() => "FUNCTIONS"), httpsCallable: vi.fn(), recordSale: vi.fn() }));
vi.mock("../client", () => ({ app: "APP", db: {}, auth: { currentUser: { uid: "branch-user", email: "branch@example.com" } } }));
vi.mock("firebase/functions", () => ({ getFunctions: mock.getFunctions, httpsCallable: mock.httpsCallable }));
mock.httpsCallable.mockReturnValue(mock.recordSale);
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, name: string) => name, doc: (_db: unknown, ...path: string[]) => path.join("/"),
  where: (...args: unknown[]) => args, query: (...args: unknown[]) => args,
  getDocs: mock.getDocs, setDoc: mock.setDoc, updateDoc: mock.updateDoc, serverTimestamp: () => "SERVER_TIME",
}));
import { listPosTransactions, savePosTransaction, voidPosTransaction } from "./pos-transactions";
import { makeTransaction } from "../../domain/pos-payment";
it("queries history by BOTH branchId/dateKey and sorts newest first", async () => {
  mock.getDocs.mockResolvedValue({ docs: [
    { id: "old", data: () => ({ createdAt: "2026-10-02T01:00:00Z" }) },
    { id: "new", data: () => ({ createdAt: "2026-10-02T02:00:00Z" }) },
  ] });
  expect((await listPosTransactions("b", "2026-10-02")).map((row) => row.id)).toEqual(["new", "old"]);
  expect(mock.getDocs).toHaveBeenCalledWith(["transactions", ["branchId", "==", "b"], ["dateKey", "==", "2026-10-02"]]);
});
it("sends unchanged receipt snapshot through trusted callable and never writes a sale directly", async () => {
  const tx = makeTransaction({ id: "b", name: "Branch", serviceGroup: "g" }, { barber: { id: "a", name: "Barber" }, services: [{ id: "s", name: "Cut", serviceCode: "haircut", type: "fixed", price: 200, basePrice: 200 }] }, "cash", 0, "tx");
  mock.recordSale.mockResolvedValueOnce({ data: { id: tx.id, alreadySaved: false } });
  await savePosTransaction(tx);
  expect(mock.getFunctions).toHaveBeenCalledWith("APP", "asia-southeast1");
  expect(mock.httpsCallable).toHaveBeenCalledWith("FUNCTIONS", "recordPosSale");
  expect(mock.recordSale).toHaveBeenCalledWith(tx);
  expect(mock.setDoc).not.toHaveBeenCalled();
  mock.recordSale.mockResolvedValueOnce({ data: { id: tx.id, alreadySaved: true } });
  await expect(savePosTransaction(tx)).resolves.toBeUndefined();
  mock.recordSale.mockResolvedValueOnce({ data: { id: "wrong", alreadySaved: false } });
  await expect(savePosTransaction(tx)).rejects.toThrow("ไม่สามารถยืนยันเลขบิล");
  mock.recordSale.mockRejectedValueOnce(new Error("Server rejected bill"));
  await expect(savePosTransaction(tx)).rejects.toThrow("Server rejected bill");
  expect(mock.setDoc).not.toHaveBeenCalled();
});
it("voids via the guarded callable, never directly changing the original record", async () => {
  mock.recordSale.mockResolvedValueOnce({ data: { id: "tx", alreadySaved: false } });
  await voidPosTransaction("tx", { barberId: "barber01", barberName: "ช่างนพ", reason: "กดรายการผิด" });
  expect(mock.httpsCallable).toHaveBeenCalledWith("FUNCTIONS", "mutateCash");
  expect(mock.recordSale).toHaveBeenCalledWith({ action: "voidSale", id: "tx", barberId: "barber01", barberName: "ช่างนพ", reason: "กดรายการผิด" });
  expect(mock.updateDoc).not.toHaveBeenCalled();
});
