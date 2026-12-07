'use strict';
const admin = require('firebase-admin');
const FireEngine = require('./fire-engine');

// 1. Inizializza Firebase Admin dal secret FIREBASE_SERVICE_ACCOUNT
const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!saRaw) {
  console.error('Manca la variabile d\'ambiente FIREBASE_SERVICE_ACCOUNT');
  process.exit(1);
}
const serviceAccount = JSON.parse(saRaw);
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();
const docRef = db.collection('fire_control_room').doc('main_portfolio');

// Simboli Yahoo Finance (modifica se usi quotazioni diverse, es. .MI o .DE)
const SYMBOLS = {
  vall: process.env.SYM_VALL || 'VALL.MI',
  em35: process.env.SYM_EM35 || 'EM35.MI',
  sgld: process.env.SYM_SGLD || 'SGLN.MI'
};

async function fetchYahooPrice(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} per ${symbol}`);
  const data = await res.json();
  const meta = data?.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  if (!(price > 0)) throw new Error(`Prezzo non valido per ${symbol}`);
  return Number(price.toFixed(4));
}

function appendHistory(state, key, price) {
  const today = new Date().toISOString().slice(0, 10);
  state.marketHistory = state.marketHistory || {};
  const arr = (state.marketHistory[key] || []).filter((p) => p.d !== today);
  arr.push({ d: today, v: price });
  arr.sort((a, b) => a.d.localeCompare(b.d));
  state.marketHistory[key] = arr.slice(-1500);
}

async function run() {
  const snap = await docRef.get();
  if (!snap.exists) {
    console.log('Documento main_portfolio non ancora presente su Firestore. Apri prima la web app una volta.');
    return;
  }

  const state = snap.data();
  let updatedPrices = 0;

  for (const [key, sym] of Object.entries(SYMBOLS)) {
    try {
      const price = await fetchYahooPrice(sym);
      console.log(`Prezzo ${key.toUpperCase()} (${sym}): ${price} EUR`);
      state.assets[key].price = price;
      appendHistory(state, key, price);
      updatedPrices++;
    } catch (err) {
      console.warn(`Avviso fetch ${key} (${sym}):`, err.message);
    }
  }

  // Aggiorna massimo VALL se superato e valuta regole
  FireEngine.raisePeak(state);
  const { metrics, alerts } = FireEngine.evaluate(state);

  state.lastBotRun = new Date().toISOString();
  state.lastAlerts = alerts;

  // Evita notifiche duplicate per gli stessi identici alert già inviati
  const prevIds = Array.isArray(state.notifiedAlertIds) ? state.notifiedAlertIds : [];
  const currentIds = alerts.map((a) => a.id);
  const newAlerts = alerts.filter((a) => !prevIds.includes(a.id));

  const tokens = Array.isArray(state.fcmTokens) ? state.fcmTokens.filter(Boolean) : [];
  if (newAlerts.length > 0 && tokens.length > 0) {
    for (const al of newAlerts) {
      const msg = {
        notification: {
          title: `Fire Control Room: ${al.title}`,
          body: al.lines.join(' ')
        },
        data: {
          alertId: al.id,
          level: al.level
        },
        tokens
      };
      const resp = await admin.messaging().sendEachForMulticast(msg);
      console.log(`Notifica inviata (${al.id}): ok=${resp.successCount}, fail=${resp.failureCount}`);
    }
  } else {
    console.log(`Alert attivi: ${alerts.length} (nuovi da notificare: ${newAlerts.length}, device registrati: ${tokens.length})`);
  }

  state.notifiedAlertIds = currentIds;
  await docRef.set(state, { merge: true });
  console.log(`Sync completato. Prezzi aggiornati: ${updatedPrices}. Drawdown VALL: ${metrics.drawdownPct.toFixed(2)}%`);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
