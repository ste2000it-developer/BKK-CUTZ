"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createSaleStore } = require("./pos-sale-firestore");
const { closeStore } = require("./cash-closing");
const { recordPosSale } = require("./pos-sale");
const { mutateCash } = require("./cash-mutations");
const { bangkokDate } = require("./cash-day");

test("real Firestore transactions serialize closing against sale, void, expense and tip writes", { timeout: 120000 }, async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^(127\.0\.0\.1|localhost):\d+$/);
  const app = initializeApp({ projectId:"demo-bkk-cutz-security" }, "cash-closing-integration");
  const db = getFirestore(app), store = createSaleStore(db), now = new Date(), dateKey = bangkokDate(now);
  const ref = (c,i) => db.collection(c).doc(i);
  try {
    for (const kind of ["sale","void","expense","tip"]) {
      const branchId="race-"+kind, uid="user-"+kind, barberId="barber-"+kind, serviceId="cut-"+kind,
        id="txn-"+kind, dayId=branchId+"_"+dateKey, attendanceId=dateKey+"_"+branchId+"_"+barberId;
      const scope={branchId,dateKey};const common={...scope,branchName:"Branch "+kind,barberId,barberName:"Barber"};
      const seed=[
        ["users",uid,{active:true,role:"branch",branchId}],
        ["branches",branchId,{active:true,name:common.branchName,serviceGroup:"g"}],
        ["barbers",barberId,{active:true,name:"Barber"}],
        ["barber_presence",barberId,{...common,active:true,checkInAt:FieldValue.serverTimestamp()}],
        ["barber_attendance",attendanceId,{...common,active:true,attended:true,checkInAt:FieldValue.serverTimestamp()}],
        ["services",serviceId,{active:true,groupId:"g",serviceCode:"haircut",type:"fixed",name:"Cut",price:100}],
      ];
      const sale={id,...common,serviceGroup:"g",services:[{id:serviceId,serviceCode:"haircut",type:"fixed",name:"Cut",price:100,basePrice:100}],
        total:100,serviceTotal:100,grandTotal:100,tipAmount:0,paymentMethod:"cash",slipStoragePath:null,createdAt:now.toISOString(),source:"pos"};
      const expense={id,...common,amount:20,reason:"Supplies",note:"",createdAt:now.toISOString(),source:"pos"};
      const tip={...expense,amount:10,type:"tip",status:"active",createdByUid:uid,createdByEmail:""};
      const initial=kind==="void"?100:0;
      const data={...scope,closerId:barberId,closerName:"Barber",actualCash:initial,summary:{branchId,businessDate:dateKey,cashSales:initial,shopExpenses:0,cashTipWithdrawals:0,expectedCash:initial}};
      const params={uid,db:store,now:()=>now,serverTimestamp:()=>FieldValue.serverTimestamp()};
      const collection=kind==="expense"?"shop_expenses":kind==="tip"?"barber_advances":"transactions";
      const cleanup=async()=>{
        const audits=await db.collection("cash_mutation_audit").where("recordId","==",id).get();
        await Promise.all([...seed.map(([c,i])=>ref(c,i).delete()),ref(collection,id).delete(),ref("daily_closings",dayId).delete(),
          ref("cash_day_guards",dayId).delete(),ref("payout_source_guards",barberId).delete(),ref("admin_notifications","store-closed_"+dayId).delete(),...audits.docs.map(d=>d.ref.delete())]);
      };
      try {
        await cleanup();
        await Promise.all(seed.map(([c,i,row])=>ref(c,i).set(row)));
        if(kind==="void") await recordPosSale({...params,data:sale,verifySlip:async()=>{}});
        const mutate=()=>kind==="sale"?recordPosSale({...params,data:sale,verifySlip:async()=>{}}):
          mutateCash({...params,data:kind==="void"?{action:"voidSale",id,barberId,barberName:"Barber",reason:"Mistake"}:
            {action:kind==="expense"?"saveExpense":"saveAdvance",record:kind==="expense"?expense:tip}});
        const [m,c]=await Promise.allSettled([mutate(),closeStore({...params,data})]);
        assert.equal([m,c].filter(r=>r.status==="fulfilled").length,1,kind+": "+JSON.stringify([m,c]));
        const row=await ref(collection,id).get(), closing=await ref("daily_closings",dayId).get();
        if(c.status==="fulfilled"){
          assert.equal(closing.data().expectedCash,initial);
          assert.equal((await ref("barber_presence",barberId).get()).data().active,false);
          if(kind==="void")assert.notEqual(row.data().status,"voided");else assert.equal(row.exists,false);
          await assert.rejects(mutate(),{code:"failed-precondition"});
        }else{
          assert.equal(closing.exists,false);
          assert.equal((await ref("barber_presence",barberId).get()).data().active,true);
          assert.equal(row.exists,true);
          if(kind==="void")assert.equal(row.data().status,"voided");
          const fresh=kind==="sale"?{cashSales:100,shopExpenses:0,cashTipWithdrawals:0,expectedCash:100}:
            kind==="expense"?{cashSales:0,shopExpenses:20,cashTipWithdrawals:0,expectedCash:-20}:
            kind==="tip"?{cashSales:0,shopExpenses:0,cashTipWithdrawals:10,expectedCash:-10}:
            {cashSales:0,shopExpenses:0,cashTipWithdrawals:0,expectedCash:0};
          await closeStore({...params,data:{...data,summary:{...data.summary,...fresh}}});
          assert.equal((await ref("daily_closings",dayId).get()).data().expectedCash,fresh.expectedCash);
        }
      } finally { await cleanup(); }
    }
  } finally { await deleteApp(app); }
});
