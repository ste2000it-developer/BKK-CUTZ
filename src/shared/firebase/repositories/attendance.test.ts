import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ set: vi.fn(), get: vi.fn(async () => ({ exists: (): boolean => false })), commit: vi.fn(async () => {}), setDoc: vi.fn(async () => {}), loadCash: vi.fn(), callClose: vi.fn(), callPush: vi.fn() }));
vi.mock("../client", () => ({ app: "APP", db: {} }));
vi.mock("firebase/functions", () => ({ getFunctions: vi.fn(() => "FUNCTIONS"), httpsCallable: (_f: unknown, name: string) => name === "closeStore" ? mock.callClose : mock.callPush }));
vi.mock("./cash-closing", () => ({ loadCashClosingSummary: mock.loadCash }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(), getDocs: vi.fn(), onSnapshot: vi.fn(), query: vi.fn(), where: vi.fn(),
  doc: (_db: unknown, ...path: string[]) => path.join("/"), serverTimestamp: () => "SERVER_TIME",
  writeBatch: () => mock, setDoc: mock.setDoc,
  runTransaction: async (_db: unknown, callback: (tx: typeof mock) => Promise<void>) => { await callback(mock); await mock.commit(); },
}));
import { saveCheckIn, saveReaderResult, saveStoreClosing } from "./attendance";
import { bangkokBusinessDate, type CashClosingInput } from "../../domain/cash-closing";
const branch = { id: "b", name: "สาขา", serviceGroup: "g" };
const barber = { id: "a", name: "ช่าง" };
const date = bangkokBusinessDate();
const cash: CashClosingInput = { summary: { branchId: "b", businessDate: date, cashSales: 8500, shopExpenses: 700, cashTipWithdrawals: 300, expectedCash: 7500 }, actualCash: 7450 };
beforeEach(() => { vi.clearAllMocks(); mock.callClose.mockResolvedValue({ data: { id: "b_" + date, notificationId: "store-closed_b_" + date, alreadyClosed: false } }); mock.callPush.mockResolvedValue({}); });
it.each(["pin", "rfid"] as const)("atomically writes check-in and notification (%s)", async (method) => {
  await saveCheckIn(branch, barber, method, "2026-10-02");
  const fields = { barberId: "a", barberName: "ช่าง", branchId: "b", branchName: "สาขา", dateKey: "2026-10-02", active: true,
    checkInAt: "SERVER_TIME", updatedAt: "SERVER_TIME", checkInMethod: method };
  expect(mock.set.mock.calls).toEqual([
    ["barber_presence/a", fields, { merge: true }],
    ["barber_attendance/2026-10-02_b_a", { ...fields, attended: true }, { merge: true }],
    ["admin_notifications/attendance-checkin_2026-10-02_b_a", { id: "attendance-checkin_2026-10-02_b_a", type: "attendance_checkin", attendanceId: "2026-10-02_b_a", barberId: "a", barberName: "ช่าง", branchId: "b", branchName: "สาขา", eventAt: "SERVER_TIME", createdAt: "SERVER_TIME", read: false, message: "ช่าง เข้างานแล้ว" }],
  ]); expect(mock.commit).toHaveBeenCalledOnce();
});
it("sends the actual cash, confirmed summary and closer to the trusted callable", async () => {
  await saveStoreClosing(branch, [barber], barber, date, cash);
  expect(mock.callClose).toHaveBeenCalledWith({ branchId: "b", dateKey: date, closerId: "a", closerName: "ช่าง", summary: cash.summary, actualCash: 7450 });
  expect(mock.set).not.toHaveBeenCalled(); expect(mock.commit).not.toHaveBeenCalled();
  expect(mock.callPush).toHaveBeenCalledWith({ notificationId: "store-closed_b_" + date });
});
it("refuses an existing different closing reported by the server", async () => {
  mock.callClose.mockRejectedValueOnce(new Error("ประวัติปิดร้าน"));
  await expect(saveStoreClosing(branch, [barber], barber, date, cash)).rejects.toThrow("ประวัติปิดร้าน");
  expect(mock.set).not.toHaveBeenCalled(); expect(mock.callPush).not.toHaveBeenCalled();
});
it("refuses stale summaries and incomplete reads without checkout writes", async () => {
  mock.callClose.mockRejectedValueOnce(new Error("รายการเงินสดเปลี่ยน"));
  await expect(saveStoreClosing(branch, [barber], barber, date, cash)).rejects.toThrow("รายการเงินสดเปลี่ยน");
  mock.callClose.mockRejectedValueOnce(new Error("offline"));
  await expect(saveStoreClosing(branch, [barber], barber, date, cash)).rejects.toThrow("offline");
  expect(mock.set).not.toHaveBeenCalled(); expect(mock.callPush).not.toHaveBeenCalled();
});
it.each([NaN, Infinity, -1])("rejects invalid actual cash %s", async (actualCash) => {
  await expect(saveStoreClosing(branch, [barber], barber, date, { ...cash, actualCash })).rejects.toThrow();
  expect(mock.set).not.toHaveBeenCalled();
});
it("rejects another day or branch", async () => {
  await expect(saveStoreClosing(branch, [barber], barber, "2020-01-01", cash)).rejects.toThrow("วันที่หรือสาขา");
  await expect(saveStoreClosing(branch, [barber], barber, date, { ...cash, summary: { ...cash.summary, branchId: "other" } })).rejects.toThrow("วันที่หรือสาขา");
  expect(mock.set).not.toHaveBeenCalled();
});
it("propagates an atomic commit failure so the caller cannot report a successful close", async () => {
  mock.callClose.mockRejectedValueOnce(new Error("commit failed"));
  await expect(saveStoreClosing(branch, [barber], barber, date, cash)).rejects.toThrow("commit failed");
  expect(mock.callPush).not.toHaveBeenCalled();
});
it("keeps ESP32 reader result document and field names", async () => {
  await saveReaderResult("b", { id: "reader", scanId: " scan ", cardUid: "AA" }, { status: "success", barber, message: "ช่าง เข้างานแล้ว" });
  expect(mock.setDoc).toHaveBeenCalledWith("reader_results/scan", { scanId: "scan", branchId: "b", resultStatus: "success", barberId: "a", barberName: "ช่าง", message: "ช่าง เข้างานแล้ว", createdAt: "SERVER_TIME" });
});

