"use strict";
const assert=require("node:assert/strict");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore,Timestamp}=require("firebase-admin/firestore");
const {getAuth}=require("firebase-admin/auth");
const {bangkokDate}=require("./cash-day");
async function main() {
  const {PROJECT,requireLocalDemo}=await import("../acceptance/safety.mjs");
  requireLocalDemo();
  const app=initializeApp({projectId:PROJECT},"acceptance-seed"),db=getFirestore(app),auth=getAuth(app);
  try{
    assert.equal((await db.listCollections()).length,0,"Acceptance fixture needs a new empty emulator");
    assert.equal((await auth.listUsers()).users.length,0);
    const password="AcceptanceDemoOnly123!";
    const branch="acceptance-one",other="acceptance-two",barber="acceptance-barber",group="acceptance-group";
    const profiles=[
      ["acceptance-cashier",{active:true,role:"branch",branchId:branch}],
      ["acceptance-other",{active:true,role:"branch",branchId:other}],
      ["acceptance-admin",{active:true,role:"admin"}],
      ["acceptance-disabled",{active:false,role:"branch",branchId:branch}],
    ];
    for(const [uid,profile] of profiles) {
      const email=uid+"@example.com";
      await auth.createUser({uid,email,password,emailVerified:true});
      await db.collection("users").doc(uid).set({...profile,email});
    }
    const calc=await import("./generated/payout/payout.mjs"),today=bangkokDate(new Date());
    const payKey=today.slice(0,8)+(Number(today.slice(-2))>=16?"16":"01"),cycle=calc.getPayoutCycle(calc.fromDateKey(payKey)),past=cycle.endKey;
    const common={branchId:branch,branchName:"Acceptance One",barberId:barber,barberName:"Acceptance Barber",dateKey:past};
    const stamp=Timestamp.fromDate(new Date(past+"T06:00:00.000Z"));
    await Promise.all([
      db.collection("branches").doc(branch).set({name:"Acceptance One",serviceGroup:group,active:true}),
      db.collection("branches").doc(other).set({name:"Acceptance Two",serviceGroup:group,active:true}),
      db.collection("barbers").doc(barber).set({name:common.barberName,pin:"1234",active:true}),
      db.collection("services").doc("acceptance-cut").set({name:"Cut",groupId:group,serviceCode:"haircut",type:"fixed",price:100,active:true}),
      db.collection("transactions").doc("acceptance-historical-sale").set({id:"acceptance-historical-sale",...common,serviceGroup:group,
        services:[{id:"acceptance-cut",serviceCode:"haircut",name:"Cut",type:"fixed",price:200,basePrice:200}],
        total:200,serviceTotal:200,tipAmount:25,grandTotal:225,paymentMethod:"scan",source:"pos",createdAt:stamp.toDate().toISOString(),createdAtServer:stamp}),
      db.collection("barber_attendance").doc(past+"_"+branch+"_"+barber).set({...common,attended:true,active:false,checkInAt:stamp,checkOutAt:stamp,updatedAt:stamp,checkInMethod:"pin"}),
    ]);
    // No active FCM devices are created; push callable must never send real notifications.
    console.log("Acceptance fixture ready: 4 synthetic accounts, 2 branches, historical completed cycle "+payKey);
  }finally{await db.terminate();await deleteApp(app);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
