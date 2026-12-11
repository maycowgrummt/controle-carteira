// Firebase: as funções ficam no window para os outros scripts usarem.
// Carregado como módulo: roda depois do config.js e antes do nuvem.js (ordem dos scripts no index.html).
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, Bytes, doc, getDoc, getDocs, collection, query, where, onSnapshot, writeBatch, serverTimestamp, orderBy, limit, deleteDoc, updateDoc, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
const fbApp = initializeApp(firebaseConfig);
Object.assign(window, {
  initializeApp, getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword,
  Bytes, doc, getDoc, getDocs, collection, query, where, onSnapshot, writeBatch, serverTimestamp, orderBy, limit, deleteDoc, updateDoc, setDoc,
  auth: getAuth(fbApp), db: getFirestore(fbApp),
});
