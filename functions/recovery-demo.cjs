"use strict";
const assert=require("node:assert/strict");
const { readFileSync, writeFileSync }=require("node:fs");
const { initializeApp, deleteApp }=require("firebase-admin/app");
const { getAuth }=require("firebase-admin/auth");
const { getFirestore, FieldValue, Timestamp, GeoPoint, DocumentReference }=require("firebase-admin/firestore");
const { getStorage }=require("firebase-admin/storage");
const { createSaleStore }=require("./pos-sale-firestore");
const { recordPosSale, validateSlipMetadata, checkoutRequestHash }=require("./pos-sale");
const { reviewPendingPosSale }=require("./pending-sale-review");
const { mutateCash }=require("./cash-mutations");
const { closeStore }=require("./cash-closing");
const { recordPayout }=require("./record-payout");
const { adjustFinance }=require("./financial-adjustments");
const COLLECTIONS=["users","branches","barbers","services","barber_presence","barber_attendance","transactions",
  "shop_expenses","barber_advances","daily_closings","cash_day_guards","cash_mutation_audit","barber_payouts",
  "payout_source_guards","financial_adjustments","financial_adjustment_decisions","financial_adjustment_heads",
  "pending_sale_reviews","pending_sale_resolutions","pending_sale_payloads","pending_sale_paid_claims","pending_sale_paid_open","late_sale_reconciliations",
  "admin_notifications","admin_push_devices","reader_scans","reader_results"];
const DAY="2026-12-10", PAY_DATE="2026-12-16", BRANCH="recovery-branch", BARBER="recovery-barber",
  ADMIN="recovery-admin", CASHIER="recovery-cashier", SERVICE="recovery-cut", BRANCH_NAME="Recovery Example",
  BARBER_NAME="Demo Barber", GROUP="recovery-services", CASH_ID="recovery-cash", SCAN_ID="recovery-scan",
  CLOSE_ID=BRANCH+"_"+DAY, ATTENDANCE_ID=DAY+"_"+BRANCH+"_"+BARBER, PAY_ID=PAY_DATE+"_"+BARBER,
  ADJUST_ID="12345678-1234-4123-8123-123456789abc", PAY_ADJUST_ID="12345678-1234-4123-8123-123456789abd";
const dayNow=new Date(DAY+"T06:00:00.000Z"),payNow=new Date("2026-12-25T06:00:00.000Z");
const password="DemoRecoveryOnly123!";
const email=(uid)=>uid+"@example.com";
const field=(type)=>FieldValue.serverTimestamp();
const slipPath="payment_slips/"+BRANCH+"/"+DAY+"/"+SCAN_ID+".jpg";
// Synthetic payload only. We validate byte integrity and metadata, not visual image decoding.
const slipBytes=Buffer.from("BKK-CUTZ RECOVERY DRILL - SYNTHETIC SLIP","utf8");
const common={branchId:BRANCH,branchName:BRANCH_NAME,barberId:BARBER,barberName:BARBER_NAME,dateKey:DAY};
const line={id:SERVICE,serviceCode:"haircut",name:"Haircut",type:"fixed",price:100,basePrice:100};
const sale=(scan=false)=>({id:scan?SCAN_ID:CASH_ID,...common,serviceGroup:GROUP,services:[line],serviceTotal:100,
  total:100,tipAmount:scan?30:0,grandTotal:scan?130:100,paymentMethod:scan?"scan":"cash",
  slipStoragePath:scan?slipPath:null,createdAt:dayNow.toISOString(),source:"pos"});
const pendingSale={...sale(),id:"recovery-pending-sale"};
const pendingRequest={action:"request",sale:pendingSale};
const pendingCancel={action:"cancel",id:pendingSale.id,checkoutRequestHash:checkoutRequestHash(pendingSale),
  disposition:"not_received",reason:"Demo recovery: no payment was received",confirmed:true};
