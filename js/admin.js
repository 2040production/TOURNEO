document.addEventListener('DOMContentLoaded', async () => {
  const db = window.tourneoSupabase;
  const alertBox = document.getElementById('adminAlert');

  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

  const euros = value => new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR'
  }).format((Number(value) || 0) / 100);

  const date = value => new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(new Date(value));

  const say = (message, bad = false) => {
    alertBox.textContent = message;
    alertBox.hidden = false;
    alertBox.classList.toggle('is-error', bad);
  };

  let productCatalog = [];
  let driversCache = [];
  let toursCache = [];
  let ordersCache = [];
  let stockRows = [];
  let stockChart = null;
  let salesChart = null;

  if (!db) {
    return say('Supabase ne démarre pas. Vérifie la configuration et recharge.', true);
  }

  const { data: sessionData } = await db.auth.getSession();
  const user = sessionData.session?.user;

  if (!user) {
    return location.replace('index.html');
  }

  const {
    data: profile,
    error: profileError
  } = await db
    .from('profiles')
    .select('full_name,role,active')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError || !profile?.active || profile.role !== 'admin') {
    await db.auth.signOut();
    return location.replace('index.html');
  }

  document.getElementById('adminName').textContent =
    profile.full_name || user.email;

  document.getElementById('adminLogout').addEventListener('click', async () => {
    await db.auth.signOut();
    location.replace('index.html');
  });

  // =====================================================
  // CRÉATION DES COMPTES LIVREURS
  // =====================================================

  const createDriverForm = document.getElementById('createDriverForm');

  createDriverForm?.addEventListener('submit', async event => {
    event.preventDefault();

    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const values = new FormData(form);

    const payload = {
      username: String(values.get('username') || '').trim().toLowerCase(),
      full_name: String(values.get('full_name') || '').trim(),
      password: String(values.get('password') || '')
    };

    if (!/^[a-z0-9._-]{3,30}$/.test(payload.username)) {
      return say(
        'Pseudo invalide : 3 à 30 caractères, lettres sans accent, chiffres, point, tiret ou underscore.',
        true
      );
    }

    if (payload.password.length < 10 || payload.password.length > 72) {
      return say('Le mot de passe doit contenir entre 10 et 72 caractères.', true);
    }

    submit.disabled = true;
    submit.textContent = 'Création…';

    try {
      const { data, error } = await db.functions.invoke(
        'admin-create-driver',
        { body: payload }
      );

      if (error) {
        console.error('Création livreur :', error);

        let message = 'Création impossible. Vérifie le déploiement de la fonction et la migration pseudo.';

        try {
          const details = await error.context?.json?.();

          if (details?.error === 'username_exists') {
            message = 'Ce pseudo est déjà utilisé.';
          } else if (details?.error === 'admin_required') {
            message = 'Ton compte ne possède pas les droits administrateur.';
          } else if (details?.error === 'invalid_password') {
            message = 'Le mot de passe doit contenir au moins 10 caractères.';
          }
        } catch {}

        return say(message, true);
      }

      if (!data?.id) {
        return say(
          'Réponse serveur incomplète : vérifie la liste des livreurs avant de recommencer.',
          true
        );
      }

      form.reset();
      say(`Compte livreur « ${data.username} » créé.`);
      await loadDrivers();

    } catch (error) {
      console.error(error);
      say('Erreur réseau pendant la création du compte.', true);

    } finally {
      submit.disabled = false;
      submit.textContent = 'Créer le compte livreur';
    }
  });

  // =====================================================
  // COMMANDES
  // =====================================================

  async function loadOrders() {
    const body = document.getElementById('ordersTable');

    const { data, error } = await db
      .from('orders')
      .select('id,order_number,address,status,expected_total,created_at')
      .order('created_at', { ascending: false })
      .limit(250);

    if (error) {
      body.innerHTML =
        '<tr><td colspan="6">Chargement impossible. Vérifie les droits Data API.</td></tr>';
      throw error;
    }

    const orders = data || [];
    ordersCache = orders;

    const today = new Date().toLocaleDateString('sv-SE');

    document.getElementById('statToday').textContent =
      orders.filter(o => new Date(o.created_at).toLocaleDateString('sv-SE') === today).length;

    document.getElementById('statPending').textContent =
      orders.filter(o => o.status === 'pending').length;

    document.getElementById('statDelivery').textContent =
      orders.filter(o => o.status === 'in_delivery').length;

    document.getElementById('statRevenue').textContent =
      euros(orders.reduce((sum, o) => sum + Number(o.expected_total || 0), 0));

    body.innerHTML = orders.length
      ? orders.map(o => `
          <tr>
            <td>#${escape(o.order_number)}</td>
            <td>${escape(o.address)}</td>
            <td>${euros(o.expected_total)}</td>
            <td>
              <span class="order-status status-${escape(o.status)}">
                ${escape(statusLabel(o.status))}
              </span>
            </td>
            <td>${date(o.created_at)}</td>
            <td>
              ${['pending', 'assigned', 'in_delivery'].includes(o.status)
                ? `<button class="text-btn admin-cancel" type="button" data-id="${escape(o.id)}">Annuler</button>`
                : ''}
            </td>
          </tr>
        `).join('')
      : '<tr><td colspan="6">Aucune commande. Tu peux créer la première ci-dessus.</td></tr>';

    document.getElementById('assignOrder').innerHTML =
      orders
        .filter(o => ['pending', 'assigned', 'not_delivered'].includes(o.status))
        .map(o => `
          <option value="${escape(o.id)}">
            #${escape(o.order_number)} · ${escape(statusLabel(o.status))}
          </option>
        `).join('') || '<option value="">Aucune commande à affecter</option>';
  }

  // =====================================================
  // CATALOGUE ET STOCK CENTRAL
  // =====================================================

  async function loadProducts() {
    const list = document.getElementById('productsList');

    const { data, error } = await db
      .from('products')
      .select('id,name,unit,default_price,active')
      .order('name')
      .limit(300);

    if (error) {
      list.innerHTML = '<li>Lecture du catalogue impossible.</li>';
      throw error;
    }

    productCatalog = data || [];

    const {
      data: centralRows,
      error: stockError
    } = await db
      .from('stock_balances')
      .select('product_id,quantity_on_hand,quantity_reserved')
      .eq('location', 'central');

    if (stockError) {
      console.error('Lecture des quantités du catalogue impossible :', stockError);
      throw stockError;
    }

    const centralQuantities = new Map(
      (centralRows || []).map(row => [
        row.product_id,
        Math.max(
          0,
          Number(row.quantity_on_hand || 0) -
          Number(row.quantity_reserved || 0)
        )
      ])
    );

    list.innerHTML = data?.length
      ? data.map(p => {
          const quantity = centralQuantities.get(p.id) || 0;
          const formatted = quantity.toLocaleString('fr-FR', {
            maximumFractionDigits: 3
          });

          return `
            <li style="display:flex;align-items:center;justify-content:space-between;gap:16px;">
              <strong>${escape(p.name)}</strong>
              <strong style="white-space:nowrap;">
                ${formatted} ${escape(p.unit)}
              </strong>
            </li>
          `;
        }).join('')
      : '<li>Aucun produit au catalogue.</li>';

    document.getElementById('stockProduct').innerHTML =
      productCatalog
        .filter(p => p.active)
        .map(p => `
          <option value="${escape(p.id)}">
            ${escape(p.name)} · ${escape(p.unit)}
          </option>
        `).join('') || '<option value="">Aucun produit actif</option>';

    const chartSelect = document.getElementById('stockChartProduct');
    const chartPrevious = chartSelect.value;

    chartSelect.innerHTML = productCatalog
      .filter(p => p.active)
      .map(p => `
        <option value="${escape(p.id)}">
          ${escape(p.name)} · ${escape(p.unit)}
        </option>
      `).join('') || '<option value="">Aucun produit actif</option>';

    if (chartPrevious && productCatalog.some(p => p.id === chartPrevious && p.active)) {
      chartSelect.value = chartPrevious;
    }

    if (stockRows.length) {
      renderStockChart();
    }

    refreshOrderLinesOptions();
  }

  // =====================================================
  // LIVREURS
  // =====================================================

  async function loadDrivers() {
    const list = document.getElementById('driversList');

    const { data, error } = await db
      .from('profiles')
      .select('id,full_name,username,active')
      .eq('role', 'driver')
      .order('full_name')
      .limit(200);

    if (error) {
      list.innerHTML = '<li>Lecture des livreurs impossible.</li>';
      throw error;
    }

    const drivers = data || [];
    driversCache = drivers.filter(d => d.active);

    document.getElementById('statDrivers').textContent =
      drivers.filter(d => d.active).length;

    list.innerHTML = drivers.length
      ? drivers.map(d => `
          <li>
            <span>
              <strong>${escape(d.full_name)}</strong>
              <small>${escape(d.username || 'Ancien compte e-mail')}</small>
            </span>
            <span class="driver-list-right">
              <i class="${d.active ? 'is-active' : 'is-inactive'}">
                ${d.active ? 'Actif' : 'Inactif'}
              </i>
              <button type="button" class="text-btn" data-driver-detail="${escape(d.id)}">
                Ouvrir la fiche
              </button>
            </span>
          </li>
        `).join('')
      : '<li>Aucun profil livreur.</li>';

    const options = driversCache
      .map(d => `<option value="${escape(d.id)}">${escape(d.full_name)}</option>`)
      .join('') || '<option value="">Aucun livreur actif</option>';

    ['tourDriver', 'assignDriver', 'stockDriver'].forEach(id => {
      document.getElementById(id).innerHTML = options;
    });

    refreshTourOptions();
  }

  let selectedDriverId = null;

  const driverDetail = document.getElementById('driverDetail');

  const cashTypeLabel = {
    collection: 'Encaissement',
    remittance: 'Remise',
    expense: 'Dépense',
    adjustment: 'Ajustement',
    refund: 'Remboursement'
  };

  async function loadDriverDetail(driverId) {
    const driver = driversCache.find(d => d.id === driverId) ||
      (await db.from('profiles')
        .select('id,full_name,username,active')
        .eq('id', driverId)
        .maybeSingle()).data;

    if (!driver) {
      return say('Livreur introuvable.', true);
    }

    selectedDriverId = driverId;
    driverDetail.hidden = false;

    document.getElementById('driverDetailName').textContent =
      driver.full_name || 'Livreur';

    document.getElementById('driverDetailUsername').textContent =
      (driver.username || 'Compte e-mail') + ' · ' +
      (driver.active ? 'Actif' : 'Inactif');

    document.getElementById('toggleDriverActive').textContent =
      driver.active ? 'Désactiver le compte' : 'Réactiver le compte';

    const stockBody = document.getElementById('driverDetailStock');
    const cashBody = document.getElementById('driverDetailCash');
    const closuresBody = document.getElementById('driverDetailClosures');

    stockBody.innerHTML = '<tr><td colspan="4">Chargement…</td></tr>';
    cashBody.innerHTML = '<tr><td colspan="4">Chargement…</td></tr>';
    closuresBody.innerHTML = '<tr><td colspan="5">Chargement…</td></tr>';

    const [stockRes, cashRes, ordersRes, closuresRes] = await Promise.all([
      db.from('stock_balances')
        .select('quantity_on_hand,quantity_reserved,products(name,unit)')
        .eq('driver_id', driverId)
        .order('updated_at', { ascending: false }),

      db.from('cash_entries')
        .select('entry_type,amount,note,created_at,tours!inner(driver_id)')
        .eq('tours.driver_id', driverId)
        .order('created_at', { ascending: false })
        .limit(1000),

      db.from('orders')
        .select('id,status,collected_amount')
        .eq('assigned_driver_id', driverId),

      db.from('tour_closures')
        .select('expected_cash,actual_cash,variance,status,submitted_at')
        .eq('driver_id', driverId)
        .order('submitted_at', { ascending: false })
        .limit(15)
    ]);

    if (stockRes.error || cashRes.error || ordersRes.error || closuresRes.error) {
      say(
        'Certaines données de la fiche sont inaccessibles. Vérifie les droits de lecture Supabase.',
        true
      );
      return;
    }

    const stock = stockRes.data || [];
    const cash = cashRes.data || [];
    const orders = ordersRes.data || [];
    const closures = closuresRes.data || [];

    stockBody.innerHTML = stock.length
      ? stock.map(r => `
          <tr>
            <td>${escape(r.products?.name || 'Produit')} ${escape(r.products?.unit || '')}</td>
            <td>${escape(r.quantity_on_hand)}</td>
            <td>${escape(r.quantity_reserved)}</td>
            <td>${escape(Number(r.quantity_on_hand) - Number(r.quantity_reserved))}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="4">Aucun stock attribué.</td></tr>';

    const netCash = cash.reduce((sum, c) =>
      sum + (
        c.entry_type === 'collection' || c.entry_type === 'adjustment'
          ? Number(c.amount)
          : -Math.abs(Number(c.amount))
      ), 0);

    document.getElementById('driverCashTotal').textContent = euros(netCash);

    document.getElementById('driverDeliveredCount').textContent =
      orders.filter(o => o.status === 'delivered').length;

    document.getElementById('driverPendingClosures').textContent =
      closures.filter(c => c.status === 'submitted').length;

    cashBody.innerHTML = cash.length
      ? cash.slice(0, 30).map(c => `
          <tr>
            <td>${date(c.created_at)}</td>
            <td>${escape(cashTypeLabel[c.entry_type] || c.entry_type)}</td>
            <td>${euros(c.amount)}</td>
            <td>${escape(c.note || '—')}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="4">Aucun mouvement financier enregistré.</td></tr>';

    closuresBody.innerHTML = closures.length
      ? closures.map(c => `
          <tr>
            <td>${date(c.submitted_at)}</td>
            <td>${euros(c.expected_cash)}</td>
            <td>${euros(c.actual_cash)}</td>
            <td>${euros(c.variance)}</td>
            <td>
              ${c.status === 'submitted' ? 'À contrôler' :
                c.status === 'approved' ? 'Validée' : 'Renvoyée'}
            </td>
          </tr>
        `).join('')
      : '<tr><td colspan="5">Aucune clôture enregistrée.</td></tr>';
  }

  async function manageDriver(payload) {
    const { data, error } = await db.functions.invoke(
      'admin-manage-driver',
      { body: payload }
    );

    if (error) {
      console.error(error);

      let msg = 'Opération impossible. Vérifie le déploiement de admin-manage-driver.';

      try {
        const d = await error.context?.json?.();

        if (d?.error === 'admin_required') {
          msg = 'Droits administrateur requis.';
        } else if (d?.error === 'invalid_password') {
          msg = 'Le mot de passe doit contenir entre 10 et 72 caractères.';
        }
      } catch {}

      say(msg, true);
      return false;
    }

    return !!data?.success;
  }

  document.getElementById('driversList').addEventListener('click', event => {
    const b = event.target.closest('[data-driver-detail]');
    if (b) loadDriverDetail(b.dataset.driverDetail);
  });

  document.getElementById('closeDriverDetail').addEventListener('click', () => {
    driverDetail.hidden = true;
    selectedDriverId = null;
  });

  document.getElementById('editDriverName').addEventListener('click', async () => {
    if (!selectedDriverId) return;

    const d = driversCache.find(x => x.id === selectedDriverId);
    const name = prompt('Nom affiché du livreur :', d?.full_name || '');

    if (name === null || !name.trim()) return;

    if (await manageDriver({
      action: 'update_name',
      driver_id: selectedDriverId,
      full_name: name.trim()
    })) {
      say('Nom du livreur modifié.');
      await loadDrivers();
      await loadDriverDetail(selectedDriverId);
    }
  });

  document.getElementById('resetDriverPassword').addEventListener('click', async () => {
    if (!selectedDriverId) return;

    const password = prompt('Nouveau mot de passe (10 caractères minimum) :');

    if (password === null) return;

    if (password.length < 10 || password.length > 72) {
      return say('Le mot de passe doit contenir entre 10 et 72 caractères.', true);
    }

    if (await manageDriver({
      action: 'reset_password',
      driver_id: selectedDriverId,
      password
    })) {
      say('Mot de passe réinitialisé. Transmets-le au livreur par un canal privé.');
    }
  });

  document.getElementById('toggleDriverActive').addEventListener('click', async () => {
    if (!selectedDriverId) return;

    const d = driversCache.find(x => x.id === selectedDriverId);
    const active = !d?.active;

    if (!confirm(
      active
        ? 'Réactiver ce compte livreur ?'
        : 'Désactiver ce compte ? Le livreur ne pourra plus accéder à son espace.'
    )) return;

    if (await manageDriver({
      action: 'set_active',
      driver_id: selectedDriverId,
      active
    })) {
      say(active ? 'Compte réactivé.' : 'Compte désactivé.');
      await loadDrivers();
      await loadDriverDetail(selectedDriverId);
    }
  });

  // =====================================================
  // TOURNÉES
  // =====================================================

  async function loadTours() {
    const body = document.getElementById('toursTable');

    const { data, error } = await db
      .from('tours')
      .select('id,driver_id,status,created_at,profiles!tours_driver_id_fkey(full_name)')
      .in('status', ['planned', 'in_progress'])
      .order('created_at', { ascending: false })
      .limit(150);

    if (error) {
      body.innerHTML = '<tr><td colspan="3">Chargement des tournées impossible.</td></tr>';
      throw error;
    }

    toursCache = data || [];

    body.innerHTML = toursCache.length
      ? toursCache.map(t => `
          <tr>
            <td>${escape(t.profiles?.full_name || 'Livreur')}</td>
            <td>${t.status === 'in_progress' ? 'En cours' : 'Prévue'}</td>
            <td>${date(t.created_at)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="3">Aucune tournée ouverte.</td></tr>';

    refreshTourOptions();
  }

  function refreshTourOptions() {
    const driverId = document.getElementById('assignDriver')?.value;

    const list = toursCache.filter(t =>
      !driverId || t.driver_id === driverId
    );

    document.getElementById('assignTour').innerHTML =
      list.map(t => `
        <option value="${escape(t.id)}">
          ${escape(t.profiles?.full_name || 'Livreur')} ·
          ${t.status === 'in_progress' ? 'En cours' : 'Prévue'}
        </option>
      `).join('') || '<option value="">Crée une tournée pour ce livreur</option>';
  }

  // =====================================================
  // ARTICLES DE COMMANDE
  // =====================================================

  function refreshOrderLinesOptions() {
    const lines = document.querySelectorAll('.order-line');

    const options = productCatalog
      .filter(p => p.active)
      .map(p => `
        <option
          value="${escape(p.id)}"
          data-name="${escape(p.name)}"
          data-unit="${escape(p.unit)}"
          data-price="${escape(Number(p.default_price) / 100)}"
        >
          ${escape(p.name)} · ${escape(p.unit)}
        </option>
      `).join('');

    lines.forEach(line => {
      const select = line.querySelector('[name="product_id"]');
      const previous = select.value;

      select.innerHTML =
        options || '<option value="">Ajoute d’abord un produit au catalogue</option>';

      if (previous) select.value = previous;
    });
  }

  function addOrderLine() {
    const row = document.createElement('div');
    row.className = 'order-line';

    const options = productCatalog
      .filter(p => p.active)
      .map(p => `
        <option
          value="${escape(p.id)}"
          data-unit="${escape(p.unit)}"
          data-price="${escape(Number(p.default_price) / 100)}"
        >
          ${escape(p.name)} · ${escape(p.unit)}
        </option>
      `).join('');

    row.innerHTML = `
      <label>
        Produit
        <select name="product_id" required>
          ${options || '<option value="">Ajoute un produit</option>'}
        </select>
      </label>

      <label>
        Quantité
        <input name="quantity" type="number" min="0.001" step="0.001" value="1" required>
      </label>

      <label>
        Prix unitaire (€)
        <input name="unit_price" type="number" min="0" step="0.01" value="0" required>
      </label>

      <button class="remove-line" type="button" aria-label="Retirer cet article">×</button>
    `;

    document.getElementById('orderLines').appendChild(row);

    const select = row.querySelector('select');

    if (select.selectedOptions[0]) {
      row.querySelector('[name="unit_price"]').value =
        select.selectedOptions[0].dataset.price || '0';
    }
  }
    // =====================================================
  // GRAPHIQUE DE RÉPARTITION DES STOCKS
  // =====================================================

  function renderStockChart() {
    const select = document.getElementById('stockChartProduct');

    const selected =
      select.value || productCatalog.find(p => p.active)?.id || '';

    const product = productCatalog.find(p => p.id === selected);
    const rows = stockRows.filter(r => r.product_id === selected);

    const grouped = new Map();

    rows.forEach(r => {
      const label = r.location === 'central'
        ? 'Réserve générale'
        : (r.profiles?.full_name || 'Livreur');

      const available = Math.max(
        0,
        Number(r.quantity_on_hand || 0) -
        Number(r.quantity_reserved || 0)
      );

      grouped.set(label, (grouped.get(label) || 0) + available);
    });

    const labels = [...grouped.keys()];
    const values = [...grouped.values()];

    const empty = document.getElementById('stockChartEmpty');
    empty.hidden = values.some(v => v > 0);

    document.getElementById('stockChartLegend').innerHTML =
      labels.map((label, i) => `
        <div class="stock-legend-item">
          <span class="stock-legend-dot" style="--legend-index:${i}"></span>
          <span>${escape(label)}</span>
          <strong>
            ${values[i].toLocaleString('fr-FR')} ${escape(product?.unit || '')}
          </strong>
        </div>
      `).join('') ||
      '<span class="stock-legend-muted">Aucun emplacement pour ce produit.</span>';

    if (!window.Chart) return;

    const canvas = document.getElementById('stockDistributionChart');

    if (stockChart) stockChart.destroy();

    stockChart = new Chart(canvas, {
      type: 'doughnut',

      data: {
        labels,
        datasets: [{
          data: values,
          backgroundColor: [
            '#9272f5',
            '#42c9a0',
            '#5b9de8',
            '#f0b35b',
            '#e879a8',
            '#70c6d8',
            '#a6b0c5'
          ],
          borderColor: '#151d30',
          borderWidth: 4,
          hoverOffset: 7
        }]
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',

        plugins: {
          legend: {
            display: false
          },

          tooltip: {
            callbacks: {
              label: ctx =>
                `${ctx.label}: ${Number(ctx.raw).toLocaleString('fr-FR')} ${product?.unit || ''}`
            }
          }
        }
      }
    });
  }

  // =====================================================
  // CHARGEMENT DES STOCKS
  // =====================================================

  async function loadCentralStock() {
    const body = document.getElementById('centralStock');

    const { data, error } = await db
      .from('stock_balances')
      .select('product_id,location,driver_id,quantity_on_hand,quantity_reserved,products(name,unit),profiles(full_name)')
      .order('updated_at', { ascending: false })
      .limit(500);

    if (error) {
      body.innerHTML = '<tr><td colspan="3">Stocks indisponibles.</td></tr>';
      throw error;
    }

    stockRows = data || [];

    body.innerHTML = stockRows.length
      ? stockRows.map(r => {
          const available =
            Number(r.quantity_on_hand) - Number(r.quantity_reserved || 0);

          return `
            <tr>
              <td>
                ${r.location === 'central'
                  ? 'Réserve générale'
                  : escape(r.profiles?.full_name || 'Livreur')}
              </td>

              <td>
                ${escape(r.products?.name || 'Produit')}
                <small>${escape(r.products?.unit || '')}</small>
              </td>

              <td>
                <strong>
                  ${available.toLocaleString('fr-FR', { maximumFractionDigits: 3 })}
                </strong>

                ${Number(r.quantity_reserved || 0) > 0
                  ? `<small>${escape(r.quantity_reserved)} réservé</small>`
                  : ''}
              </td>
            </tr>
          `;
        }).join('')
      : '<tr><td colspan="3">Aucun stock enregistré. Ajoute une réception ci-dessus.</td></tr>';

    document.getElementById('stockLineCount').textContent =
      `${stockRows.length} ligne${stockRows.length > 1 ? 's' : ''}`;

    const chartSelect = document.getElementById('stockChartProduct');
    const previous = chartSelect.value;

    chartSelect.innerHTML = productCatalog
      .filter(p => p.active)
      .map(p => `
        <option value="${escape(p.id)}">
          ${escape(p.name)} · ${escape(p.unit)}
        </option>
      `).join('') || '<option value="">Aucun produit actif</option>';

    if (previous && productCatalog.some(p => p.id === previous && p.active)) {
      chartSelect.value = previous;
    }

    renderStockChart();
  }

  document.getElementById('stockChartProduct')
    .addEventListener('change', renderStockChart);

  // =====================================================
  // GRAPHIQUE DES VENTES
  // =====================================================

  async function loadSalesChart() {
    const periodSelect = document.getElementById('salesPeriod');
    const days = Number(periodSelect?.value) || 30;

    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (days - 1));

    const { data, error } = await db
      .from('orders')
      .select('expected_total,created_at,status')
      .gte('created_at', start.toISOString())
      .order('created_at', { ascending: true })
      .limit(1000);

    const empty = document.getElementById('salesChartEmpty');
    const revenueNode = document.getElementById('salesRevenue');
    const countNode = document.getElementById('salesOrderCount');

    if (error) {
      console.error('Chargement du graphique des ventes impossible :', error);

      empty.textContent =
        'Graphique indisponible : vérifie les droits de lecture des commandes.';

      empty.hidden = false;
      revenueNode.textContent = '—';
      countNode.textContent = '—';

      if (salesChart) {
        salesChart.destroy();
        salesChart = null;
      }

      return;
    }

    const delivered = (data || []).filter(order =>
      order.status === 'delivered'
    );

    const buckets = new Map();

    for (let i = 0; i < days; i++) {
      const day = new Date(start);
      day.setDate(start.getDate() + i);

      const key = day.toLocaleDateString('sv-SE');
      buckets.set(key, 0);
    }

    delivered.forEach(order => {
      const key = new Date(order.created_at).toLocaleDateString('sv-SE');

      if (buckets.has(key)) {
        buckets.set(
          key,
          buckets.get(key) + (Number(order.expected_total) || 0) / 100
        );
      }
    });

    const labels = [...buckets.keys()];
    const values = [...buckets.values()];

    const total = delivered.reduce(
      (sum, order) => sum + (Number(order.expected_total) || 0),
      0
    );

    const totalDaily = values.reduce((sum, value) => sum + value, 0);
    const hasSales = delivered.length > 0 && totalDaily > 0;

    revenueNode.textContent = euros(total);
    countNode.textContent = String(delivered.length);

    empty.textContent = hasSales
      ? ''
      : 'Aucune vente livrée sur cette période';

    empty.hidden = hasSales;

    if (!window.Chart) return;

    const canvas = document.getElementById('salesChart');

    if (salesChart) {
      salesChart.destroy();
      salesChart = null;
    }

    canvas.style.display = hasSales ? 'block' : 'none';

    if (!hasSales) return;

    const maxValue = Math.max(...values, 0);

    const niceMax =
      maxValue <= 10 ? 10 :
      maxValue <= 25 ? 25 :
      maxValue <= 50 ? 50 :
      maxValue <= 100 ? 100 :
      Math.ceil(maxValue / 100) * 100;

    const currency = new Intl.NumberFormat('fr-FR', {
      style: 'currency',
      currency: 'EUR',
      maximumFractionDigits: 0
    });

    const shortDate = value => {
      const parts = String(value).split('-');
      return parts.length === 3
        ? `${parts[2]}/${parts[1]}`
        : value;
    };

    salesChart = new Chart(canvas, {
      type: 'line',

      data: {
        labels,

        datasets: [{
          label: 'Ventes livrées',
          data: values,
          borderColor: '#a58bff',
          backgroundColor: 'rgba(146,114,245,.16)',
          borderWidth: 3,
          fill: true,
          tension: .38,
          cubicInterpolationMode: 'monotone',
          pointRadius: context => context.raw > 0 ? 3 : 0,
          pointHoverRadius: 6,
          pointHitRadius: 12,
          pointBackgroundColor: '#d2c5ff',
          pointBorderColor: '#9272f5',
          pointBorderWidth: 2,
          spanGaps: false
        }]
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          intersect: false,
          mode: 'index'
        },

        layout: {
          padding: {
            top: 8,
            right: 12,
            bottom: 0,
            left: 4
          }
        },

        plugins: {
          legend: {
            display: false
          },

          tooltip: {
            displayColors: false,
            backgroundColor: '#111a2b',
            borderColor: 'rgba(165,139,255,.4)',
            borderWidth: 1,
            padding: 11,
            titleColor: '#c6b8ff',
            bodyColor: '#fff',

            callbacks: {
              title: items => shortDate(items[0]?.label || ''),
              label: context => ' ' + currency.format(context.parsed.y)
            }
          }
        },

        scales: {
          x: {
            grid: {
              display: false
            },

            ticks: {
              color: '#8795ad',
              maxTicksLimit: days === 7 ? 7 : days === 30 ? 8 : 10,
              maxRotation: 0,
              autoSkip: true,

              callback: function (value) {
                return shortDate(this.getLabelForValue(value));
              }
            },

            border: {
              display: false
            }
          },

          y: {
            beginAtZero: true,
            min: 0,
            max: niceMax,

            grid: {
              color: 'rgba(255,255,255,.065)',
              drawTicks: false
            },

            ticks: {
              color: '#8795ad',
              count: 5,
              padding: 10,
              callback: value => currency.format(value)
            },

            border: {
              display: false
            }
          }
        }
      }
    });
  }

  // =====================================================
  // CLÔTURES
  // =====================================================

  async function loadClosures() {
    const body = document.getElementById('closuresTable');

    const { data, error } = await db
      .from('tour_closures')
      .select('id,expected_cash,actual_cash,variance,driver_note,submitted_at,profiles!tour_closures_driver_id_fkey(full_name)')
      .eq('status', 'submitted')
      .order('submitted_at', { ascending: false })
      .limit(100);

    if (error) {
      body.innerHTML = '<tr><td colspan="6">Clôtures indisponibles.</td></tr>';
      throw error;
    }

    body.innerHTML = data?.length
      ? data.map(c => `
          <tr>
            <td>${escape(c.profiles?.full_name || 'Livreur')}</td>
            <td>${euros(c.expected_cash)}</td>
            <td>${euros(c.actual_cash)}</td>
            <td>${euros(c.variance)}</td>
            <td>${escape(c.driver_note || '—')}</td>
            <td>
              <button class="text-btn" data-review="${escape(c.id)}" data-approved="true">
                Valider
              </button>

              <button class="text-btn admin-cancel" data-review="${escape(c.id)}" data-approved="false">
                Renvoyer
              </button>
            </td>
          </tr>
        `).join('')
      : '<tr><td colspan="6">Aucune clôture en attente.</td></tr>';
  }

  // =====================================================
  // ACTUALISATION GÉNÉRALE
  // =====================================================

  async function refresh() {
    document.getElementById('refreshAdmin').disabled = true;

    try {
      await Promise.all([
        loadOrders(),
        loadProducts(),
        loadDrivers(),
        loadTours(),
        loadCentralStock(),
        loadClosures(),
        loadSalesChart()
      ]);

      alertBox.hidden = true;

    } catch (error) {
      console.error(error);

      say(
        'Certaines données n’ont pas pu être chargées. Recharge ou vérifie la configuration Supabase.',
        true
      );

    } finally {
      document.getElementById('refreshAdmin').disabled = false;
    }
  }

  document.getElementById('refreshAdmin').addEventListener('click', refresh);
  document.getElementById('salesPeriod').addEventListener('change', loadSalesChart);
    // =====================================================
  // AJOUT D'UN PRODUIT AVEC STOCK INITIAL
  // =====================================================

  document.getElementById('productForm').addEventListener('submit', async event => {
    event.preventDefault();

    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');

    const values = Object.fromEntries(new FormData(form));
    const initialStock = Number(values.initial_stock || 0);

    if (!Number.isFinite(initialStock) || initialStock < 0) {
      return say(
        'Le stock initial doit être un nombre positif ou égal à zéro.',
        true
      );
    }

    submit.disabled = true;

    try {
      const { data: product, error } = await db
        .from('products')
        .insert({
          name: values.name.trim(),
          unit: values.unit.trim(),
          default_price: 0
        })
        .select('id')
        .single();

      if (error) {
        console.error('Création du produit :', error);

        return say(
          error.code === '23505'
            ? 'Ce produit et cette unité existent déjà.'
            : 'Produit non ajouté. Vérifie les champs et les droits Supabase.',
          true
        );
      }

      if (initialStock > 0) {
        const { error: stockError } = await db.rpc(
          'receive_central_stock',
          {
            p_product_id: product.id,
            p_quantity: initialStock,
            p_note: 'Stock initial à la création du produit'
          }
        );

        if (stockError) {
          console.error(
            'Produit créé mais stock initial non enregistré :',
            stockError
          );

          await Promise.all([
            loadProducts(),
            loadCentralStock()
          ]);

          return say(
            'Produit créé, mais le stock initial n’a pas été ajouté. Ajoute cette quantité depuis Gestion des stocks.',
            true
          );
        }
      }

      form.reset();

      say(
        initialStock > 0
          ? 'Produit créé et stock initial ajouté à la réserve générale.'
          : 'Produit ajouté au catalogue.'
      );

      await Promise.all([
        loadProducts(),
        loadCentralStock()
      ]);

    } catch (error) {
      console.error('Erreur création produit :', error);
      say('Erreur pendant la création du produit.', true);

    } finally {
      submit.disabled = false;
    }
  });

  // =====================================================
  // LIGNES DE COMMANDE
  // =====================================================

  document.getElementById('addOrderLine')
    .addEventListener('click', addOrderLine);

  document.getElementById('assignDriver')
    .addEventListener('change', refreshTourOptions);

  document.getElementById('orderLines').addEventListener('change', event => {
    const line = event.target.closest('.order-line');

    if (!line) return;

    if (event.target.matches('[name="product_id"]')) {
      line.querySelector('[name="unit_price"]').value =
        event.target.selectedOptions[0]?.dataset.price || '0';
    }

    updateOrderTotal();
  });

  document.getElementById('orderLines')
    .addEventListener('input', updateOrderTotal);

  document.getElementById('orderLines').addEventListener('click', event => {
    if (!event.target.matches('.remove-line')) return;

    event.target.closest('.order-line').remove();
    updateOrderTotal();
  });

  function updateOrderTotal() {
    const total = [...document.querySelectorAll('.order-line')]
      .reduce((sum, line) => {
        return sum +
          (Number(line.querySelector('[name="quantity"]').value) || 0) *
          (Number(line.querySelector('[name="unit_price"]').value) || 0);
      }, 0);

    document.getElementById('orderTotal').value = total.toFixed(2);
  }

  // =====================================================
  // CRÉATION D'UNE COMMANDE
  // =====================================================

  document.getElementById('orderForm').addEventListener('submit', async event => {
    event.preventDefault();

    const form = event.currentTarget;
    const v = Object.fromEntries(new FormData(form));

    const items = [...document.querySelectorAll('.order-line')].map(line => ({
      product_id: line.querySelector('[name="product_id"]').value,
      quantity: Number(line.querySelector('[name="quantity"]').value),
      unit_price: Number(line.querySelector('[name="unit_price"]').value)
    }));

    if (!items.length) {
      return say('Ajoute au moins un article à la commande.', true);
    }

    const { error } = await db.rpc('create_order_with_items', {
      p_customer_name: 'Sans nom',
      p_address: v.address.trim(),
      p_instructions: v.instructions.trim(),
      p_expected_total: Number(v.expected_total),
      p_items: items
    });

    if (error) {
      console.error(error);

      return say(
        'Commande non créée : vérifie que la migration des fonctions métier est installée et que les champs sont valides.',
        true
      );
    }

    form.reset();

    document.getElementById('orderLines').replaceChildren();
    document.getElementById('orderTotal').value = '0';

    say('Commande et articles enregistrés dans Supabase.');

    await Promise.all([
      loadOrders(),
      loadClosures()
    ]);
  });

  // =====================================================
  // CRÉATION D'UNE TOURNÉE
  // =====================================================

  document.getElementById('tourForm').addEventListener('submit', async event => {
    event.preventDefault();

    const form = event.currentTarget;
    const driverId = new FormData(form).get('driver_id');

    const { error } = await db.rpc('create_tour', {
      p_driver_id: driverId
    });

    if (error) {
      console.error(error);

      return say(
        'Tournée non créée : vérifie que la migration des fonctions métier est installée.',
        true
      );
    }

    say('Tournée créée.');
    await loadTours();
  });

  // =====================================================
  // AFFECTATION D'UNE COMMANDE
  // =====================================================

  document.getElementById('assignForm').addEventListener('submit', async event => {
    event.preventDefault();

    const form = event.currentTarget;
    const v = Object.fromEntries(new FormData(form));

    const { error } = await db.rpc('assign_order', {
      p_order_id: v.order_id,
      p_driver_id: v.driver_id,
      p_tour_id: v.tour_id
    });

    if (error) {
      console.error(error);

      const msg = error.message?.includes('insufficient_driver_stock')
        ? 'Stock disponible insuffisant pour cette affectation.'
        : 'Affectation refusée : vérifie la tournée, les articles, le stock et la migration RPC.';

      return say(msg, true);
    }

    say('Commande affectée et stock réservé.');

    await Promise.all([
      loadOrders(),
      loadTours(),
      loadCentralStock()
    ]);
  });

  // =====================================================
  // FORMULAIRE DE MOUVEMENT DE STOCK
  // =====================================================

  const stockOperation = document.getElementById('stockOperation');
  const stockDriverField = document.getElementById('stockDriverField');

  function updateStockForm() {
    const needsDriver =
      stockOperation.value !== 'receive_central_stock';

    stockDriverField.hidden = !needsDriver;
    stockDriverField.style.display = needsDriver ? '' : 'none';

    document.getElementById('stockDriver').required = needsDriver;
  }

  stockOperation.addEventListener('change', updateStockForm);
  updateStockForm();

  document.getElementById('stockForm').addEventListener('submit', async event => {
    event.preventDefault();

    // On conserve une référence directe au formulaire.
    // event.currentTarget peut devenir null après un await.
    const form = event.currentTarget;

    const quantityInput = form.querySelector('[name="quantity"]');
    const noteInput = form.querySelector('[name="note"]');

    const v = Object.fromEntries(new FormData(form));

    const quantity = Number(v.quantity);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      return say('La quantité doit être supérieure à zéro.', true);
    }

    const args = {
      p_product_id: v.product_id,
      p_quantity: quantity,
      p_note: v.note || ''
    };

    if (v.operation !== 'receive_central_stock') {
      args.p_driver_id = v.driver_id;
    }

    const submit = form.querySelector('button[type="submit"]');

    if (submit) submit.disabled = true;

    try {
      const { error } = await db.rpc(v.operation, args);

      if (error) {
        console.error('Erreur mouvement de stock :', error);

        return say(
          'Mouvement refusé : vérifie la fonction Supabase et les paramètres.',
          true
        );
      }

      if (quantityInput) quantityInput.value = '';
      if (noteInput) noteInput.value = '';

      say(
        v.operation === 'receive_central_stock'
          ? 'Quantité ajoutée à la réserve générale.'
          : v.operation === 'restock_driver'
            ? 'Stock transféré au livreur.'
            : 'Stock retourné à la réserve générale.'
      );

      await Promise.all([
        loadCentralStock(),
        loadProducts()
      ]);

    } catch (error) {
      console.error('Erreur inattendue de stock :', error);
      say('Erreur pendant le mouvement de stock.', true);

    } finally {
      if (submit) submit.disabled = false;
    }
  });

  // =====================================================
  // VALIDATION DES CLÔTURES
  // =====================================================

  document.getElementById('closuresTable').addEventListener('click', async event => {
    const button = event.target.closest('[data-review]');

    if (!button) return;

    const approved = button.dataset.approved === 'true';

    const note = prompt(
      approved
        ? 'Commentaire de validation (facultatif)'
        : 'Motif du retour demandé :',
      ''
    ) || '';

    const { error } = await db.rpc('review_tour_closure', {
      p_closure_id: button.dataset.review,
      p_approved: approved,
      p_note: note
    });

    if (error) {
      console.error(error);

      return say(
        'La clôture n’a pas pu être traitée. Vérifie qu’elle est encore en attente.',
        true
      );
    }

    say(approved ? 'Clôture validée.' : 'Clôture renvoyée au livreur.');

    await loadClosures();
  });

  // =====================================================
  // ANNULATION DES COMMANDES
  // =====================================================

  document.getElementById('ordersTable').addEventListener('click', async event => {
    const button = event.target.closest('[data-id]');

    if (!button) return;

    const id = button.dataset.id;

    if (!confirm('Annuler cette commande ? Elle restera dans l’historique.')) {
      return;
    }

    const note = prompt('Motif de l’annulation (facultatif) :', '') || '';

    const { error } = await db.rpc('cancel_order', {
      p_order_id: id,
      p_note: note
    });

    if (error) {
      console.error(error);
      return say('La commande n’a pas pu être annulée.', true);
    }

    say('Commande annulée.');
    await loadOrders();
  });

  // =====================================================
  // LIBELLÉS DES STATUTS
  // =====================================================

  function statusLabel(status) {
    return ({
      pending: 'À attribuer',
      assigned: 'Attribuée',
      in_delivery: 'En livraison',
      delivered: 'Livrée',
      not_delivered: 'Non livrée',
      cancelled: 'Annulée'
    })[status] || status;
  }

  // =====================================================
  // INITIALISATION
  // =====================================================

  await refresh();

  // =====================================================
  // SYNCHRONISATION EN TEMPS RÉEL
  // =====================================================

  db.channel('tourneo-admin-live')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'orders' },
      refresh
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'products' },
      refresh
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'stock_balances' },
      refresh
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'tours' },
      refresh
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'tour_closures' },
      refresh
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'profiles' },
      refresh
    )
    .subscribe();

});