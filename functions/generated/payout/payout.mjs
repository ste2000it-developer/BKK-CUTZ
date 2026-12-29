// Generated from src/shared/domain/payout.ts; do not edit.
import { isVoidedTransaction } from "./transaction-status.mjs";
import { satang } from "./money.mjs";
                                 
              
                     
                      
                    
                     
                      
                      
                    
                   
                     
  

                                
                     
                     
                      
                    
                      
                    
  

                           
                        
                   
                 
                   
                  
                
  

                                 
             
                  
                 
                  
                
                           
  

                                     
                   
                 
  

                                      
                  
                  
                        
                           
                           
                          
                    
                          
                            
                        
                      
  

                                                                               
                     
  

                         
                               
                   
                     
                                            
                           
                       
                                
                   
                           
                           
                          
                          
                            
                    
                      
                               
                                         
                        
                                 
                      
                        
                                         
  

                               
                        
                     
                      
                    
                   
                     
                   
                           
                           
                          
                          
                            
                    
                       
                                
                                          
                         
                                  
                        
                                       
                      
                        
                         
                    
                       
                             
                             
                            
                      
                            
                              
                           
                        
     
                           
                 
                    
                      
  

export function createPayoutWriteData(
  cycle             ,
  row           ,
  paidBy                                                ,
)                  {
  const result                  = {
    payoutCycleId: cycle.payoutDateKey,
    payoutDate: cycle.payoutDateKey,
    periodStart: cycle.startKey,
    periodEnd: cycle.endKey,
    barberId: row.barberId,
    barberName: row.barberName,
    workDays: row.workDays,
    transactionCount: row.transactionCount,
    commissionAmount: row.commissionAmount,
    guaranteeAmount: row.guaranteeAmount,
    tipAmount: row.tipAmount,
    grossAmount: row.grossAmount ?? (row.commissionAmount + row.guaranteeAmount + row.tipAmount),
    currentAdvanceAmount: row.currentAdvanceAmount ?? 0,
    previousAdvanceCarryoverAmount: row.previousAdvanceCarryoverAmount ?? 0,
    advanceAmount: row.advanceAmount ?? 0,
    advanceCarryoverAmount: row.advanceCarryoverAmount ?? 0,
    advanceIds: row.advanceIds || (row.advances || []).map((a) => a.id),
    totalAmount: row.totalAmount,
    guaranteeBase: row.guaranteeBase,
    dailyBreakdown: row.dailyBreakdown.map((day) => {
      const item                                            = {
        dateKey: day.dateKey,
        branches: day.branches,
        transactionCount: day.transactionCount,
        commissionAmount: day.commissionAmount,
        guaranteeAmount: day.guaranteeAmount,
        tipAmount: day.tipAmount,
        advanceAmount: day.advanceAmount ?? 0,
        totalAmount: day.totalAmount,
      };
      if (day.grossTipAmount !== undefined) item.grossTipAmount = day.grossTipAmount;
      if (day.tipAdvanceAmount && day.tipAdvanceAmount > 0) item.tipAdvanceAmount = day.tipAdvanceAmount;
      return item;
    }),
    transactionIds: row.transactionIds,
    status: "paid",
    paidByUid: paidBy.uid || "",
    paidByEmail: paidBy.email || "",
  };

  if (row.advances.length) result.advanceDetails = row.advances.map(a => ({ id: a.id, dateKey: a.dateKey, amount: a.amount, reason: a.reason || "", note: a.note || "", type: a.type || "advance" }));
  if ((row.tipAdvanceAmount || 0) > 0) {
    result.grossTipAmount = row.grossTipAmount ?? row.tipAmount;
    result.tipAdvanceAmount = row.tipAdvanceAmount;
  }

  return result;
}

function pad2(value        )         {
  return String(value).padStart(2, "0");
}