const paidSale={...sale(),id:"recovery-paid-unrecorded"};
const paidRequest={action:"request",sale:paidSale};
const paidMark={action:"markPaid",id:paidSale.id,checkoutRequestHash:checkoutRequestHash(paidSale),
  verifiedSatang:10000,evidence:"Demo received money, closed receipt remains unchanged",confirmed:true};
const paidRecover={action:"recoverPaid",id:paidSale.id,checkoutRequestHash:checkoutRequestHash(paidSale)};
const lateSale={...sale(),id:"recovery-late-reconciled"};
const lateHash=checkoutRequestHash(lateSale),lateRequest={action:"request",sale:lateSale};
const lateMark={action:"markPaid",id:lateSale.id,checkoutRequestHash:lateHash,verifiedSatang:10000,evidence:"Demo received cash",confirmed:true};
const latePost={action:"reconcileLate",id:lateSale.id,checkoutRequestHash:lateHash,cashHandling:"separate_cash",
  cashEvidence:"Demo separate cash proof",serviceEvidence:"Demo original service checked",payoutMode:"paid_no_difference",
  payoutAdjustmentId:"",extraPaidSatang:0,payrollEvidence:"Demo guarantee already covers service, verified",confirmed:true};
const expense={id:"recovery-expense",...common,amount:20,reason:"Demo supplies",note:"",createdAt:dayNow.toISOString(),source:"pos"};
const tip={...expense,id:"recovery-tip",amount:10,reason:"",type:"tip",status:"active",createdByUid:CASHIER,createdByEmail:""};
const advance={...expense,id:"recovery-advance",branchId:"",branchName:"",amount:50,reason:"Demo advance",source:"admin",
  type:"advance",status:"active",createdByUid:ADMIN,createdByEmail:email(ADMIN)};
const closing={branchId:BRANCH,dateKey:DAY,closerId:BARBER,closerName:BARBER_NAME,actualCash:70,
  summary:{branchId:BRANCH,businessDate:DAY,cashSales:100,shopExpenses:20,cashTipWithdrawals:10,expectedCash:70}};
const cashAdjustment={action:"request",id:ADJUST_ID,targetType:"cash",targetId:CLOSE_ID,expectedVersion:0,
  beforeSatang:7000,afterSatang:7500,reason:"Demo recount",evidenceRef:"DEMO-COUNT-01"};
const payAdjustment={action:"request",id:PAY_ADJUST_ID,targetType:"payout",targetId:PAY_ID,expectedVersion:0,
  beforeSatang:37000,afterSatang:37500,reason:"Demo paid-amount correction",evidenceRef:"DEMO-PAY-01"};
const approve=(id)=>({action:"decide",id,decision:"approved",note:""});
const createdUsers=[{uid:ADMIN,email:email(ADMIN),password,emailVerified:true,displayName:"Demo Admin"},
  {uid:CASHIER,email:email(CASHIER),password,emailVerified:true,displayName:"Demo Cashier"}];

