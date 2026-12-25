import { describe, expect, it, vi } from "vitest";

// All callable requests are mocked; never initialize live Firebase.
const mock = vi.hoisted(() => ({ mutate: vi.fn(async (_input: unknown) => {}) }));
vi.mock("../client", () => ({ db: {} }));
vi.mock("./cash-actions", () => ({ callCashMutation: mock.mutate }));
import { createShopExpenseId, saveShopExpense, deleteShopExpense } from "./shop-expenses";

describe("shop-expenses repository", () => {
  it("validates input fields correctly", async () => {
    await expect(saveShopExpense({
      branchId: "b1",
      branchName: "สาขา 1",
      barberName: "ช่างเอก",
      amount: 0,
      reason: "ซื้อของ",
    })).rejects.toThrow("ต้องมากกว่า 0 บาท");

    await expect(saveShopExpense({
      branchId: "b1",
      branchName: "สาขา 1",
      barberName: "",
      amount: 100,
      reason: "ซื้อของ",
    })).rejects.toThrow("กรุณาระบุชื่อผู้เบิก");

    await expect(saveShopExpense({
      branchId: "b1",
      branchName: "สาขา 1",
      barberName: "ช่างเอก",
      amount: 100,
      reason: "   ",
    })).rejects.toThrow("กรุณาระบุรายการที่ซื้อ");
  });

  it("generates unique expense IDs starting with exp_", () => {
    const id = createShopExpenseId();
    expect(id).toMatch(/^exp_/);
  });
});

it("routes save and deletion through the guarded callable", async () => {
  const input = {id:"exp_test",branchId:"one",branchName:"One",barberId:"b",barberName:"Barber",amount:20,reason:"Supplies",dateKey:"2026-12-25",createdAt:"2026-12-25T06:00:00.000Z"};
  const saved = await saveShopExpense(input);
  expect(mock.mutate).toHaveBeenCalledWith({ action: "saveExpense", record: saved });
  await deleteShopExpense(input.id);
  expect(mock.mutate).toHaveBeenCalledWith({ action: "deleteExpense", id: input.id });
});
