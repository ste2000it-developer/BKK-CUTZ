// Browser acceptance-only alias; never imported by the production Vite configuration.
import {initializeApp} from "firebase/app";
import {getAuth,connectAuthEmulator,setPersistence,browserLocalPersistence} from "firebase/auth";
import {getFirestore,connectFirestoreEmulator} from "firebase/firestore";
import {getStorage,connectStorageEmulator} from "firebase/storage";
import {getFunctions,connectFunctionsEmulator} from "firebase/functions";
const PROJECT="demo-bkk-cutz-acceptance";
if(location.hostname!=="127.0.0.1" || location.port!=="4173" || import.meta.env.VITE_FIREBASE_PROJECT_ID!==PROJECT)
  throw new Error("Refusing browser acceptance outside fixed localhost demo");
export const app=initializeApp({apiKey:"demo-key",projectId:PROJECT,authDomain:PROJECT+".firebaseapp.com",storageBucket:PROJECT+".appspot.com",messagingSenderId:"1234567890",appId:"1:1234567890:web:demo"});
export const auth=getAuth(app),db=getFirestore(app),storage=getStorage(app);
connectAuthEmulator(auth,"http://127.0.0.1:9099",{disableWarnings:true});
connectFirestoreEmulator(db,"127.0.0.1",8080);
connectStorageEmulator(storage,"127.0.0.1",9199);
connectFunctionsEmulator(getFunctions(app,"asia-southeast1"),"127.0.0.1",5001);
void setPersistence(auth,browserLocalPersistence);
