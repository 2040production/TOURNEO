/**
 * TOURNEO V3 - Calculateur global de stock et trésorerie.
 * Les données sont stockées localement dans le navigateur.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'tourneo_v3_calculator';
  const $ = id => document.getElementById(id);
  const money = value => new Intl.NumberFormat('fr-FR', {
    style: 'currency', currency: 'EUR'
  }).format(Number(value) || 0);
  const qty = value => new Intl.NumberFormat('fr-FR', {
    maximumFractionDigits: 3
  }).format(Number(value) || 0);
  const safe = value => String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[char]);

  function newState() {
    return { initialized: false, cash: 0, stock: {}, movements: [], importedTours: [] };
  }

  function loadState() {
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (data && typeof data === 'object' && data.stock && Array.isArray(data.movements)) {
        return { ...newState(), ...data };
      }
    } catch (error) {
      console.error('Chargement du calculateur impossible :', error);
    }
    return newState();
  }

  let state = loadState();
  let pending = null;

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function parseNumber(value) {
    const clean = String(value).replace(/\s/g, '').replace(',', '.');
    return Number(clean);
  }

  function parseMoneyLine(line, labels) {
    const escaped = labels.join('|');
    const re = new RegExp(`^\\s*(?:${escaped})\\s*:?\\s*([+-]?\\s*\\d+(?:[ \\u00A0]\\d{3})*(?:[.,]\\d+)?)\\s*(?:€|EUR|EUROS?)?\\s*$`, 'i');
    const match = line.match(re);
    return match ? parseNumber(match[1]) : null;
  }

  function parseProductLine(line) {
    const clean = line.replace(/^[•*\\-]\\s*/, '').trim();
    // L'unité doit être explicite. "u" seul est volontairement exclu afin
    // de ne pas confondre les références 73-160u / 180U avec une quantité.
    const re = /(?<![\p{L}\p{N}-])(\d+(?:[.,]\d+)?)\s*(grammes?|gr|g|kilos?|kg|ml|cl|litres?|l|unités?|unites?)(?![\p{L}\p{N}])/iu;
    const match = clean.match(re);
    if (!match) return null;

    const amount = parseNumber(match[1]);
    const rawUnit = match[2].toLowerCase();
    const unit = /^(?:gramme|grammes|gr)$/.test(rawUnit) ? 'g'
      : /^(?:kilo|kilos)$/.test(rawUnit) ? 'kg'
      : /^(?:unité|unités|unites)$/.test(rawUnit) ? 'unités'
      : rawUnit;
    const name = (clean.slice(0, match.index) + ' ' +
      clean.slice(match.index + match[0].length))
      .replace(/^[\s:;,|/-]+|[\s:;,|/-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!name || !Number.isFinite(amount) || amount <= 0) return null;
    return { name, unit, quantity: amount };
  }

  function parseInput(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n')
      .map(line => line.trim()).filter(Boolean);
    const blocks = [];
    let current = null;
    const errors = [];

    for (const line of lines) {
      const header = line.match(/^(STOCK|TOURN[ÉE]E|RECHARGEMENT)\b(?:\s+ID\s*:\s*(.+))?\s*$/i);
      if (header) {
        current = {
          type: header[1].toUpperCase().startsWith('TOURN') ? 'TOURNEE' : header[1].toUpperCase(),
          id: header[2] ? header[2].trim() : null,
          items: [], cash: null, cashLabel: null
        };
        blocks.push(current);
        continue;
      }

      if (!current) {
        errors.push(`Bloc manquant avant la ligne « ${line} ». Commence par STOCK, TOURNEE ou RECHARGEMENT.`);
        continue;
      }

      const cashLabels = current.type === 'TOURNEE'
        ? ['ENCAISSE', 'ARGENT', 'CAISSE']
        : ['ARGENT', 'CAISSE', 'ENCAISSE'];
      const cashValue = parseMoneyLine(line, cashLabels);
      if (cashValue !== null) {
        if (cashValue < 0) errors.push(`Montant négatif non autorisé : « ${line} ».`);
        else {
          current.cash = cashValue;
          current.cashLabel = line.split(/\s+/)[0].toUpperCase();
        }
        continue;
      }

      const product = parseProductLine(line);
      if (product) {
        current.items.push(product);
        continue;
      }

      errors.push(`Ligne non reconnue : « ${line} ». Format attendu : nom du produit + quantité + unité, ou ARGENT / ENCAISSE + montant.`);
    }

    if (!blocks.length) errors.push('Aucun bloc trouvé. Utilise STOCK, TOURNEE ou RECHARGEMENT.');
    blocks.forEach((block, index) => {
      if (block.type !== 'TOURNEE' && !block.items.length && block.cash === null) {
        errors.push(`Le bloc ${block.type} n°${index + 1} est vide.`);
      }
      if (block.type === 'TOURNEE' && !block.items.length && block.cash === null) {
        errors.push('Le bloc TOURNEE ne contient ni produit ni montant encaissé.');
      }
    });
    return { blocks, errors };
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function simulate(parsed) {
    if (parsed.errors.length) return { errors: parsed.errors, operations: [] };

    const draft = clone(state);
    const operations = [];
    const errors = [];

    for (const block of parsed.blocks) {
      if (block.type === 'STOCK') {
        if (draft.initialized || draft.movements.length) {
          errors.push('Le STOCK initial a déjà été enregistré. Utilise RECHARGEMENT pour ajouter des quantités.');
          break;
        }
        draft.initialized = true;
        draft.stock = {};
        block.items.forEach(item => {
          const key = `${item.name.toLocaleLowerCase('fr-FR')}|${item.unit}`;
          if (!draft.stock[key]) draft.stock[key] = { name: item.name, unit: item.unit, quantity: 0 };
          draft.stock[key].quantity += item.quantity;
        });
        if (block.cash !== null) draft.cash = block.cash;
        operations.push({ type: 'STOCK', label: 'Sac initial', items: block.items, cash: block.cash });
        draft.movements.push({ type: 'STOCK', date: new Date().toISOString(), label: 'Sac initial' });
        continue;
      }

      if (!draft.initialized) {
        errors.push(`Impossible d'appliquer ${block.type} : enregistre d'abord le sac initial avec un bloc STOCK.`);
        break;
      }

      if (block.type === 'TOURNEE' && block.id && draft.importedTours.includes(block.id)) {
        errors.push(`Cette tournée (${block.id}) a déjà été importée. Elle ne sera pas déduite une seconde fois.`);
        break;
      }

      for (const item of block.items) {
        const key = `${item.name.toLocaleLowerCase('fr-FR')}|${item.unit}`;
        const existing = draft.stock[key];
        const available = existing ? existing.quantity : 0;
        if (block.type === 'TOURNEE' && item.quantity > available + 0.000001) {
          errors.push(`Stock insuffisant pour ${item.name} : ${qty(available)} ${item.unit} disponible(s), ${qty(item.quantity)} ${item.unit} demandé(s).`);
        }
      }
      if (errors.length) break;

      if (block.type === 'RECHARGEMENT') {
        block.items.forEach(item => {
          const key = `${item.name.toLocaleLowerCase('fr-FR')}|${item.unit}`;
          if (!draft.stock[key]) draft.stock[key] = { name: item.name, unit: item.unit, quantity: 0 };
          draft.stock[key].quantity += item.quantity;
        });
        if (block.cash !== null) draft.cash += block.cash;
        operations.push({ type: 'RECHARGEMENT', label: 'Rechargement', items: block.items, cash: block.cash });
      } else {
        block.items.forEach(item => {
          const key = `${item.name.toLocaleLowerCase('fr-FR')}|${item.unit}`;
          draft.stock[key].quantity -= item.quantity;
          if (Math.abs(draft.stock[key].quantity) < 0.000001) draft.stock[key].quantity = 0;
        });
        if (block.cash !== null) draft.cash += block.cash;
        if (block.id) draft.importedTours.push(block.id);
        operations.push({ type: 'TOURNEE', label: block.id ? `Tournée ${block.id}` : 'Tournée', items: block.items, cash: block.cash, id: block.id });
      }
      draft.movements.push({
        type: block.type,
        date: new Date().toISOString(),
        label: block.type === 'TOURNEE' ? `Tournée ${block.id || ''}`.trim() : 'Rechargement',
        cash: block.cash,
        items: block.items
      });
    }

    if (errors.length) return { errors, operations: [] };
    return { errors: [], operations, draft };
  }

  function render() {
    if (!$('calcCash')) return;
    $('calcCash').textContent = money(state.cash);
    $('calcReferences').textContent = Object.values(state.stock).filter(item => item.quantity > 0).length;
    $('calcMovements').textContent = state.movements.length;

    const stockItems = Object.values(state.stock)
      .filter(item => item.quantity > 0.000001)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    $('calcStockTable').innerHTML = stockItems.length
      ? stockItems.map(item => `<tr><td>${safe(item.name)}</td><td><strong>${qty(item.quantity)} ${safe(item.unit)}</strong></td></tr>`).join('')
      : `<tr><td colspan="2">${state.initialized ? 'Stock épuisé.' : 'Aucun stock initial enregistré.'}</td></tr>`;

    $('calcHistory').innerHTML = state.movements.length
      ? [...state.movements].reverse().slice(0, 20).map(move => `
          <article class="calc-history-item">
            <div class="calc-history-heading">
              <strong>${safe(move.label || move.type)}</strong>
              <span>${new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(move.date))}</span>
            </div>
            <small>${move.items?.length || 0} ligne(s) produit${(move.items?.length || 0) > 1 ? 's' : ''}${move.cash !== null && move.cash !== undefined ? ` · ${move.type === 'TOURNEE' ? '+' : '+'}${money(move.cash)}` : ''}</small>
          </article>
        `).join('')
      : '<p class="empty-state">Aucun mouvement enregistré.</p>';
  }

  function analyze() {
    $('calcError').hidden = true;
    $('calcError').textContent = '';
    $('calcPreview').hidden = true;
    $('applyCalcBtn').disabled = true;
    pending = null;

    const parsed = parseInput($('calcInput').value);
    const result = simulate(parsed);
    if (result.errors.length) {
      $('calcError').textContent = result.errors.join(' ');
      $('calcError').hidden = false;
      $('calcInputStatus').textContent = 'À corriger';
      $('calcInputStatus').classList.add('is-warning');
      return;
    }

    pending = result.draft;
    const operationHtml = result.operations.map(op => {
      const sign = op.type === 'TOURNEE' ? '−' : '+';
      const products = op.items.map(item =>
        `<li>${safe(item.name)} : ${sign}${qty(item.quantity)} ${safe(item.unit)}</li>`
      ).join('');
      const cashText = op.cash === null ? '' :
        `<p class="calc-preview-cash">${op.type === 'STOCK' ? 'Argent initial' : 'Variation de trésorerie'} : ${op.type === 'TOURNEE' ? '+' : '+'}${money(op.cash)}</p>`;
      return `<section class="calc-preview-operation"><strong>${safe(op.label)}</strong><ul>${products}</ul>${cashText}</section>`;
    }).join('');

    $('calcPreview').innerHTML = `
      <div class="calc-preview-header"><strong>Vérification avant validation</strong><span>${result.operations.length} opération(s)</span></div>
      ${operationHtml}
      <p class="calc-preview-balance">Après validation : <strong>${money(result.draft.cash)}</strong> disponibles · <strong>${Object.values(result.draft.stock).filter(item => item.quantity > 0).length}</strong> références en stock</p>
    `;
    $('calcPreview').hidden = false;
    $('applyCalcBtn').disabled = false;
    $('calcInputStatus').textContent = 'Analyse terminée';
    $('calcInputStatus').classList.remove('is-warning');
  }

  function apply() {
    if (!pending) return;
    state = pending;
    save();
    pending = null;
    $('calcInput').value = '';
    $('calcInputStatus').textContent = 'Enregistré';
    $('calcPreview').hidden = true;
    $('applyCalcBtn').disabled = true;
    $('calcError').hidden = true;
    render();
  }

  function exportHistory() {
    if (!state.movements.length) {
      alert('Aucun mouvement à exporter.');
      return;
    }
    const rows = [['Date', 'Type', 'Libellé', 'Montant', 'Articles']];
    state.movements.forEach(move => rows.push([
      new Date(move.date).toLocaleString('fr-FR'),
      move.type,
      move.label || '',
      move.cash ?? '',
      (move.items || []).map(item => `${item.name} ${item.quantity} ${item.unit}`).join(' | ')
    ]));
    const csv = '\uFEFF' + rows.map(row => row.map(value =>
      `"${String(value).replace(/"/g, '""')}"`
    ).join(';')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tourneo-stock-tresorerie.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function bind() {
    $('analyzeCalcBtn').addEventListener('click', analyze);
    $('applyCalcBtn').addEventListener('click', apply);
    $('clearCalcInput').addEventListener('click', () => {
      $('calcInput').value = '';
      $('calcError').hidden = true;
      $('calcPreview').hidden = true;
      $('applyCalcBtn').disabled = true;
      $('calcInputStatus').textContent = 'En attente';
      pending = null;
    });
    $('calcInput').addEventListener('input', () => {
      $('calcError').hidden = true;
      $('calcPreview').hidden = true;
      $('applyCalcBtn').disabled = true;
      $('calcInputStatus').textContent = $('calcInput').value.trim() ? 'Texte renseigné' : 'En attente';
      pending = null;
    });
    $('exportCalcHistory').addEventListener('click', exportHistory);
  }

  window.afficherCalculateur = render;
  document.addEventListener('DOMContentLoaded', () => {
    bind();
    render();
  });
})();