it.each(["pin", "rfid"] as const)("does not recreate or reset read for an existing attendance (%s)", async (method) => {
  mock.get.mockResolvedValueOnce({ exists: () => true });
  await saveCheckIn(branch, barber, method, "2026-10-02");
  expect(mock.set).toHaveBeenCalledTimes(2);
  expect(mock.set.mock.calls.some(([ref]) => ref.startsWith("admin_notifications/"))).toBe(false);
});
it("does not submit any writes if the attendance lookup fails", async () => {
  mock.get.mockRejectedValueOnce(new Error("permission denied"));
  await expect(saveCheckIn(branch, barber, "pin", "2026-10-02")).rejects.toThrow("permission denied");
  expect(mock.set).not.toHaveBeenCalled(); expect(mock.commit).not.toHaveBeenCalled();
});
it("propagates failed check-in commits rather than reporting attendance success", async () => {
  mock.commit.mockRejectedValueOnce(new Error("commit failed"));
  await expect(saveCheckIn(branch, barber, "rfid", "2026-10-02")).rejects.toThrow("commit failed");
});
it("uses the actual branch and barber in notification identity and content", async () => {
  await saveCheckIn({ ...branch, id: "other", name: "สาขาอื่น" }, { id: "second", name: "ช่างคนที่สอง" }, "pin", "2026-10-03");
  expect(mock.set).toHaveBeenCalledWith("admin_notifications/attendance-checkin_2026-10-03_other_second", expect.objectContaining({ branchId: "other", branchName: "สาขาอื่น", barberId: "second", message: "ช่างคนที่สอง เข้างานแล้ว" }));
});

it("accepts an identical retry confirmation without a direct write or duplicate notification creation", async () => {
  mock.callClose.mockResolvedValueOnce({ data: { id: "b_" + date, notificationId: "store-closed_b_" + date, alreadyClosed: true } });
  await saveStoreClosing(branch, [barber], barber, date, cash);
  expect(mock.set).not.toHaveBeenCalled(); expect(mock.callPush).toHaveBeenCalledOnce();
});
it("uses the actual branch and closer in the trusted request", async () => {
  const otherBranch = { ...branch, id: "other", name: "สาขาอื่น" };
  const closer = { id: "second", name: "ผู้ปิดร้านอีกคน" };
  const otherCash = { ...cash, summary: { ...cash.summary, branchId: "other" } };
  mock.callClose.mockResolvedValueOnce({ data: { id: "other_" + date, notificationId: "store-closed_other_" + date, alreadyClosed: false } });
  await saveStoreClosing(otherBranch, [closer, barber], closer, date, otherCash);
  expect(mock.callClose).toHaveBeenCalledWith(expect.objectContaining({ branchId: "other", closerId: "second", closerName: "ผู้ปิดร้านอีกคน" }));
});
it("does not report success or push if the returned closing identity is wrong", async () => {
  mock.callClose.mockResolvedValueOnce({ data: { id: "wrong", notificationId: "wrong" } });
  await expect(saveStoreClosing(branch, [barber], barber, date, cash)).rejects.toThrow("ไม่สามารถยืนยัน");
  expect(mock.callPush).not.toHaveBeenCalled();
});
