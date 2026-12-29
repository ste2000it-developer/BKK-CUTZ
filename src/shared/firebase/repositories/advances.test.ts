import { describe, expect, it, vi } from "vitest";

// All callable requests are mocked; never initialize live Firebase.
const mock = vi.hoisted(() => ({ mutate: vi.fn(async (_input: unknown) => {}) }));
vi.mock("../client", () => ({ db: {} }));
vi.mock("./cash-actions", () => ({ callCashMutation: mock.mutate }));
import { createAdvanceId, saveBarberAdvance, deleteBarberAdvance } from "./advances";

describe("advances repository", () => {
  it("validates input fields correctly", async () => {
    await expect(saveBarberAdvance({
      barberId: "b1",
      barberName: "ช่างเอก",
      amount: -50,
      reason: "เบิกล่วงหน้า",
    })).rejects.toThrow("ต้องมากกว่า 0 บาท");

    await expect(saveBarberAdvance({
      barberId: "",
      barberName: "",
      amount: 500,
      reason: "เบิกล่วงหน้า",
    })).rejects.toThrow("กรุณาเลือกช่าง");
  });

  it("generates unique advance IDs starting with adv_", () => {
    const id = createAdvanceId();
    expect(id).toMatch(/^adv_/);
  });
});

it("routes save and deletion through the guarded callable", async () => {
  const input = {id:"adv_test",branchId:"one",branchName:"One",barberId:"b",barberName:"Barber",amount:20,type:"tip" as const,source:"pos" as const,dateKey:"2026-12-25",createdAt:"2026-12-25T06:00:00.000Z"};
  const saved = await saveBarberAdvance(input);
  expect(mock.mutate).toHaveBeenCalledWith({ action: "saveAdvance", record: saved });
  await deleteBarberAdvance(input.id);
  expect(mock.mutate).toHaveBeenCalledWith({ action: "deleteAdvance", id: input.id });
});
