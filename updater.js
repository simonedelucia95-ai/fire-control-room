'use strict';
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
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

// Simboli Yahoo Finance in EUR
const SYMBOLS = {
  vall: process.env.SYM_VALL || 'VGLA.DE',
  em35: process.env.SYM_EM35 || 'EM35.MI',
  sgld: process.env.SYM_SGLD || 'SGLD.MI'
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

async function sendTelegramMessage(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.warn('TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID mancanti: notifica Telegram saltata.');
    return false;
  }
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML'
    })
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Telegram HTTP ${res.status}: ${errBody}`);
  }
  return true;
}

async function sendEmailAlert(subject, plainText, htmlBody) {
  const user = process.env.EMAIL_USER;
  const pass = process.env.EMAIL_PASS;
  const to = process.env.EMAIL_TO;
  if (!user || !pass || !to) {
    console.warn('Variabili EMAIL_USER, EMAIL_PASS o EMAIL_TO mancanti: email saltata.');
    return false;
  }
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass }
  });
  await transporter.sendMail({
    from: `"Fire Control Room" <${user}>`,
    to,
    subject,
    text: plainText,
    html: htmlBody
  });
  return true;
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

  if (newAlerts.length > 0) {
    for (const al of newAlerts) {
      // 1. Invio Telegram
      const tgText = `🚨 <b>Fire Control Room: ${al.title}</b>\n\n${al.lines.join('\n')}`;
      await sendTelegramMessage(tgText);
      console.log(`Notifica Telegram inviata (${al.id})`);

      // 2. Invio Email a entrambi gli indirizzi
      const subject = `🚨 Fire Control Room: ${al.title}`;
      const plainText = `${al.title}\n\n${al.lines.join('\n')}\n\nDashboard: https://simonedelucia95-ai.github.io/fire-control-room/`;
      const htmlBody = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; padding: 16px; border: 1px solid #e0e0e0; border-radius: 8px;">
          <h2 style="color: #c62828; margin-top: 0;">🚨 ${al.title}</h2>
          <p style="font-size: 15px; line-height: 1.5; color: #222;">${al.lines.join('<br>')}</p>
          <hr style="border: none; border-top: 1px solid #eee; margin: 16px 0;">
          <p style="font-size: 13px; color: #666;">
            Apri la dashboard: <a href="https://simonedelucia95-ai.github.io/fire-control-room/">Fire Control Room</a>
          </p>
        </div>
      `;
      await sendEmailAlert(subject, plainText, htmlBody);
      console.log(`Notifica Email inviata (${al.id})`);
    }
  } else {
    console.log(`Alert attivi: ${alerts.length} (nuovi da notificare: 0)`);
  }

  state.notifiedAlertIds = currentIds;
  await docRef.set(state, { merge: true });
  console.log(`Sync completato. Prezzi aggiornati: ${updatedPrices}. Drawdown VALL: ${metrics.drawdownPct.toFixed(2)}%`);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
