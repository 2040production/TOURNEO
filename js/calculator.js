/**
 * TOURNEO V3 - Calculateur de stock et trésorerie
 * STOCK / RECHARGE / TOURNEE
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'tourneo_v3_calculator';
  const $ = id => document.getElementById(id);

  const moneyFormatter = new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 2
  });
  const quantityFormatter = new Intl.NumberFormat('fr-FR', {
    maximumFractionDigits: 3
  });
  const historyDateFormatter = new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'short',
    timeStyle: 'short'
  });

  const money = value => moneyFormatter.format(Number(value) || 0);
  const qty = value => quantityFormatter.format(Number(value) || 0);

  const safe = value => String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[char]);

  function newState() {
    return {
      initialized: false,
      cash: 0,
      cashDeclaration: {
        reste: 0,
        tournee: 0,
        livreur: 0,
        ajustements: 0
      },
      stock: {},
      movements: [],
      importedTours: [],
      importedStockDates: []
    };
  }

  function loadState() {
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE_KEY));

      if (
        data &&
        typeof data === 'object' &&
        data.stock &&
        Array.isArray(data.movements)
      ) {
        return { ...newState(), ...data };
      }
    } catch (error) {
      console.error('Erreur chargement :', error);
    }

    return newState();
  }

  let state = loadState();
  let pending = null;

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function parseNumber(value) {
    let clean = String(value ?? '').replace(/[\s\u00A0\u202F]/g, '');

    if (!clean) return NaN;

    if (clean.includes(',') && clean.includes('.')) {
      const decimal = clean.lastIndexOf(',') > clean.lastIndexOf('.') ? ',' : '.';

      clean = clean
        .replace(decimal === ',' ? /\./g : /,/g, '')
        .replace(decimal, '.');
    } else {
      clean = clean.replace(',', '.');
    }

    return Number(clean);
  }

  function parseArithmetic(value) {
    const expression = String(value)
      .replace(/[€\s\u00A0\u202F]/g, '')
      .replace(/,/g, '.');

    if (!/^[\d.+\-=]+$/.test(expression)) return null;

    const parts = expression.split('=');
    if (parts.length > 2) return null;

    const calculate = part => {
      const tokens = part.match(/[+-]?\d+(?:\.\d+)?/g);

      if (!tokens || tokens.join('') !== part) return null;

      return tokens.reduce((sum, token) => sum + Number(token), 0);
    };

    const left = calculate(parts[0]);

    if (left === null) return null;
    if (parts.length === 1) return left;

    return calculate(parts[1]);
  }

  function parseDate(value) {
    const match = String(value || '').match(
      /\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})\b/
    );

    if (!match) return null;

    const year = Number(
      match[3].length === 2 ? `20${match[3]}` : match[3]
    );

    const date = new Date(
      year,
      Number(match[2]) - 1,
      Number(match[1])
    );

    if (
      date.getFullYear() !== year ||
      date.getMonth() !== Number(match[2]) - 1 ||
      date.getDate() !== Number(match[1])
    ) return null;

    return date;
  }

  function formatDate(date) {
    return `${String(date.getDate()).padStart(2, '0')}/${String(
      date.getMonth() + 1
    ).padStart(2, '0')}/${String(date.getFullYear()).slice(-2)}`;
  }

  function nextDay(date) {
    const result = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate()
    );

    result.setDate(result.getDate() + 1);
    return result;
  }

  function canonicalName(name) {
    return String(name)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('fr-FR')
      .replace(/\s+\d+(?:-\d+)?u$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseProductLine(line, allowNegative = false) {
    let clean = line
      .replace(/^[•*]\s*|^-\s+(?=\D)/, '')
      .trim();

    if (!clean) return null;

    let multiplier = 1;

    const multiplierMatch = clean.match(/^(\d+)\s*[x*]\s*(?=\d)/i);

    if (multiplierMatch) {
      multiplier = Number(multiplierMatch[1]);
      clean = clean.slice(multiplierMatch[0].length).trim();
    }

    const explicit = clean.match(
      /(?<![\p{L}\p{N}-])(-?\d+(?:[.,]\d+)?)\s*(grammes?|gr|g|kilos?|kg|ml|cl|litres?|l|unités?|unites?)(?![\p{L}\p{N}])/iu
    );

    let amount;
    let unit;
    let name;

    if (explicit) {
      amount = parseNumber(explicit[1]);

      const rawUnit = explicit[2].toLowerCase();

      unit = /^(?:gramme|grammes|gr)$/.test(rawUnit)
        ? 'g'
        : /^(?:kilo|kilos)$/.test(rawUnit)
          ? 'kg'
          : /^(?:unité|unités|unites)$/.test(rawUnit)
            ? 'unités'
            : rawUnit;

      name =
        clean.slice(0, explicit.index) +
        ' ' +
        clean.slice(explicit.index + explicit[0].length);
    } else {
      const implicit = clean.match(/^(-?\d+(?:[.,]\d+)?)\s+de\s+(.+)$/i);

      if (!implicit) return null;

      amount = parseNumber(implicit[1]);
      unit = 'g';
      name = implicit[2];
    }

    name = String(name)
      .replace(/^\s*de\s+/i, '')
      .replace(/\s+de\s*$/i, '')
      .replace(/^[\s:;,|/-]+|[\s:;,|/-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (
      !name ||
      !Number.isFinite(amount) ||
      (!allowNegative && amount <= 0) ||
      (allowNegative && amount === 0) ||
      !Number.isInteger(multiplier) ||
      multiplier <= 0
    ) return null;

    return {
      name,
      key: `${canonicalName(name)}|${unit}`,
      unit,
      quantity: amount * multiplier,
      multiplier
    };
  }

  const cashMovement = (category, value, label) => ({
    kind: 'movement',
    category,
    value,
    label
  });

  // Analyse des mouvements financiers.
  function parseCashLine(line, type) {
    const clean = line.trim();

    const totalMatch = clean.match(
      /^TOTAL\s*:?\s*(.+?)\s*(?:€|EUR|EUROS?)?$/i
    );

    if (totalMatch) {
      const value = parseArithmetic(totalMatch[1]);

      if (value !== null) {
        return { kind: 'total', value };
      }
    }

    // Le livreur n'a rien remis.
    if (
      /^ARGENT\s+Donn[eé]\s+par\s+le\s+livreur\s*:?\s*(?:non|aucun|aucune|0(?:[,.]0+)?)\s*$/i.test(clean)
    ) {
      return cashMovement('livreur', 0, 'Argent donné par le livreur');
    }

    const reste = clean.match(
      /^RESTE\s*:?\s*([\d\s.,]+)\s*(?:€|EUR|EUROS?)?$/i
    );

    if (reste) {
      return cashMovement('reste', parseNumber(reste[1]), 'Reste');
    }

    const signed = clean.match(
      /^([+\-−])\s*([\d\s.,]+)\s*(?:€|EUR|EUROS?)\s*(?:\(([^)]*)\))?$/i
    );

    if (signed) {
      const value = Math.abs(parseNumber(signed[2]));
      return cashMovement(
        'ajustements',
        signed[1] === '+' ? value : -value,
        signed[3] || 'Mouvement d’argent'
      );
    }

    const cash = clean.match(
      /^(.+?)\s*:?\s*([+-]?\s*[\d\s.,]+)\s*(?:€|EUR|EUROS?)\s*(?:\(([^)]*)\))?$/i
    );

    if (!cash) return null;

    const rawLabel = cash[1].trim();
    const label = rawLabel.toLocaleLowerCase('fr-FR');
    const value = parseNumber(cash[2]);

    if (!Number.isFinite(value)) return null;

    if (
      /argent\s+donn[eé]\s+par\s+le\s+livreur|argent\s+remis\s+au\s+livreur/.test(label)
    ) {
      return cashMovement('livreur', Math.abs(value), rawLabel);
    }

    if (/argent\s+tourn[eé]e|recette\s+tourn[eé]e/.test(label)) {
      return cashMovement('tournee', Math.abs(value), rawLabel);
    }

    if (/paie|salaire|frais|sortie|d[eé]duit|retir[eé]/.test(label)) {
      return cashMovement('ajustements', -Math.abs(value), rawLabel);
    }

    if (/recette|encaiss[eé]|re[cç]u|ajout/.test(label)) {
      return cashMovement('ajustements', Math.abs(value), rawLabel);
    }

    if (/^argent$|^caisse$|^encaissement$|^total$/.test(label)) {
      return type === 'TOURNEE'
        ? { kind: 'total', value: Math.abs(value) }
        : cashMovement('ajustements', value, rawLabel);
    }

    return null;
  }

  function parseInput(text) {
    const lines = String(text || '')
      .replace(/\r/g, '')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);

    const blocks = [];
    const errors = [];

    let current = null;

    for (const line of lines) {
      const header = line.match(
        /^(STOCK|RECHARGE(?:MENT)?|TOURN[ÉE]E)(?:\s*[-–—]?\s*(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}))?(?:\s+ID\s*:\s*(.+))?\s*$/i
      );

      if (header) {
        const rawType = header[1].toUpperCase();

        const type = rawType === 'STOCK'
          ? 'STOCK'
          : rawType.startsWith('RECHARGE')
            ? 'RECHARGEMENT'
            : 'TOURNEE';

        current = {
          type,
          date: header[2] ? parseDate(header[2]) : null,
          dateText: header[2] || null,
          id: header[3] ? header[3].trim() : null,
          items: [],
          cash: null,
          cashMovements: [],
          address: null
        };

        blocks.push(current);
        continue;
      }

      if (!current) {
        errors.push(`Bloc manquant avant la ligne « ${line} ».`);
        continue;
      }

      if (/^ARGENT\s*$/i.test(line)) continue;
      if (/^PRODUITS?\s*$/i.test(line)) continue;

      if (/^ADRESSE\s*:/i.test(line)) {
        current.address = line.replace(/^ADRESSE\s*:/i, '').trim();
        continue;
      }

      const cash = parseCashLine(line, current.type);

      if (cash) {
        if (cash.kind === 'total') {
          current.cash = cash.value;
        } else {
          current.cashMovements.push(cash);
        }

        continue;
      }

      if (/^(?:reste|argent|total)\b/i.test(line)) {
        errors.push(`Mouvement d’argent non compris : « ${line} ».`);
        continue;
      }

      const product = parseProductLine(
        line,
        current.type === 'STOCK'
      );

      if (product) {
        current.items.push(product);
        continue;
      }

      errors.push(`Ligne non reconnue : « ${line} ».`);
    }

    if (!blocks.length) {
      errors.push('Aucun bloc trouvé. Utilise STOCK, RECHARGE ou TOURNEE.');
    }

    blocks.forEach((block, index) => {
      if (block.type === 'STOCK') {
        if (!block.items.length) {
          errors.push('Le bloc STOCK ne contient aucun produit.');
        }

        if (block.cash === null && !block.cashMovements.length) {
          errors.push('Le bloc STOCK ne contient aucun solde financier.');
        }

        if (!block.date) {
          errors.push('Ajoute une date au bloc STOCK, par exemple STOCK - 05/12/26.');
        }
      } else {
        if (
          !block.items.length &&
          !(block.type === 'TOURNEE' && block.cash !== null)
        ) {
          errors.push(`Le bloc ${block.type} n°${index + 1} ne contient aucun produit.`);
        }

        if (block.type === 'TOURNEE' && block.cash === null) {
          errors.push('Le bloc TOURNEE doit contenir son total encaissé.');
        }
      }
    });

    return { blocks, errors };
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function sumMovements(movements, category, absolute = false) {
    return movements
      .filter(movement => movement.category === category)
      .reduce(
        (sum, movement) => sum + (absolute
          ? Math.abs(movement.value)
          : movement.value),
        0
      );
  }

  function ensureStockItem(stock, item) {
    if (!stock[item.key]) {
      stock[item.key] = {
        name: item.name,
        unit: item.unit,
        quantity: 0
      };
    }

    return stock[item.key];
  }

  function updateStock(stock, items, direction) {
    items.forEach(item => {
      const current = ensureStockItem(stock, item);
      current.quantity += item.quantity * direction;

      if (direction < 0 && Math.abs(current.quantity) < 0.000001) {
        current.quantity = 0;
      }
    });
  }

  // Reconstitue les lignes financières du relevé STOCK.
  function getStockDeclaration(block) {
    const declaration = {
      reste: 0,
      tournee: 0,
      livreur: 0,
      ajustements: 0
    };

    block.cashMovements.forEach(({ category, value }) => {
      if (Object.prototype.hasOwnProperty.call(declaration, category)) {
        declaration[category] += category === 'livreur'
          ? Math.abs(value)
          : value;
      }
    });

    const hasBreakdown = block.cashMovements.length > 0;

    if (!hasBreakdown) {
      declaration.reste = block.cash || 0;
    }

    const calculated =
      declaration.reste +
      declaration.tournee -
      declaration.livreur +
      declaration.ajustements;

    return {
      declaration,
      total: block.cash !== null ? block.cash : calculated
    };
  }

    function simulate(parsed) {
    if (parsed.errors.length) {
      return { errors: parsed.errors, operations: [] };
    }

    const draft = clone(state);
    const operations = [];
    const errors = [];

    for (const block of parsed.blocks) {
      if (block.type === 'STOCK') {
        const stockDateKey = formatDate(block.date);

        if (draft.importedStockDates.includes(stockDateKey)) {
          errors.push(`Le stock du ${stockDateKey} a déjà été importé.`);
          break;
        }

        draft.initialized = true;
        draft.stock = {};

        updateStock(draft.stock, block.items, 1);

        const financial = getStockDeclaration(block);

        draft.cash = financial.total;

        // Le TOTAL du STOCK précédent devient le nouveau reste d'ouverture.
        // Les recettes, remises livreur et ajustements du jour précédent
        // sont déjà inclus dans ce total : on repart donc à zéro pour J+1.
        draft.cashDeclaration = {
          reste: financial.total,
          tournee: 0,
          livreur: 0,
          ajustements: 0
        };

        draft.importedStockDates.push(stockDateKey);

        operations.push({
          type: 'STOCK',
          label: `Stock de départ (${stockDateKey})`,
          items: block.items,
          cash: financial.total,
          date: block.date
        });

        draft.movements.push({
          type: 'STOCK',
          date: new Date().toISOString(),
          label: `Stock de départ (${stockDateKey})`,
          cash: financial.total,
          items: block.items
        });

        continue;
      }

      if (!draft.initialized) {
        errors.push(`Impossible d'appliquer ${block.type} : commence par un bloc STOCK daté.`);
        break;
      }

      if (
        block.type === 'TOURNEE' &&
        block.id &&
        draft.importedTours.includes(block.id)
      ) {
        errors.push(`Cette tournée (${block.id}) a déjà été importée.`);
        break;
      }

      if (block.type === 'RECHARGEMENT') {
        updateStock(draft.stock, block.items, 1);

        // Une recharge ne modifie jamais la trésorerie.
        operations.push({
          type: 'RECHARGEMENT',
          label: block.dateText
            ? `Recharge (${block.dateText})`
            : 'Recharge',
          items: block.items,
          cash: null,
          address: block.address
        });
      } else {
        updateStock(draft.stock, block.items, -1);

        const driverAmount = sumMovements(
          block.cashMovements,
          'livreur',
          true
        );
        const otherAdjustments = sumMovements(
          block.cashMovements,
          'ajustements'
        );

        const tourRevenue = block.cash;

        // Calcul réel de la trésorerie.
        const netCashMovement =
          tourRevenue -
          driverAmount +
          otherAdjustments;

        draft.cash += netCashMovement;

        if (!draft.cashDeclaration) {
          draft.cashDeclaration = {
            reste: draft.cash - netCashMovement,
            tournee: 0,
            livreur: 0,
            ajustements: 0
          };
        }

        // On conserve le reste initial et on cumule les tournées.
        draft.cashDeclaration.tournee += tourRevenue;
        draft.cashDeclaration.livreur += driverAmount;
        draft.cashDeclaration.ajustements += otherAdjustments;

        if (block.id) {
          draft.importedTours.push(block.id);
        }

        operations.push({
          type: 'TOURNEE',
          label: block.id ? `Tournée ${block.id}` : 'Tournée',
          items: block.items,
          cash: tourRevenue,
          driverAmount,
          otherAdjustments,
          netCashMovement,
          id: block.id
        });
      }

      draft.movements.push({
        type: block.type,
        date: new Date().toISOString(),
        label: block.type === 'TOURNEE'
          ? `Tournée ${block.id || ''}`.trim()
          : 'Recharge',
        cash: block.type === 'TOURNEE'
          ? block.cash -
            sumMovements(block.cashMovements, 'livreur', true) +
            sumMovements(block.cashMovements, 'ajustements')
          : null,
        items: block.items
      });
    }

    if (errors.length) {
      return { errors, operations: [] };
    }

    return {
      errors: [],
      operations,
      draft,
      nextStockText: buildNextStockText(draft, parsed.blocks)
    };
  }

  function buildNextStockText(draft, blocks) {
    const stockBlock = [...blocks]
      .reverse()
      .find(block => block.type === 'STOCK');

    if (!stockBlock || !stockBlock.date) return '';

    const date = formatDate(nextDay(stockBlock.date));

    const items = Object.values(draft.stock)
      .filter(item => Math.abs(item.quantity) > 0.000001)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

    // On conserve le détail comptable :
    // - Reste = argent déjà présent au début de la journée.
    // - Argent tournée = recettes encaissées pendant les tournées.
    // - Argent donné par le livreur = somme à déduire.
    const declaration = draft.cashDeclaration || {
      reste: draft.cash,
      tournee: 0,
      livreur: 0,
      ajustements: 0
    };

    const reste = Math.round((Number(declaration.reste) || 0) * 100) / 100;
    const tournee = Math.round((Number(declaration.tournee) || 0) * 100) / 100;
    const livreur = Math.round((Number(declaration.livreur) || 0) * 100) / 100;
    const ajustements = Math.round((Number(declaration.ajustements) || 0) * 100) / 100;

    // Le total est calculé à partir du détail, puis recoupé avec la caisse réelle.
    const calculatedTotal = reste + tournee - livreur + ajustements;
    const total = Math.round(
      (Number.isFinite(Number(draft.cash)) ? Number(draft.cash) : calculatedTotal) * 100
    ) / 100;

    const lines = [
      `STOCK - ${date}`,
      '',
      'Argent',
      '',
      `Reste : ${reste}€`,
      `Argent tournée : ${tournee}€`,
      `Argent donné par le livreur : ${livreur}€`
    ];

    if (Math.abs(ajustements) > 0.000001) {
      lines.push(
        `${ajustements > 0 ? '+' : ''}${ajustements}€ (autres mouvements)`
      );
    }

    lines.push('', 'Produits', '');

    items.forEach(item => {
      lines.push(`${qty(item.quantity)}${item.unit} de ${item.name}`);
    });

    const formula =
      `${reste}+${tournee}-${livreur}` +
      (Math.abs(ajustements) > 0.000001
        ? (ajustements < 0 ? String(ajustements) : `+${ajustements}`)
        : '');

    lines.push('');
    lines.push(`TOTAL : ${formula}=${total}€`);

    return lines.join('\n');
  }

  function render() {
    if (!$('calcCash')) return;

    $('calcCash').textContent = money(state.cash);
    $('calcReferences').textContent = Object.keys(state.stock).length;
    $('calcMovements').textContent = state.movements.length;

    const stockItems = Object.values(state.stock)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

    $('calcStockTable').innerHTML = stockItems.length
      ? stockItems.map(item => `
          <tr class="${item.quantity < -0.000001 ? 'is-negative' : ''}">
            <td>${safe(item.name)}</td>
            <td>
              <strong>
                ${qty(item.quantity)} ${safe(item.unit)}
                ${item.quantity < -0.000001 ? ' · stock négatif' : ''}
              </strong>
            </td>
          </tr>
        `).join('')
      : `<tr><td colspan="2">${state.initialized ? 'Stock épuisé.' : 'Aucun stock initial enregistré.'}</td></tr>`;

    $('calcHistory').innerHTML = state.movements.length
      ? [...state.movements]
          .reverse()
          .slice(0, 20)
          .map(move => `
            <article class="calc-history-item">
              <div class="calc-history-heading">
                <strong>${safe(move.label || move.type)}</strong>
                <span>
                  ${historyDateFormatter.format(new Date(move.date))}
                </span>
              </div>
              <small>
                ${move.items?.length || 0} ligne(s) produit
                ${move.cash !== null && move.cash !== undefined
                  ? ` · ${move.type === 'TOURNEE' ? '+' : ''}${money(move.cash)}`
                  : ''}
              </small>
            </article>
          `).join('')
      : '<p class="empty-state">Aucun mouvement enregistré.</p>';
  }

  function analyze() {
    $('calcError').hidden = true;
    $('calcError').textContent = '';
    closePreviewModal();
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

      const products = op.items.map(item => `
        <li>
          ${safe(item.name)} : ${sign}${qty(item.quantity)} ${safe(item.unit)}
        </li>
      `).join('');

      const cashText = op.cash === null || op.cash === undefined
        ? ''
        : `
          <p class="calc-preview-cash">
            ${op.type === 'STOCK' ? 'Reste de départ' : 'Argent tournée'} :
            ${op.type === 'TOURNEE' ? '+' : ''}${money(op.cash)}
          </p>
          ${op.type === 'TOURNEE' && op.driverAmount
            ? `<p class="calc-preview-cash">Argent donné par le livreur : −${money(op.driverAmount)}</p>`
            : ''}
          ${op.type === 'TOURNEE' && op.otherAdjustments
            ? `<p class="calc-preview-cash">Autres mouvements : ${money(op.otherAdjustments)}</p>`
            : ''}
        `;

      return `
        <section class="calc-preview-operation">
          <strong>${safe(op.label)}</strong>
          <ul>${products}</ul>
          ${cashText}
        </section>
      `;
    }).join('');

    $('calcPreview').innerHTML = `
      <div class="calc-preview-header">
        <strong>Vérification avant validation</strong>
        <span>${result.operations.length} opération(s)</span>
      </div>

      ${operationHtml}

      <p class="calc-preview-balance">
        Après validation :
        <strong>${money(result.draft.cash)}</strong> en trésorerie
        ·
        <strong>${Object.keys(result.draft.stock).length}</strong>
        références en stock
      </p>

      <section class="calc-generated-stock">
        <div class="calc-preview-header">
          <strong>Stock généré pour J+1</strong>
          <span>À copier pour le prochain relevé</span>
        </div>

        <textarea
          id="generatedStockOutput"
          class="calculator-textarea"
          rows="12"
          readonly
        >${safe(result.nextStockText)}</textarea>

        <button
          class="secondary-btn"
          id="copyGeneratedStock"
          type="button"
        >
          Copier le stock J+1
        </button>
      </section>
    `;

    $('calcPreview').hidden = false;

    $('copyGeneratedStock').addEventListener(
      'click',
      copyGeneratedStock
    );

    $('applyCalcBtn').disabled = false;
    $('applyCalcBtn').textContent = 'Valider les mouvements';

    openPreviewModal();

    $('calcInputStatus').textContent = 'Analyse terminée';
    $('calcInputStatus').classList.remove('is-warning');
  }

  function openPreviewModal() {
    const modal = $('calcPreviewModal');
    if (!modal) return;

    modal.hidden = false;
    document.body.classList.add('calc-modal-open');
    $('closeCalcPreviewBtn')?.focus();
  }

  function closePreviewModal() {
    const modal = $('calcPreviewModal');
    if (!modal) return;

    modal.hidden = true;
    document.body.classList.remove('calc-modal-open');
  }

  async function copyGeneratedStock() {
    const field = $('generatedStockOutput');

    if (!field) return;

    try {
      await navigator.clipboard.writeText(field.value);
    } catch (error) {
      field.focus();
      field.select();
      document.execCommand('copy');
    }

    $('copyGeneratedStock').textContent = 'Stock copié';
  }

  function apply() {
    if (!pending) return;

    state = pending;
    save();

    pending = null;
    closePreviewModal();

    $('calcInput').value = '';
    $('calcInputStatus').textContent = 'Mouvements enregistrés';

    $('applyCalcBtn').disabled = true;
    $('applyCalcBtn').textContent = 'Mouvements validés';

    $('calcError').hidden = true;

    render();
  }

  function exportHistory() {
    if (!state.movements.length) {
      alert('Aucun mouvement à exporter.');
      return;
    }

    const rows = [
      ['Date', 'Type', 'Libellé', 'Montant', 'Articles']
    ];

    state.movements.forEach(move => {
      rows.push([
        new Date(move.date).toLocaleString('fr-FR'),
        move.type,
        move.label || '',
        move.cash ?? '',
        (move.items || [])
          .map(item => `${item.name} ${item.quantity} ${item.unit}`)
          .join(' | ')
      ]);
    });

    const csv = '\uFEFF' + rows
      .map(row => row
        .map(value => `"${String(value).replace(/"/g, '""')}"`)
        .join(';')
      )
      .join('\n');

    const blob = new Blob(
      [csv],
      { type: 'text/csv;charset=utf-8;' }
    );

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

    $('closeCalcPreviewBtn').addEventListener('click', closePreviewModal);
    $('cancelCalcPreviewBtn').addEventListener('click', closePreviewModal);

    $('calcPreviewModal').addEventListener('click', event => {
      if (event.target === $('calcPreviewModal')) closePreviewModal();
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !$('calcPreviewModal').hidden) {
        closePreviewModal();
      }
    });

    $('clearCalcInput').addEventListener('click', () => {
      closePreviewModal();
      $('calcInput').value = '';
      $('calcError').hidden = true;
      $('calcPreview').hidden = true;

      $('applyCalcBtn').disabled = true;
      $('applyCalcBtn').textContent = 'Valider les mouvements';

      $('calcInputStatus').textContent = 'En attente';

      pending = null;
    });

    $('calcInput').addEventListener('input', () => {
      closePreviewModal();
      $('calcError').hidden = true;
      $('calcPreview').hidden = true;

      $('applyCalcBtn').disabled = true;
      $('applyCalcBtn').textContent = 'Valider les mouvements';

      $('calcInputStatus').textContent =
        $('calcInput').value.trim()
          ? 'Texte renseigné'
          : 'En attente';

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