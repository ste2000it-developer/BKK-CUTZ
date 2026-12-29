import { describe, it, expect } from "vitest";
import { parseAdjustmentBaht, parseAdjustmentTarget, sourceAmountToSatang } from "./financial-adjustments";
describe("financial adjustment amount",()=>{
  it("parses exact satang and zero without floating point math",()=>{
    expect(parseAdjustmentBaht("12.34")).toBe(1234);
    expect(parseAdjustmentBaht("12.3")).toBe(1230);
    expect(parseAdjustmentBaht("0")).toBe(0);
    expect(parseAdjustmentBaht("100000000.00")).toBe(10000000000);
  });
  it("rejects malformed, over-limit and negative inputs",()=>{
    for(const input of ["","1.001","-1","1e3","1,000","100000000.01","NaN","Infinity"]) expect(parseAdjustmentBaht(input)).toBeNull();
    for(const input of [null,"100",NaN,-1,1.001]) expect(sourceAmountToSatang(input)).toBeNull();
  });
  it("uses only complete canonical closed or paid sources",()=>{
    const row={branchId:"one",branchName:"One",dateKey:"2026-12-25",actualCash:100};
    expect(parseAdjustmentTarget("cash","one_2026-12-25","2026-12-25",row)?.originalSatang).toBe(10000);
    expect(parseAdjustmentTarget("cash","other_2026-12-25","2026-12-25",row)).toBeNull();
    expect(parseAdjustmentTarget("cash","one_2026-12-25","2026-12-25",{...row,businessDate:"2026-12-24"})).toBeNull();
    const payout={barberId:"b",payoutCycleId:"2026-12-16",status:"paid",totalAmount:400};
    expect(parseAdjustmentTarget("payout","2026-12-16_b","2026-12-16",payout)?.originalSatang).toBe(40000);
    expect(parseAdjustmentTarget("payout","2026-12-16_b","2026-12-16",{...payout,status:"pending"})).toBeNull();
  });
});