export function toDateKey(date      )         {
  return [
    date.getFullYear(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
  ].join("-");
}

export function fromDateKey(value         )       {
  const key = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return new Date(NaN);
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return toDateKey(date) === key ? date : new Date(NaN);
}

export function getPayoutCycle(payoutDate      )              {
  let startDate      ;
  let endDate      ;

  if (payoutDate.getDate() === 1) {
    startDate = new Date(
      payoutDate.getFullYear(),
      payoutDate.getMonth() - 1,
      16,
    );
    endDate = new Date(
      payoutDate.getFullYear(),
      payoutDate.getMonth(),
      0,
    );
  } else {
    startDate = new Date(
      payoutDate.getFullYear(),
      payoutDate.getMonth(),
      1,
    );
    endDate = new Date(
      payoutDate.getFullYear(),
      payoutDate.getMonth(),
      15,
    );
  }

  return {
    payoutDateKey: toDateKey(payoutDate),
    startKey: toDateKey(startDate),
    endKey: toDateKey(endDate),
    payoutDate,
    startDate,
    endDate,
  };
}

export function getPayoutCycleForWorkDate(
  dateKey        ,
)                     {
  const workDate = fromDateKey(dateKey);

  if (!Number.isFinite(workDate.getTime())) {
    return null;
  }

  const payoutDate = workDate.getDate() <= 15
    ? new Date(workDate.getFullYear(), workDate.getMonth(), 16)
    : new Date(workDate.getFullYear(), workDate.getMonth() + 1, 1);

  return getPayoutCycle(payoutDate);
}

export function getGuaranteeBase(barberId        )         {
  return barberId === "barber01" ? 500 : 400;
}

// Use integer satang for financial arithmetic. A half-satang commission is rounded
// once per service; the existing 50% rate and ฿100 per-service cap are unchanged.
const baht = (v        ) => v / 100;
const addMoney = (a        , b        ) => baht(satang(a) + satang(b));

export function calculateTransactionCommission(transaction                   )         {
  if (isVoidedTransaction(transaction)) return 0;
  const services = Array.isArray(transaction.services) ? transaction.services : [];
  return baht(services.reduce((sum, service) => {
    const price = Number(service?.price ?? 0);
    if (!Number.isFinite(price) || price <= 0) return sum;
    return sum + Math.min(Math.round(satang(price) / 2), 10000);
  }, 0));
}

function getOrCreateBarberRow(
  rowsByBarber                                                                                                                                                                                                                                                                                                    ,
  barberId        ,
  barberName         ,
) {
  if (!rowsByBarber.has(barberId)) {
    rowsByBarber.set(barberId, {
      barberId,
      barberName: barberName || barberId,
      days: new Map(),
      transactionIds: [],
      advanceIds: [],
      advances: [],
    });
  }

  const row = rowsByBarber.get(barberId) ;

  if (barberName && (!row.barberName || row.barberName === barberId)) {
    row.barberName = barberName;
  }

  return row;
}

function getOrCreateDailyRow(
  barberRow                                               ,
  dateKey        ,
)                         {
  if (!barberRow.days.has(dateKey)) {
    barberRow.days.set(dateKey, {
      dateKey,
      worked: false,
      branches: new Set(),
      transactionCount: 0,
      commissionAmount: 0,
      guaranteeAmount: 0,
      tipAmount: 0,
      tipAdvanceAmount: 0,
      advanceAmount: 0,
      totalAmount: 0,
    });
  }

  return barberRow.days.get(dateKey) ;
}

                                   
              
                     
                      
                   
                  
                
                    
                  
                                      
  

export function buildPayoutRows(
  transactions                              ,
  attendance                             ,
  advances                                 = [],
  previousCarryovers                                   = [],
)              {
  const rowsByBarber = new Map 
           
         
                
                  
                          
                          
                         
                   
                        
                          
                     
                              
                                        
                       
                                
                     
                       
                        
     
   ();

  const seenTransactions = new Set        ();
  const seenAdvances = new Set        ();
  const sourceOrder = (a                                                         , b                                                         ) =>
    String(a.dateKey || "").localeCompare(String(b.dateKey || "")) || String(a.id || "").localeCompare(String(b.id || "")) || String(a.barberName || "").localeCompare(String(b.barberName || ""), "th");
  [...transactions].sort(sourceOrder).forEach((transaction) => {
    if (isVoidedTransaction(transaction)) return;

    const barberId = String(transaction.barberId || "").trim();
    const dateKey = String(transaction.dateKey || "").trim();

    if (!barberId || !Number.isFinite(fromDateKey(dateKey).getTime())) throw new Error("พบข้อมูลช่างหรือวันที่ขายไม่ถูกต้อง");
    if (transaction.id && seenTransactions.has(transaction.id)) throw new Error("พบเลขบิลซ้ำ กรุณาตรวจสอบข้อมูล");
    if (transaction.id) seenTransactions.add(transaction.id);

    const barberRow = getOrCreateBarberRow(
      rowsByBarber,
      barberId,
      transaction.barberName,
    );
    const day = getOrCreateDailyRow(barberRow, dateKey);

    day.worked = true;
    day.transactionCount += 1;
    day.commissionAmount = addMoney(day.commissionAmount, calculateTransactionCommission(transaction));
    day.tipAmount = addMoney(day.tipAmount, baht(satang(transaction.tipAmount ?? 0)));

    if (transaction.branchName) {
      day.branches.add(transaction.branchName);
    } else if (transaction.branchId) {
      day.branches.add(transaction.branchId);
    }

    if (transaction.id !== undefined) {
      barberRow.transactionIds.push(transaction.id);
    }
  });

  [...attendance].sort(sourceOrder).forEach((record) => {
    if (record.attended === false) return;
    const barberId = String(record.barberId || "").trim();
    const dateKey = String(record.dateKey || "").trim();

    if (!barberId || !Number.isFinite(fromDateKey(dateKey).getTime())) throw new Error("พบข้อมูลช่างหรือวันที่เข้างานไม่ถูกต้อง");

    const barberRow = getOrCreateBarberRow(
      rowsByBarber,
      barberId,
      record.barberName,
    );
    const day = getOrCreateDailyRow(barberRow, dateKey);

    day.worked = true;

    if (record.branchName) {
      day.branches.add(record.branchName);
    } else if (record.branchId) {
      day.branches.add(record.branchId);
    }
  });

  const carryoverByBarber = new Map                ();
  previousCarryovers.forEach((record) => {
    const barberId = String(record.barberId || "").trim();
    const amount = baht(satang(record.amount));
    if (!barberId || amount <= 0) return;

    carryoverByBarber.set(
      barberId,
      addMoney(carryoverByBarber.get(barberId) || 0, amount),
    );
    getOrCreateBarberRow(rowsByBarber, barberId);
  });

  [...advances].sort(sourceOrder).forEach((record) => {
    if (record.status === "cancelled" || record.status === "deducted") return;
    const barberId = String(record.barberId || "").trim();
    const dateKey = String(record.dateKey || "").trim();
    if (!barberId || !Number.isFinite(fromDateKey(dateKey).getTime())) throw new Error("พบข้อมูลช่างหรือวันที่เบิกไม่ถูกต้อง");
    if (record.id && seenAdvances.has(record.id)) throw new Error("พบเลขรายการเบิกซ้ำ กรุณาตรวจสอบข้อมูล");
    if (record.id) seenAdvances.add(record.id);
    const amt = baht(satang(record.amount));
    if (amt <= 0) throw new Error("พบยอดเบิกไม่ถูกต้อง กรุณาตรวจสอบข้อมูล");

    const barberRow = getOrCreateBarberRow(
      rowsByBarber,
      barberId,
      record.barberName,
    );

    const isTipAdvance = record.type === "tip";
    const advanceItem                    = {
      id: record.id || "",
      dateKey,
      amount: amt,
      reason: record.reason,
      note: record.note,
      type: isTipAdvance ? "tip" : "advance",
    };
    barberRow.advances.push(advanceItem);
    if (advanceItem.id) barberRow.advanceIds.push(advanceItem.id);

    if (dateKey) {
      const day = getOrCreateDailyRow(barberRow, dateKey);
      if (isTipAdvance) {
        day.tipAdvanceAmount = addMoney(day.tipAdvanceAmount || 0, amt);
      } else {
        day.advanceAmount = addMoney(day.advanceAmount, amt);
      }
    }
  });

  return Array.from(rowsByBarber.values())
    .map((barberRow)            => {
      const guaranteeBase = getGuaranteeBase(barberRow.barberId);

      const days = Array.from(barberRow.days.values())
        .filter(day => day.worked || day.advanceAmount > 0 || (day.tipAdvanceAmount || 0) > 0)
        .sort((a, b) => a.dateKey.localeCompare(b.dateKey));
      const daily = days.map(day => ({
        day,
        commission: satang(day.commissionAmount),
        guarantee: day.worked ? Math.max(0, satang(guaranteeBase) - satang(day.commissionAmount)) : 0,
        rawTip: satang(day.tipAmount),
        tipWithdrawal: satang(day.tipAdvanceAmount || 0),
        regularAdvance: satang(day.advanceAmount),
        netTip: Math.max(0, satang(day.tipAmount) - satang(day.tipAdvanceAmount || 0)),
      }));
      const sum = (get                                     ) => daily.reduce((total, d) => total + get(d), 0);
      const grossTipCents = sum(d => d.rawTip);
      const tipAdvanceCents = sum(d => d.tipWithdrawal);
      const netTipCents = Math.max(0, grossTipCents - tipAdvanceCents);
      // Match withdrawals against tips earned in the same payout period. First use
      // same-day tips, then apply any unmatched withdrawal to other earning days.
      // Source dates are retained; daily net payouts now reconcile to the period.
      let unmatchedTip = sum(d => d.netTip) - netTipCents;
      for (const d of daily) {
        const applied = Math.min(d.netTip, unmatchedTip);
        d.netTip -= applied;
        unmatchedTip -= applied;
      }
      const commissionCents = sum(d => d.commission);
      const guaranteeCents = sum(d => d.guarantee);
      const currentAdvanceCents = sum(d => d.regularAdvance) + Math.max(0, tipAdvanceCents - grossTipCents);
      const previousCarryCents = satang(carryoverByBarber.get(barberRow.barberId) || 0);
      const totalAdvanceDue = currentAdvanceCents + previousCarryCents;
      const grossCents = commissionCents + guaranteeCents + netTipCents;
      const deductedCents = Math.min(grossCents, totalAdvanceDue);
      let remaining = deductedCents;
      const dailyBreakdown                         = daily.map(d => {
        const gross = d.commission + d.guarantee + d.netTip;
        const applied = Math.min(gross, remaining);
        remaining -= applied;
        const item                       = {
          dateKey: d.day.dateKey, worked: d.day.worked, branches: Array.from(d.day.branches),
          transactionCount: d.day.transactionCount, commissionAmount: baht(d.commission),
          guaranteeAmount: baht(d.guarantee), tipAmount: baht(d.netTip),
          advanceAmount: baht(applied), totalAmount: baht(gross - applied),
        };
        if (d.rawTip !== d.netTip || (d.rawTip > 0 && d.tipWithdrawal > 0)) item.grossTipAmount = baht(d.rawTip);
        if (d.tipWithdrawal > 0) item.tipAdvanceAmount = baht(d.tipWithdrawal);
        Object.assign(d.day, { commissionAmount: item.commissionAmount, guaranteeAmount: item.guaranteeAmount,
          tipAmount: item.tipAmount, advanceAmount: item.advanceAmount, totalAmount: item.totalAmount });
        return item;
      });
      const totals = {
        workDays: days.filter(d => d.worked).length,
        transactionCount: days.reduce((n, d) => n + d.transactionCount, 0),
        commissionAmount: baht(commissionCents), guaranteeAmount: baht(guaranteeCents),
      };
      const grossTipAmount = baht(grossTipCents);
      const totalTipAdvance = baht(tipAdvanceCents);
      const netTipAmount = baht(netTipCents);
      const currentAdvanceAmount = baht(currentAdvanceCents);
      const previousAdvanceCarryoverAmount = baht(previousCarryCents);
      const grossAmount = baht(grossCents);
      const advanceAmount = baht(deductedCents);
      const advanceCarryoverAmount = baht(totalAdvanceDue - deductedCents);
      const totalAmount = baht(grossCents - deductedCents);

      return {
        ...barberRow,
        workDays: totals.workDays,
        transactionCount: totals.transactionCount,
        commissionAmount: totals.commissionAmount,
        guaranteeAmount: totals.guaranteeAmount,
        grossTipAmount,
        tipAdvanceAmount: totalTipAdvance,
        tipAmount: netTipAmount,
        grossAmount,
        currentAdvanceAmount: Math.round(currentAdvanceAmount * 100) / 100,
        previousAdvanceCarryoverAmount: Math.round(previousAdvanceCarryoverAmount * 100) / 100,
        advanceAmount: Math.round(advanceAmount * 100) / 100,
        advanceCarryoverAmount: Math.round(advanceCarryoverAmount * 100) / 100,
        totalAmount,
        guaranteeBase,
        dailyBreakdown,
      };
    })
    .sort((first, second) =>
      String(first.barberName).localeCompare(String(second.barberName), "th"),
    );
}

/** A paid period is an immutable receipt, not a fresh payroll calculation. */
export function usePaidPayoutSnapshots(
  currentRows                      ,
  paidRecords                                              ,
)              {
  const result = new Map(currentRows.map(row => [row.barberId, row]));
  for (const [barberId, record] of paidRecords) {
    if (record.status && record.status !== "paid") continue;
    let incomplete = false;
    const amount = (key        , source = record, fallback = 0) => {
      if (source[key] === undefined || source[key] === null) { incomplete = true; return fallback; }
      try { return baht(satang(source[key])); } catch { incomplete = true; return fallback; }
    };
    const optional = (key        , fallback = 0) => record[key] == null ? fallback : amount(key);
    const count = (key        , source = record) => {
      const value = source[key];
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) { incomplete = true; return 0; }
      return value;
    };
    const total = Number(record.totalAmount);
    if (record.totalAmount == null || !Number.isFinite(total)) throw new Error("พบยอดจ่ายที่บันทึกไว้ไม่ถูกต้อง กรุณาตรวจสอบประวัติ");
    if (total < 0) incomplete = true; // historical negative balance was debt, not cash paid
    const totalAmount = baht(satang(Math.max(0, total)));
    const commissionAmount = amount("commissionAmount"), guaranteeAmount = amount("guaranteeAmount");
    const tipAmount = amount("tipAmount"), advanceAmount = amount("advanceAmount");
    const dailyBreakdown                         = [];
    if (Array.isArray(record.dailyBreakdown)) {
      for (const d of record.dailyBreakdown) {
        if (!d || typeof d !== "object" || !Number.isFinite(fromDateKey(d.dateKey).getTime())) { incomplete = true; continue; }
        const commission = amount("commissionAmount", d), guarantee = amount("guaranteeAmount", d);
        const transactionCount = count("transactionCount", d);
        const item                       = {
          dateKey: d.dateKey, worked: transactionCount > 0 || commission > 0 || guarantee > 0,
          branches: Array.isArray(d.branches) ? d.branches.filter((b         )              => typeof b === "string") : [],
          transactionCount, commissionAmount: commission, guaranteeAmount: guarantee,
          tipAmount: amount("tipAmount", d), advanceAmount: d.advanceAmount == null ? 0 : amount("advanceAmount", d),
          totalAmount: amount("totalAmount", d),
        };
        if (d.grossTipAmount != null) item.grossTipAmount = amount("grossTipAmount", d);
        if (d.tipAdvanceAmount != null) item.tipAdvanceAmount = amount("tipAdvanceAmount", d);
        dailyBreakdown.push(item);
      }
    } else incomplete = true;
    const monetaryFields = ["commissionAmount", "guaranteeAmount", "tipAmount", "advanceAmount", "totalAmount"]         ;
    const summary = { commissionAmount, guaranteeAmount, tipAmount, advanceAmount, totalAmount };
    if (monetaryFields.some(k => dailyBreakdown.reduce((n, d) => n + satang(d[k]), 0) !== satang(summary[k]))) incomplete = true;
    const advances                      = Array.isArray(record.advanceDetails) ? record.advanceDetails
      .filter(a => a && typeof a.id === "string" && Number.isFinite(fromDateKey(a.dateKey).getTime()))
      .map(a => ({ id: a.id, dateKey: a.dateKey, amount: amount("amount", a), reason: typeof a.reason === "string" ? a.reason : "",
        note: typeof a.note === "string" ? a.note : "", type: a.type === "tip" ? "tip" : "advance" })) : [];
    const ids = (v         ) => Array.isArray(v) ? v.filter((i)              => typeof i === "string") : [];
    const workDays = count("workDays"), transactionCount = count("transactionCount");
    result.set(barberId, {
      barberId, barberName: typeof record.barberName === "string" && record.barberName ? record.barberName : barberId,
      days: new Map(dailyBreakdown.map(d => [d.dateKey, { ...d, branches: new Set(d.branches) }])),
      transactionIds: ids(record.transactionIds), advanceIds: ids(record.advanceIds), advances,
      workDays, transactionCount, ...summary,
      grossTipAmount: optional("grossTipAmount", tipAmount), tipAdvanceAmount: optional("tipAdvanceAmount"),
      grossAmount: optional("grossAmount", addMoney(addMoney(commissionAmount, guaranteeAmount), tipAmount)),
      currentAdvanceAmount: optional("currentAdvanceAmount"), previousAdvanceCarryoverAmount: optional("previousAdvanceCarryoverAmount"),
      advanceCarryoverAmount: optional("advanceCarryoverAmount", Math.max(0, -total)),
      guaranteeBase: optional("guaranteeBase", getGuaranteeBase(barberId)),
      dailyBreakdown: dailyBreakdown.sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
      snapshotIncomplete: incomplete,
    });
  }
  return [...result.values()].sort((a, b) => a.barberName.localeCompare(b.barberName, "th"));
}

                                                                                                                                                                                          

export function getPreviousPayoutCarryovers(
  payouts                                ,
  currentPayoutCycleId        ,
)                          {
  const latestByBarber = new Map                             ();

  payouts.forEach((record) => {
    if (record.status && record.status !== "paid") return;

    const barberId = String(record.barberId || "").trim();
    const cycleId = String(record.payoutCycleId || record.payoutDate || "").trim();
    if (!barberId || !cycleId || cycleId >= currentPayoutCycleId) return;

    const existing = latestByBarber.get(barberId);
    const existingCycle = String(existing?.payoutCycleId || existing?.payoutDate || "");
    if (!existing || cycleId > existingCycle) latestByBarber.set(barberId, record);
  });

  return Array.from(latestByBarber.entries())
    .map(([barberId, record]) => {
      const explicit = record.advanceCarryoverAmount == null ? NaN : Number(record.advanceCarryoverAmount);
      const legacyNegative = Math.max(0, -Number(record.totalAmount || 0));
      const amount = Number.isFinite(explicit) ? Math.max(0, explicit) : legacyNegative;
      return { barberId, amount: Math.round(amount * 100) / 100 };
    })
    .filter((item) => item.amount > 0);
}