function canonical(v){
  if(v===null)return ["null"];
  if(v instanceof Timestamp)return ["timestamp",v.seconds,v.nanoseconds];
  if(v instanceof GeoPoint)return ["geopoint",v.latitude,v.longitude];
  if(v instanceof DocumentReference)return ["reference",v.path];
  if(Buffer.isBuffer(v)||v instanceof Uint8Array)return ["bytes",Buffer.from(v).toString("base64")];
  if(Array.isArray(v))return ["array",v.map(canonical)];
  if(typeof v==="number")return ["number",String(v)];
  if(["string","boolean"].includes(typeof v))return [typeof v,v];
  if(v&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype)
    return ["map",Object.keys(v).sort().map(k=>[k,canonical(v[k])])];
  throw new Error("Unexpected fixture field type: "+typeof v);
}
async function main(){
  const { DEMO_PROJECT,safeDemoEnvironment,sha256 }=await import("../scripts/recovery-artifact.mjs");
  safeDemoEnvironment();
  const mode=process.argv[2],baseline=process.env.BKK_RECOVERY_BASELINE;
  assert.ok(["seed","verify"].includes(mode)&&baseline,"Run through scripts/recovery-rehearsal.mjs only");
  const app=initializeApp({projectId:DEMO_PROJECT,storageBucket:DEMO_PROJECT+".appspot.com"},"recovery-demo");
  const db=getFirestore(app),auth=getAuth(app),bucket=getStorage(app).bucket(),store=createSaleStore(db);
  const doc=(collection,id)=>db.collection(collection).doc(id);
  const params=(uid=CASHIER,now=dayNow)=>({uid,email:email(uid),db:store,now:()=>now,serverTimestamp:field});
  const sell=async(data)=>recordPosSale({...params(),data,verifySlip:async row=>{
    const [metadata]=await bucket.file(row.slipStoragePath).getMetadata();validateSlipMetadata(row,metadata);
  }});
  const review=(data,uid=CASHIER)=>reviewPendingPosSale({...params(uid),data});
  const mutate=(action,uid=CASHIER)=>mutateCash({...params(uid),data:action});
  const pay=async()=>{
    const calc=await import("./generated/payout/payout.mjs");
    const records=async(name)=>(await db.collection(name).where("barberId","==",BARBER).get()).docs.map(d=>({...d.data(),id:d.id}));
    const [transactions,attendance,advances]=await Promise.all(["transactions","barber_attendance","barber_advances"].map(records));
    const cycle=calc.getPayoutCycle(calc.fromDateKey(PAY_DATE)),row=calc.buildPayoutRows(transactions,attendance,advances)[0];
    assert.equal(row.totalAmount,370);
    const receipt=calc.createPayoutWriteData(cycle,row,{uid:ADMIN,email:email(ADMIN)});
    return recordPayout({...params(ADMIN,payNow),data:{id:PAY_ID,receipt}});
  };
  const adjust=data=>adjustFinance({...params(ADMIN,payNow),data});
  async function snapshot(){
    const docs=[];
    async function scanCollection(collection){
      for(const ref of await collection.listDocuments()){
        const item=await ref.get();
        if(item.exists)docs.push({path:ref.path,sha256:sha256(JSON.stringify(canonical(item.data())))});
        for(const child of await ref.listCollections())await scanCollection(child);
      }
    }
    for(const collection of await db.listCollections())await scanCollection(collection);
    docs.sort((a,b)=>a.path.localeCompare(b.path));
    for(const collection of COLLECTIONS)assert.ok(docs.some(d=>d.path.startsWith(collection+"/")),"Missing fixture collection: "+collection);
    const users=[];let token;
    do{
      const page=await auth.listUsers(1000,token);
      users.push(...page.users.map(user=>({uid:user.uid,email:user.email||"",emailVerified:user.emailVerified,disabled:user.disabled,
        displayName:user.displayName||"",customClaims:user.customClaims||{},providers:user.providerData.map(p=>({providerId:p.providerId,uid:p.uid})).sort((a,b)=>a.providerId.localeCompare(b.providerId))})));
      token=page.pageToken;
    }while(token);
    users.sort((a,b)=>a.uid.localeCompare(b.uid));
    assert.deepEqual(users.map(u=>u.uid),[ADMIN,CASHIER]);
    const [files]=await bucket.getFiles();
    const objects=[];
    for(const file of files){
      const [[bytes],[metadata]]=await Promise.all([file.download(),file.getMetadata()]);
      objects.push({path:file.name,sha256:sha256(bytes),bytes:bytes.length,contentType:metadata.contentType||"",
        metadata:canonical(metadata.metadata||{})});
    }
    objects.sort((a,b)=>a.path.localeCompare(b.path));
    assert.equal(objects.length,1);assert.equal(objects[0].path,slipPath);
    return {docs,auth:sha256(JSON.stringify(canonical(users))),userCount:users.length,objects};
  }
  async function seed(){
    assert.equal((await db.listCollections()).length,0,"Expected a new empty recovery emulator");
    assert.equal((await auth.listUsers()).users.length,0,"Expected no existing demo accounts");
    for(const user of createdUsers)await auth.createUser(user);
    await auth.setCustomUserClaims(ADMIN,{demoRecovery:true});
    const stamp=Timestamp.fromDate(dayNow);
    const presence={...common,active:true,checkInAt:stamp,checkInMethod:"pin"};
    await Promise.all([
      doc("users",ADMIN).set({role:"admin",active:true,email:email(ADMIN)}),
      doc("users",CASHIER).set({role:"branch",active:true,branchId:BRANCH,email:email(CASHIER)}),
      doc("branches",BRANCH).set({active:true,name:BRANCH_NAME,serviceGroup:GROUP}),
      doc("barbers",BARBER).set({active:true,name:BARBER_NAME,pin:"1234"}),
      doc("services",SERVICE).set({active:true,groupId:GROUP,name:line.name,type:"fixed",serviceCode:"haircut",price:100}),
      doc("barber_presence",BARBER).set(presence),
      doc("barber_attendance",ATTENDANCE_ID).set({...presence,attended:true}),
      doc("admin_push_devices","demo-disabled").set({uid:ADMIN,active:false,platform:"demo"}),
      doc("reader_scans","demo-reader-historical").set({branchId:BRANCH,scanId:"demo-reader-historical",createdAt:stamp}),
      doc("reader_results","demo-reader-historical").set({branchId:BRANCH,status:"success",createdAt:stamp}),
      // Prove native export preserves nested data and Firestore-specific field types as well.
      doc("branches",BRANCH).collection("recovery_fixture").doc("types").set({at:stamp,coords:new GeoPoint(0,0),
        bytes:Buffer.from("demo"),reference:doc("services",SERVICE),nested:{values:[null,true,1.23,"example"]}}),
    ]);
    const scan=sale(true);
    const custom={transactionId:scan.id};
    for(const key of ["branchId","barberId","barberName","serviceTotal","tipAmount","grandTotal","paymentMethod","createdAt"])custom[key]=String(scan[key]);
    await bucket.file(slipPath).save(slipBytes,{resumable:false,metadata:{contentType:"image/jpeg",metadata:custom}});
    assert.equal((await sell(sale())).alreadySaved,false);
    assert.equal((await sell(scan)).alreadySaved,false);
    assert.equal((await review(pendingRequest)).status,"pending");
    assert.equal((await review(pendingCancel,ADMIN)).status,"cancelled");
    await assert.rejects(sell(pendingSale),{code:"failed-precondition",message:/แอดมินอนุมัติยกเลิกบิลค้าง/});
    await mutate({action:"saveExpense",record:expense});
    await mutate({action:"saveAdvance",record:tip});
    await mutate({action:"saveAdvance",record:advance},ADMIN);
    assert.equal((await closeStore({...params(),data:closing})).alreadyClosed,false);
    assert.equal((await pay()).alreadySaved,false);
    // Historical paid exception is recorded separately AFTER existing close/payout.
    assert.equal((await review(paidRequest)).status,"pending");
    assert.equal((await review(paidMark,ADMIN)).status,"paid_pending");
    await assert.rejects(sell(paidSale),{code:"failed-precondition",message:/แอดมินรับช่วงบิล/});
    for(const correction of [cashAdjustment,payAdjustment]){
      assert.equal((await adjust(correction)).alreadySaved,false);
      assert.equal((await adjust(approve(correction.id))).alreadySaved,false);
    }
    assert.equal((await review(lateRequest)).status,"pending");
    assert.equal((await review(lateMark,ADMIN)).status,"paid_pending");
    assert.equal((await review(latePost,ADMIN)).status,"reconciled");
    const data=await snapshot();
    writeFileSync(baseline,JSON.stringify(data),{mode:0o600,flag:"wx"});
    console.log("Seed verified:",data.docs.length,"Firestore documents;",data.userCount,"Auth accounts;",data.objects.length,"slip objects");
  }
  async function verify(){
    const expected=JSON.parse(readFileSync(baseline,"utf8"));
    assert.deepEqual(await snapshot(),expected,"Restored data differs from pre-export fingerprint");
    const [bytes]=await bucket.file(slipPath).download();assert.deepEqual(bytes,slipBytes);
    const [metadata]=await bucket.file(slipPath).getMetadata();validateSlipMetadata(sale(true),metadata);
    for(const user of createdUsers){
      // Only the local Auth emulator can receive these synthetic credentials.
      const response=await fetch("http://"+process.env.FIREBASE_AUTH_EMULATOR_HOST+"/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({email:user.email,password:user.password,returnSecureToken:true}),
      });
      assert.ok(response.ok,"Restored demo account cannot sign in");
      const result=await response.json();
      assert.equal(result.localId,user.uid);assert.ok(result.idToken);
      assert.equal((await doc("users",user.uid).get()).data().active,true);
    }
    assert.equal((await sell(sale())).alreadySaved,true);
    assert.equal((await sell(sale(true))).alreadySaved,true);
    assert.equal((await review(pendingRequest)).status,"cancelled");
    assert.equal((await review(pendingCancel,ADMIN)).status,"cancelled");
    await assert.rejects(sell(pendingSale),{code:"failed-precondition",message:/แอดมินอนุมัติยกเลิกบิลค้าง/});
    assert.equal((await doc("transactions",pendingSale.id).get()).exists,false);
    assert.equal((await closeStore({...params(),data:closing})).alreadyClosed,true);
    assert.equal((await pay()).alreadySaved,true);
    assert.equal((await review(paidRequest)).status,"paid_pending");
    assert.equal((await review(paidMark,ADMIN)).status,"paid_pending");
    await assert.rejects(sell(paidSale),{code:"failed-precondition",message:/แอดมินรับช่วงบิล/});
    await assert.rejects(review(paidRecover,ADMIN),{code:"failed-precondition"});
    assert.equal((await doc("transactions",paidSale.id).get()).exists,false);
    assert.equal((await doc("pending_sale_paid_open",paidSale.id).get()).exists,true);
    assert.equal((await review(lateRequest)).status,"reconciled");
    assert.equal((await review(latePost,ADMIN)).status,"reconciled");
    await assert.rejects(sell(lateSale),{code:"failed-precondition",message:/กระทบยอดย้อนหลังแยกแล้ว/});
    assert.equal((await doc("transactions",lateSale.id).get()).exists,false);
    assert.equal((await doc("late_sale_reconciliations",lateSale.id).get()).data().grandTotal,100);
    for(const correction of [cashAdjustment,payAdjustment]){
      assert.equal((await adjust(correction)).alreadySaved,true);
      assert.equal((await adjust(approve(correction.id))).alreadySaved,true);
    }
    await assert.rejects(sell({...sale(),id:"recovery-forbidden-after-close"}),{code:"failed-precondition"});
    await assert.rejects(mutate({action:"saveAdvance",record:{...advance,id:"recovery-forbidden-after-payout"}},ADMIN),{code:"failed-precondition"});
    assert.equal((await doc("daily_closings",CLOSE_ID).get()).data().actualCash,70);
    assert.equal((await doc("financial_adjustment_heads","cash_"+CLOSE_ID).get()).data().effectiveSatang,7500);
    assert.equal((await doc("barber_payouts",PAY_ID).get()).data().totalAmount,370);
    assert.equal((await doc("financial_adjustment_heads","payout_"+PAY_ID).get()).data().effectiveSatang,37500);
    assert.deepEqual(await snapshot(),expected,"Retry or forbidden mutation changed restored data");
    console.log("Restore verified:",expected.docs.length,"Firestore documents;",expected.userCount,"Auth logins;",expected.objects.length,"slip objects; financial replays, locks, adjustments and pending-sale resolution, paid exception and reconciled late receipt intact");
  }
  try{if(mode==="seed")await seed();else await verify();}
  finally{await db.terminate();await deleteApp(app);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
