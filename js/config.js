// Configuração do Firebase e perfis de acesso.
"use strict";

// Projeto Firebase "controle-carteira" (plano Spark, gratuito).
// A apiKey pode ficar pública porque só identifica o projeto. Os dados são protegidos pelo firestore.rules.
const firebaseConfig = {
  apiKey: "AIzaSyCndYsgDGUKItX2k3dNkqULbDo7F94q-NA",
  authDomain: "controle-carteira-81ba0.firebaseapp.com",
  projectId: "controle-carteira-81ba0",
  storageBucket: "controle-carteira-81ba0.firebasestorage.app",
  messagingSenderId: "822116319967",
  appId: "1:822116319967:web:85ce4e7c594007e4559f6a",
};

// A pessoa digita só o usuário; o Firebase recebe usuario@EMAIL_DOMAIN (igual aos outros sistemas Darnel).
const EMAIL_DOMAIN = "controle-carteira-81ba0.firebaseapp.com";

// Perfis de acesso. Se mudar aqui, mude também o firestore.rules.
const PERFIS = {
  admin:    "Administrador",
  carteira: "Carteira (atualiza planilhas)",
  consulta: "Consulta",
};
const COR_PERFIL = { admin: "#4527a0", carteira: "#0072bc", consulta: "#475569" };
