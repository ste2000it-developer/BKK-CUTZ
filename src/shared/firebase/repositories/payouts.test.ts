import { describe, expect, it, vi } from "vitest";

// These unit tests exercise validation/pure helpers only. Never initialize live Firebase.
const mock = vi.hoisted(() => ({ read: vi.fn(), call:vi.fn() }));
vi.mock("../client", () => ({ db: {}, app: {} }));
vi.mock("firebase/firestore", () => ({ collection: (_:unknown,name:string) => name, getDocsFromServer: mock.read, doc:vi.fn(), query:vi.fn(), where:vi.fn(), runTransaction:vi.fn(), serverTimestamp:vi.fn() }));
vi.mock("firebase/functions", () => ({ getFunctions:vi.fn(), httpsCallable:()=>mock.call }));
import {
  savePayoutRecord,
  createPayoutIfMissing,
  listPayoutCycleSources,
  getPreviousPayoutCarryovers,
  mapFirestoreRecords,
  PayoutAlreadyExistsError,
} from "./payouts";

describe("mapFirestoreRecords", () => {
  it("adds snapshot IDs without changing stored fields", () => {
    const records = mapFirestoreRecords([
      {
        id: "2026-01-16_barber01",
        data: () => ({
          payoutCycleId: "2026-01-16",
          barberId: "barber01",
          totalAmount: 525,
          status: "paid",
        }),
      },
    ]);

    expect(records).toEqual([
      {
        id: "2026-01-16_barber01",
        payoutCycleId: "2026-01-16",
        barberId: "barber01",
        totalAmount: 525,
        status: "paid",
      },
    ]);
  });
});

describe("createPayoutIfMissing", () => {
  it("creates a payout when the deterministic document ID is unused", async () => {
    let writeCount = 0;

    await createPayoutIfMissing(
      async () => false,
      () => {
        writeCount += 1;
      },
    );

    expect(writeCount).toBe(1);
  });

  it("rejects an existing payout without calling the write callback", async () => {
    let writeCount = 0;

    await expect(
      createPayoutIfMissing(
        async () => true,
        () => {
          writeCount += 1;
        },
      ),
    ).rejects.toBeInstanceOf(PayoutAlreadyExistsError);

    expect(writeCount).toBe(0);
  });
});

describe("getPreviousPayoutCarryovers", () => {
  it("uses the latest prior paid payout for each barber", () => {
    expect(getPreviousPayoutCarryovers([
      {
        id: "old",
        barberId: "barber01",
        payoutCycleId: "2026-01-16",
        status: "paid",
        advanceCarryoverAmount: 500,
      },
      {
        id: "latest",
        barberId: "barber01",
        payoutCycleId: "2026-02-01",
        status: "paid",
        advanceCarryoverAmount: 300,
      },
      {
        id: "other",
        barberId: "barber02",
        payoutCycleId: "2026-02-01",
        status: "paid",
        advanceCarryoverAmount: 100,
      },
    ], "2026-02-16")).toEqual([
      { barberId: "barber01", amount: 300 },
      { barberId: "barber02", amount: 100 },
    ]);
  });

  it("recovers legacy negative payout totals as carryover", () => {
    expect(getPreviousPayoutCarryovers([
      {
        id: "legacy",
        barberId: "barber01",
        payoutCycleId: "2026-01-16",
        status: "paid",
        totalAmount: -250,
      },
    ], "2026-02-01")).toEqual([
      { barberId: "barber01", amount: 250 },
    ]);
  });
});
it("fails closed when advance data cannot be loaded instead of inventing zero advances", async () => {
  mock.read.mockImplementation(async (name:string) => {
    if(name==="barber_advances") throw new Error("offline");
    return {docs:[]};
  });
  await expect(listPayoutCycleSources()).rejects.toThrow("offline");
});
it("always uses the actual Firestore document ID", () => {
  expect(mapFirestoreRecords([{id:"real",data:()=>({id:"fake"})}])).toEqual([{id:"real"}]);
});

it("sends the receipt to the server and handles idempotent retry", async () => {
  const receipt = {} as Parameters<typeof savePayoutRecord>[1];
  mock.call.mockResolvedValueOnce({data:{id:"p",alreadySaved:false}});
  await savePayoutRecord("p", receipt);
  expect(mock.call).toHaveBeenLastCalledWith({id:"p",receipt});
  mock.call.mockResolvedValueOnce({data:{id:"p",alreadySaved:true}});
  await expect(savePayoutRecord("p", receipt)).rejects.toBeInstanceOf(PayoutAlreadyExistsError);
  mock.call.mockRejectedValueOnce({code:"functions/already-exists"});
  await expect(savePayoutRecord("p", receipt)).rejects.toBeInstanceOf(PayoutAlreadyExistsError);
});
