(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FireEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KEYS = ['vall', 'em35', 'sgld'];
  const WEIGHTS = { vall: 0.75, em35: 0.15, sgld: 0.1 };
  const BANDS = { vall: [70, 80], em35: [10, 20], sgld: [7, 13] };
  const TAX = { vall: 0.26, em35: 0.125, sgld: 0.26 };
  const ISIN = { vall: 'IE000VAHT5T0', em35: 'LU1650488494', sgld: 'IE00B4ND3602' };
  const NAME = { vall: 'VALL', em35: 'EM35', sgld: 'Oro SGLN' };
  const CART_LABEL = { c1: '1ª', c2: '2ª', c3: '3ª' };

  const n = (v) => {
    const x = Number(v);
    return Number.isFinite(x) ? x : 0;
  };
  const round = (v, d) => Number(v.toFixed(d));

  const eur2 = (v) =>
    new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n(v));
  const pct1 = (v) => `${n(v).toFixed(1).replace('.', ',')}%`;
  const q2 = (v) => n(v).toFixed(2).replace('.', ',');

  /** Alza il massimo di VALL se il prezzo lo supera. Non tocca le cartucce. */
  function raisePeak(state) {
    const a = state.assets.vall;
    if (n(a.price) > n(a.peakPrice)) {
      a.peakPrice = n(a.price);
      return true;
    }
    return false;
  }

  function metrics(state) {
    const A = state.assets;
    const C = state.cartridges || {};
    const val = {};
    let total = 0;
    KEYS.forEach((k) => {
      val[k] = n(A[k].price) * n(A[k].units);
      total += val[k];
    });
    const pct = {};
    KEYS.forEach((k) => {
      pct[k] = total > 0 ? (val[k] / total) * 100 : 0;
    });

    const peak = Math.max(0.0001, n(A.vall.peakPrice) || 0.0001);
    const cur = n(A.vall.price);
    const drawdownPct = ((cur - peak) / peak) * 100;

    const usedCartridges = ['c1Used', 'c2Used', 'c3Used'].filter((k) => C[k]).length;
    const remainingCartridges = Math.max(0, 4 - usedCartridges);
    // Cartucce da attivare adesso: tutte le soglie superate e non ancora usate, in sequenza.
    const due = [['c1', -20], ['c2', -30], ['c3', -40]]
      .filter(([k, t]) => drawdownPct <= t && !C[k + 'Used'])
      .map(([k]) => k);

    const inDrawdownZone = drawdownPct <= -20;
    const inReintegroWindow = usedCartridges > 0 && drawdownPct >= -10 && drawdownPct <= -5 && pct.vall > 80;
    const bandOut =
      !inDrawdownZone &&
      usedCartridges === 0 &&
      total > 0 &&
      KEYS.some((k) => pct[k] < BANDS[k][0] || pct[k] > BANDS[k][1]);

    const stag = state.regime === 'stagflation';
    const primaryKey = stag ? 'sgld' : 'em35';
    const secondaryKey = stag ? 'em35' : 'sgld';

    const alertCount = (due.length ? 1 : 0) + (inReintegroWindow ? 1 : 0) + (bandOut ? 1 : 0);
    let severity = 'ok';
    if (due.length) severity = 'red';
    else if (inReintegroWindow) severity = 'blue';
    else if (bandOut) severity = 'yellow';
    else if (usedCartridges > 0) severity = 'crisis';

    return {
      val, pct, total,
      vallVal: val.vall, em35Val: val.em35, sgldVal: val.sgld, totalVal: total,
      vallPct: pct.vall, em35Pct: pct.em35, sgldPct: pct.sgld,
      peak, drawdownPct,
      priceAtMinus20: peak * 0.8, priceAtMinus30: peak * 0.7, priceAtMinus40: peak * 0.6,
      reintegroMinPrice: peak * 0.9, reintegroMaxPrice: peak * 0.95,
      usedCartridges, remainingCartridges, due,
      inDrawdownZone, inReintegroWindow, bandOut,
      alertCount, severity,
      primaryKey, secondaryKey,
      primaryDefensive: stag ? 'Oro Fisico ETC (IE00B4ND3602)' : 'Obbligazionario Euro 3–5Y (LU1650488494)',
      secondaryDefensive: stag ? 'Obbligazionario Euro 3–5Y (LU1650488494)' : 'Oro Fisico ETC (IE00B4ND3602)'
    };
  }

  /**
   * Ordini per le cartucce da attivare. Se il mercato salta più soglie in un giorno
   * le cartucce scattano insieme: 1ª+2ª = 100% del comparto primario; 3ª = 50% del secondario (opzionale).
   */
  function cartridgePlan(state, m) {
    m = m || metrics(state);
    const A = state.assets;
    const steps = [];
    const mk = (id, key, fraction, cartridges, optional) => {
      const a = A[key];
      const units = n(a.units) * fraction;
      const gross = units * n(a.price);
      const tax = units * Math.max(0, n(a.price) - n(a.pmc)) * TAX[key];
      const net = Math.max(0, gross - tax);
      const label = `${cartridges.map((c) => CART_LABEL[c]).join(' + ')} cartuccia (${Math.round(fraction * 100)}% ${NAME[key]})`;
      return {
        id, key, isin: ISIN[key], fraction, cartridges, optional, label,
        units, gross, tax, net, rate: TAX[key],
        buyUnits: net / Math.max(0.0001, n(A.vall.price))
      };
    };
    const first = m.due.filter((c) => c !== 'c3');
    if (first.length) {
      const fr = first.includes('c1') && !first.includes('c2') ? 0.5 : 1;
      steps.push(mk('primary', m.primaryKey, fr, first, false));
    }
    if (m.due.includes('c3')) steps.push(mk('secondary', m.secondaryKey, 0.5, ['c3'], true));
    return { due: m.due, steps };
  }

  /** Riporta i pesi al centro 75/15/10 dopo le imposte. */
  function rebalancePlan(state, m) {
    m = m || metrics(state);
    const A = state.assets;
    const total = m.total;
    const gainFrac = (k) => {
      const p = Math.max(0.0001, n(A[k].price));
      return Math.max(0, (p - Math.max(0, n(A[k].pmc))) / p);
    };
    let post = total;
    for (let i = 0; i < 20; i++) {
      let t = 0;
      KEYS.forEach((k) => {
        const g = Math.max(0, m.val[k] - post * WEIGHTS[k]);
        if (g > 0) t += g * gainFrac(k) * TAX[k];
      });
      post = total - t;
    }
    const sells = [];
    const buys = [];
    let totTax = 0;
    KEYS.forEach((k) => {
      const target = post * WEIGHTS[k];
      const diff = m.val[k] - target;
      const p = Math.max(0.0001, n(A[k].price));
      if (diff > 25) {
        const tax = diff * gainFrac(k) * TAX[k];
        totTax += tax;
        sells.push({ key: k, isin: ISIN[k], units: diff / p, gross: diff, tax, net: diff - tax, rate: TAX[k], postVal: target });
      } else if (diff < -25) {
        buys.push({ key: k, isin: ISIN[k], units: Math.abs(diff) / p, eur: Math.abs(diff), postVal: target });
      }
    });
    return { postTaxTotal: post, totTax, sells, buys };
  }

  function buyInto(asset, units, price) {
    const u0 = n(asset.units);
    const p0 = n(asset.pmc);
    const u1 = u0 + units;
    asset.pmc = u1 > 0 ? round((u0 * p0 + units * price) / u1, 4) : p0;
    asset.units = round(u1, 4);
  }

  /** Aggiorna quote e PMC come dopo l'esecuzione delle cartucce, e le segna usate. */
  function eseguiCartucce(state, plan, includeOptional) {
    const A = state.assets;
    const done = [];
    plan.steps.forEach((s) => {
      if (s.optional && !includeOptional) return;
      A[s.key].units = round(Math.max(0, n(A[s.key].units) - s.units), 4);
      buyInto(A.vall, s.buyUnits, n(A.vall.price));
      s.cartridges.forEach((c) => {
        state.cartridges[c + 'Used'] = true;
      });
      done.push(s.id);
    });
    return done;
  }

  /** Aggiorna quote e PMC dopo un ribilanciamento. Con restoreCartridges rimette tutte le cartucce disponibili. */
  function eseguiRibilanciamento(state, plan, restoreCartridges) {
    const A = state.assets;
    plan.sells.forEach((s) => {
      A[s.key].units = round(Math.max(0, n(A[s.key].units) - s.units), 4);
    });
    plan.buys.forEach((b) => buyInto(A[b.key], b.units, n(A[b.key].price)));
    if (restoreCartridges) state.cartridges = { c1Used: false, c2Used: false, c3Used: false };
  }

  /** Avvisi da notificare: solo ciò che richiede un'azione. */
  function evaluate(state) {
    const m = metrics(state);
    const alerts = [];
    if (m.due.length) {
      const plan = cartridgePlan(state, m);
      const lines = [];
      plan.steps.forEach((s) => {
        lines.push(
          `${s.optional ? '(Opzionale, solo stress estremo; lascia sempre almeno 1 cartuccia in riserva) ' : ''}` +
            `Vendi ${q2(s.units)} quote di ${NAME[s.key]} (${s.isin}): lordo ${eur2(s.gross)}, tasse ${eur2(s.tax)}, netto ${eur2(s.net)}.`
        );
        lines.push(`Poi acquista ${q2(s.buyUnits)} quote di VALL (IE000VAHT5T0) con il netto.`);
      });
      alerts.push({
        id: 'cartridge:' + m.due.join('+'),
        level: 'red',
        title: `Attiva ${m.due.map((c) => CART_LABEL[c]).join(' + ')} cartuccia — VALL a ${pct1(m.drawdownPct)} dal massimo`,
        lines
      });
    }
    if (m.inReintegroWindow || m.bandOut) {
      const plan = rebalancePlan(state, m);
      if (plan.sells.length || plan.buys.length) {
        const lines = [];
        plan.sells.forEach((s) =>
          lines.push(`Vendi ${q2(s.units)} quote di ${NAME[s.key]} (${s.isin}): lordo ${eur2(s.gross)}, tasse ${eur2(s.tax)}, netto ${eur2(s.net)}.`)
        );
        plan.buys.forEach((b) => lines.push(`Acquista ${q2(b.units)} quote di ${NAME[b.key]} (${b.isin}): ${eur2(b.eur)}.`));
        lines.push(`Imposta stimata ${eur2(plan.totTax)}; totale dopo le tasse ${eur2(plan.postTaxTotal)}.`);
        if (m.inReintegroWindow) lines.push('Dopo l’esecuzione le cartucce tornano tutte disponibili.');
        alerts.push({
          id: m.inReintegroWindow ? 'reintegro' : 'rebalance',
          level: m.inReintegroWindow ? 'blue' : 'yellow',
          title: m.inReintegroWindow
            ? `Ripristina le cartucce — VALL a ${pct1(m.drawdownPct)} dal massimo, peso ${pct1(m.vallPct)}`
            : `Ribilancia: pesi ${pct1(m.vallPct)} / ${pct1(m.em35Pct)} / ${pct1(m.sgldPct)} (target 75/15/10)`,
          lines
        });
      }
    }
    return { metrics: m, alerts };
  }

  return {
    KEYS, WEIGHTS, BANDS, TAX, ISIN, NAME,
    raisePeak, metrics, cartridgePlan, rebalancePlan, evaluate,
    eseguiCartucce, eseguiRibilanciamento, fmt: { eur2, pct1, q2 }
  };
});
