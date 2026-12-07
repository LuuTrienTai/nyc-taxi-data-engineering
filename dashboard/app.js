'use strict';

const $ = (id) => document.getElementById(id);
const count = new Intl.NumberFormat('en-US');
const compactCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const compactMoney = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
});

const ROUTE_VIEW_IDS = {
  '/transport/overview': 'view-transport-overview',
  '/transport/spatial': 'view-transport-spatial',
  '/transport/weather': 'view-transport-weather',
  '/business/overview': 'view-business-overview',
  '/business/zones': 'view-business-zones',
  '/business/pricing': 'view-business-pricing',
  '/de/pipeline': 'view-de-pipeline',
  '/de/quality': 'view-de-quality',
  '/de/warehouse': 'view-de-warehouse',
};

const FILTERABLE_ROUTES = new Set([
  '/transport/overview',
  '/transport/spatial',
  '/transport/weather',
  '/business/overview',
  '/business/zones',
  '/business/pricing',
]);

const STAR_LAYOUT = {
  dim_date: { x: 135, y: 105 },
  dim_zone: { x: 135, y: 260 },
  dim_weather: { x: 135, y: 415 },
  fact_trip: { x: 485, y: 260 },
  agg_daily_trips: { x: 875, y: 105 },
  agg_hourly_zone: { x: 875, y: 260 },
  agg_zone_revenue: { x: 875, y: 415 },
};

const STAR_EDGES = [
  { from: 'fact_trip', to: 'dim_date', label: 'pickup_date', type: 'fk', curve: 0 },
  { from: 'fact_trip', to: 'dim_zone', label: 'pickup_location_id', type: 'fk', curve: -36 },
  { from: 'fact_trip', to: 'dim_zone', label: 'dropoff_location_id', type: 'fk', curve: 36 },
  { from: 'fact_trip', to: 'dim_weather', label: 'pickup_hour', type: 'fk', curve: 0 },
  { from: 'fact_trip', to: 'agg_daily_trips', label: 'daily rollup', type: 'lineage', curve: 0 },
  { from: 'fact_trip', to: 'agg_hourly_zone', label: 'hourly rollup', type: 'lineage', curve: 0 },
  { from: 'fact_trip', to: 'agg_zone_revenue', label: 'zone rollup', type: 'lineage', curve: 0 },
];

const state = {
  user: null,
  demoAccounts: [],
  route: '/login',
  catalog: null,
  stats: null,
  corridors: null,
  economics: null,
  distance: null,
  audit: null,
  warehouse: null,
  goldData: null,
  stage: 'bronze',
  run: '',
  reason: '',
  quarantinePage: 1,
  goldTable: 'fact_trip',
  goldPage: 1,
  revision: 0,
};

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function option(select, value, label) {
  const opt = el('option', label);
  opt.value = value;
  select.append(opt);
}

function showError(message) {
  $('error').textContent = message;
  $('error').hidden = !message;
}

function formatCompactCount(v) {
  return Math.abs(v) >= 1000 ? compactCount.format(v) : count.format(v);
}

function formatCompactMoney(v) {
  return Math.abs(v) >= 1000 ? compactMoney.format(v) : money.format(v);
}

async function apiGet(path, params = {}) {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) query.set(k, String(v));
  }
  const qs = query.toString();
  const res = await fetch('/api/' + path + (qs ? '?' + qs : ''), { credentials: 'same-origin' });
  const data = await res.json();
  if (res.status === 401) {
    handleSessionExpired(data.error || 'Please sign in again.');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) throw new Error(data.error || 'Unable to load data.');
  return data;
}

async function apiPost(path, body = {}) {
  const res = await fetch('/api/' + path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

function handleSessionExpired(message) {
  state.user = null;
  state.catalog = null;
  document.body.dataset.auth = 'unauthenticated';
  $('app-shell').hidden = true;
  $('login-view').hidden = false;
  if (message) {
    $('login-error').textContent = message;
    $('login-error').hidden = false;
  }
  if (location.pathname !== '/login') {
    history.replaceState(null, '', '/login');
  }
}

function renderKpis(container, items) {
  container.replaceChildren();
  for (const [title, value, detail] of items) {
    const card = el('div', undefined, 'kpi');
    card.append(el('span', title), el('strong', value));
    if (detail) {
      const sub = el('small', detail);
      sub.title = detail;
      card.append(sub);
    }
    container.append(card);
  }
}

function renderPageControls(target, page, totalPages, totalRows, onPageChange) {
  const controls = el('div', undefined, 'page-controls');
  const prev = el('button', 'Previous', 'quiet');
  prev.type = 'button';
  prev.disabled = page <= 1;
  prev.addEventListener('click', () => onPageChange(page - 1));

  const next = el('button', 'Next', 'quiet');
  next.type = 'button';
  next.disabled = page >= totalPages;
  next.addEventListener('click', () => onPageChange(page + 1));

  const info = el(
    'span',
    `Page ${count.format(page)} of ${count.format(totalPages)} (${count.format(totalRows)} rows)`,
    'page-info',
  );

  const form = el('form', undefined, 'page-jump');
  const input = el('input');
  input.type = 'number';
  input.min = '1';
  input.max = String(totalPages);
  input.step = '1';
  input.value = String(page);
  input.setAttribute('aria-label', 'Page number');
  input.disabled = totalPages <= 1;

  const go = el('button', 'Go', 'quiet');
  go.type = 'submit';
  go.disabled = totalPages <= 1;

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const parsed = Number.parseInt(input.value, 10);
    if (!Number.isFinite(parsed)) return;
    const targetPage = Math.min(Math.max(parsed, 1), totalPages);
    if (targetPage !== page) onPageChange(targetPage);
  });

  form.append(el('span', 'Go to page'), input, go);
  controls.append(prev, next, info, form);
  target.replaceChildren(controls);
}

function renderGoldTable(target, rows, emptyMessage = 'No records match the current selection.') {
  if (!rows.length) {
    target.replaceChildren(el('p', emptyMessage, 'muted'));
    return;
  }
  const keys = Object.keys(rows[0]);
  const table = el('table');
  const header = table.createTHead().insertRow();
  for (const key of keys) {
    const cell = el('th', key);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const key of keys) {
      const td = tr.insertCell();
      const val = row[key];
      td.textContent = val === null || val === undefined ? '—' : String(val);
    }
  }
  target.replaceChildren(table);
}

function preview(title, payload) {
  const details = el('details');
  details.append(el('summary', title), el('pre', JSON.stringify(payload, null, 2)));
  return details;
}

/* ==================== AUTH & NAVIGATION ==================== */

function renderRoleQuickCards() {
  const container = $('role-quick-cards');
  container.replaceChildren();
  for (const acct of state.demoAccounts) {
    const card = el('button', undefined, 'role-card');
    card.type = 'button';
    card.setAttribute('aria-pressed', 'false');

    const head = el('div', undefined, 'role-card-head');
    head.append(el('strong', acct.display_name), el('span', acct.badge, 'role-card-badge'));

    const routesWrap = el('div', undefined, 'role-card-routes');
    for (const lbl of acct.route_labels || []) {
      routesWrap.append(el('span', lbl));
    }

    const ctaText = acct.default_password
      ? `Click to sign in as ${acct.username} / ${acct.default_password} →`
      : `Click to fill username "${acct.username}"`;
    const cta = el('span', ctaText, 'role-card-cta');

    card.append(head, el('p', acct.summary), routesWrap, cta);
    card.addEventListener('click', async () => {
      container.querySelectorAll('.role-card').forEach((n) => n.setAttribute('aria-pressed', 'false'));
      card.setAttribute('aria-pressed', 'true');
      $('login-username').value = acct.username;
      if (acct.default_password) {
        $('login-password').value = acct.default_password;
        await performLogin(acct.username, acct.default_password);
      } else {
        $('login-password').value = '';
        $('login-password').focus();
      }
    });
    container.append(card);
  }
}

async function performLogin(username, password) {
  $('login-error').hidden = true;
  $('login-submit').disabled = true;
  try {
    const res = await apiPost('auth/login', { username, password });
    state.user = res.user;
    await enterAuthenticatedShell(res.user.home);
  } catch (err) {
    $('login-error').textContent = err.message;
    $('login-error').hidden = false;
  } finally {
    $('login-submit').disabled = false;
  }
}

async function enterAuthenticatedShell(preferredRoute) {
  document.body.dataset.auth = 'authenticated';
  $('login-view').hidden = true;
  $('app-shell').hidden = false;

  $('user-role-badge').textContent = state.user.badge;
  $('user-username').textContent = '@' + state.user.username;
  $('user-display-name').textContent = state.user.display_name;
  $('brand-home').href = state.user.home;

  const nav = $('role-nav');
  nav.replaceChildren();
  for (const route of state.user.routes) {
    const link = el('a', route.label);
    link.href = route.path;
    link.dataset.route = route.path;
    link.addEventListener('click', (event) => {
      event.preventDefault();
      navigateTo(route.path);
    });
    nav.append(link);
  }

  await loadCatalog();
  const target = resolveUserRoute(preferredRoute || location.pathname);
  navigateTo(target, { replace: true });
}

function resolveUserRoute(requestedPath) {
  const allowed = state.user?.routes?.map((r) => r.path) || [];
  if (allowed.includes(requestedPath)) return requestedPath;
  return state.user?.home || '/login';
}

function navigateTo(routePath, { replace = false } = {}) {
  if (!state.user) {
    handleSessionExpired();
    return;
  }
  const target = resolveUserRoute(routePath);
  state.route = target;
  if (location.pathname !== target) {
    if (replace) history.replaceState(null, '', target);
    else history.pushState(null, '', target);
  }

  const routeMeta = state.user.routes.find((r) => r.path === target);
  if (routeMeta) {
    $('section-label').textContent = routeMeta.eyebrow;
    $('heading').textContent = routeMeta.heading;
  }

  for (const link of $('role-nav').querySelectorAll('a')) {
    if (link.dataset.route === target) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  const isAnalyst = FILTERABLE_ROUTES.has(target);
  $('analytics-filters').hidden = !isAnalyst;
  $('month-control-wrap').hidden = isAnalyst;
  $('loaded-range-badge').hidden = !isAnalyst || !getDateBounds();
  loadRouteData();
}

/* ==================== CATALOG & FILTERS ==================== */

function getDateBounds() {
  if (state.catalog?.date_bounds) return state.catalog.date_bounds;
  const goldMonths = (state.catalog?.months || []).filter((m) => m.has_gold);
  if (!goldMonths.length) return null;
  const sorted = goldMonths.map((m) => m.month).sort();
  const latest = sorted[sorted.length - 1];
  return {
    min_date: sorted[0] + '-01',
    max_date: lastDay(latest),
    default_from: latest + '-01',
    default_to: lastDay(latest),
    loaded_months: sorted,
  };
}

function filters() {
  return {
    borough: $('borough').value,
    zone: $('zone').value,
    location_role: $('location-role').value,
    date_from: $('date-from').value,
    date_to: $('date-to').value,
    weather: $('weather').value,
    hour: $('hour').value,
  };
}

function setZones(selected = '') {
  $('zone').replaceChildren();
  option($('zone'), '', 'All zones');
  for (const zone of state.catalog.zones) {
    if (!$('borough').value || $('borough').value === zone.borough) {
      option($('zone'), zone.location_id, zone.zone_name);
    }
  }
  $('zone').value = selected;
  if ($('zone').selectedIndex < 0) $('zone').value = '';
}

function lastDay(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
}

function setDateBounds() {
  const bounds = getDateBounds();
  if (!bounds) {
    for (const input of [$('date-from'), $('date-to')]) {
      input.min = '';
      input.max = '';
      input.value = '';
    }
    return;
  }
  for (const input of [$('date-from'), $('date-to')]) {
    input.min = bounds.min_date;
    input.max = bounds.max_date;
  }
  $('date-from').value = bounds.default_from || bounds.min_date;
  $('date-to').value = bounds.default_to || bounds.max_date;
}

function currentMonth() {
  return state.catalog?.months?.find((item) => item.month === $('month').value);
}

function calendarMonthsBetween(fromMonth, toMonth) {
  const result = [];
  let [y, m] = fromMonth.split('-').map(Number);
  const [ey, em] = toMonth.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    result.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return result;
}

function renderFilterChips() {
  const chips = $('active-filter-chips');
  chips.replaceChildren();
  const f = filters();
  const bounds = getDateBounds();
  if (f.date_from && f.date_to) {
    chips.append(el('span', `Date: ${f.date_from} → ${f.date_to}`, 'filter-chip'));
    if (bounds?.loaded_months?.length) {
      const fromM = f.date_from.slice(0, 7);
      const toM = f.date_to.slice(0, 7);
      const spanMonths = calendarMonthsBetween(fromM, toM);
      const included = bounds.loaded_months.filter((m) => m >= fromM && m <= toM);
      if (included.length < spanMonths.length) {
        chips.append(el('span', `Loaded months in range: ${included.join(', ')}`, 'filter-chip'));
      }
    }
  }
  if (f.borough) chips.append(el('span', `Borough: ${f.borough}`, 'filter-chip'));
  if (f.zone) {
    const z = state.catalog.zones.find((item) => String(item.location_id) === String(f.zone));
    chips.append(el('span', `${f.location_role === 'pickup' ? 'Pickup' : 'Drop-off'} zone: ${z?.zone_name || f.zone}`, 'filter-chip'));
  } else if (f.location_role === 'dropoff') {
    chips.append(el('span', 'Role: Drop-off', 'filter-chip'));
  }
  if (f.weather !== 'all') chips.append(el('span', `Weather: ${f.weather === 'wet' ? 'Rain / snow' : 'Dry'}`, 'filter-chip'));
  if (f.hour !== '') chips.append(el('span', `Hour: ${String(f.hour).padStart(2, '0')}:00`, 'filter-chip'));
}

async function loadCatalog() {
  state.catalog = await apiGet('catalog');
  $('month').replaceChildren();
  for (const m of state.catalog.months) option($('month'), m.month, m.month);
  $('month').value = (state.catalog.months.find((m) => m.has_gold) || state.catalog.months[0])?.month || '';
  if (!state.catalog.months.length) option($('month'), '', 'No runs');
  $('month').disabled = !state.catalog.months.length;

  const bounds = getDateBounds();
  if (bounds) {
    const n = bounds.loaded_months.length;
    $('loaded-range-badge').textContent = `Loaded data: ${bounds.min_date} → ${bounds.max_date} (${n} ${n === 1 ? 'month' : 'months'})`;
  } else {
    $('loaded-range-badge').textContent = '';
  }

  $('borough').replaceChildren();
  option($('borough'), '', 'All boroughs');
  for (const borough of new Set(state.catalog.zones.map((row) => row.borough))) {
    option($('borough'), borough, borough);
  }
  setDateBounds();
  setZones();
  if ($('hour').options.length <= 1) {
    for (let i = 0; i < 24; i++) option($('hour'), i, String(i).padStart(2, '0') + ':00');
  }
  if (!$('dataset').options.length) {
    for (const tbl of ['fact_trip', 'dim_date', 'dim_zone', 'dim_weather', 'agg_hourly_zone', 'agg_daily_trips', 'agg_zone_revenue']) {
      option($('dataset'), tbl, tbl);
    }
  }
}

/* ==================== ROUTE DATA LOADER ==================== */

async function loadRouteData() {
  if (!state.user || !state.catalog) return;
  const revision = ++state.revision;
  const route = state.route;
  const isAnalyst = FILTERABLE_ROUTES.has(route);
  const month = currentMonth();
  const bounds = getDateBounds();

  showError('');
  $('loading').hidden = true;
  for (const viewId of Object.values(ROUTE_VIEW_IDS)) $(viewId).hidden = true;

  if (isAnalyst) {
    $('empty').hidden = Boolean(bounds);
    $('empty').textContent = 'Load at least one month with the pipeline, then refresh this page.';
    const fromM = ($('date-from').value || bounds?.min_date || '').slice(0, 7);
    const toM = ($('date-to').value || bounds?.max_date || '').slice(0, 7);
    const hasSynthetic = (state.catalog.months || []).some(
      (m) => m.has_gold && m.source_kind === 'synthetic' && m.month >= fromM && m.month <= toM
    );
    $('synthetic').hidden = !hasSynthetic;
    if (!bounds) return;
  } else {
    $('empty').hidden = Boolean(month);
    $('empty').textContent = 'Load a month with the pipeline, then refresh this page.';
    $('synthetic').hidden = month?.source_kind !== 'synthetic';
    if (!month) return;
    if (!month.has_gold && route !== '/de/pipeline' && route !== '/de/quality') {
      $('empty').hidden = false;
      $('empty').textContent = 'This month has no committed Gold data. Inspect Medallion Pipeline for run status.';
      return;
    }
  }

  renderFilterChips();
  $('loading').hidden = false;

  try {
    if (route.startsWith('/transport/')) {
      const requests = [apiGet('analytics', filters())];
      if (route === '/transport/spatial') requests.push(apiGet('transport/corridors', filters()));
      const [stats, corridors] = await Promise.all(requests);
      if (revision !== state.revision) return;
      state.stats = stats;
      if (corridors) state.corridors = corridors;
      if (route === '/transport/overview') renderTransportOverview();
      else if (route === '/transport/spatial') renderTransportSpatial();
      else renderTransportWeather();
    } else if (route.startsWith('/business/')) {
      const requests = [apiGet('analytics', filters())];
      if (route === '/business/zones') requests.push(apiGet('business/economics', filters()));
      if (route === '/business/pricing') {
        requests.push(apiGet('business/economics', filters()));
        requests.push(apiGet('distance', filters()));
      }
      const results = await Promise.all(requests);
      if (revision !== state.revision) return;
      state.stats = results[0];
      if (route === '/business/zones') {
        state.economics = results[1];
        renderBusinessZones();
      } else if (route === '/business/pricing') {
        state.economics = results[1];
        state.distance = results[2];
        renderBusinessPricing();
      } else {
        renderBusinessOverview();
      }
    } else if (route === '/de/pipeline' || route === '/de/quality') {
      const audit = await apiGet('pipeline', {
        month: month.month,
        run: state.run,
        reason: state.reason,
        page: state.quarantinePage,
      });
      if (revision !== state.revision) return;
      state.audit = audit;
      state.quarantinePage = audit.page;
      if (route === '/de/pipeline') {
        if (month.has_gold) {
          state.warehouse = await apiGet('de/warehouse-summary', { month: month.month });
          if (revision !== state.revision) return;
        } else {
          state.warehouse = null;
        }
        renderDePipeline();
      } else {
        renderDeQuality();
      }
    } else if (route === '/de/warehouse') {
      const [wh, gold] = await Promise.all([
        apiGet('de/warehouse-summary', { month: month.month }),
        apiGet('gold', { month: month.month, table: state.goldTable, page: state.goldPage }),
      ]);
      if (revision !== state.revision) return;
      state.warehouse = wh;
      state.goldData = gold;
      state.goldPage = gold.page;
      renderDeWarehouse();
    }
    $(ROUTE_VIEW_IDS[route]).hidden = false;
    if (TaxiCharts.invalidateMaps) {
      requestAnimationFrame(() => TaxiCharts.invalidateMaps());
    }
  } catch (err) {
    if (revision === state.revision) showError(err.message);
  } finally {
    if (revision === state.revision) $('loading').hidden = true;
  }
}

/* ==================== SHARED AGGREGATIONS ==================== */

function summarizeHourly(hourly) {
  const sum = { trips: 0, revenue: 0, fares: 0, distance: 0, duration: 0, precip: 0, tempSum: 0, hours: 0 };
  for (const row of hourly) {
    sum.trips += Number(row.trips || 0);
    sum.revenue += Number(row.revenue || 0);
    sum.fares += Number(row.fares || 0);
    sum.distance += Number(row.distance || 0);
    sum.duration += Number(row.duration || 0);
    sum.precip += Number(row.precipitation_mm || 0);
    sum.tempSum += Number(row.temperature_c || 0);
    sum.hours += 1;
  }
  return sum;
}

function buildHeatmapLookup(hourly, mode) {
  const buckets = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => ({ trips: 0, revenue: 0, distance: 0, duration: 0, slots: 0 }))
  );
  for (const row of hourly) {
    const dowIdx = Math.max(0, Math.min(6, Number(row.iso_weekday) - 1));
    const hourIdx = Number(row.hour_local.slice(11, 13));
    const cell = buckets[dowIdx][hourIdx];
    cell.trips += Number(row.trips || 0);
    cell.revenue += Number(row.revenue || 0);
    cell.distance += Number(row.distance || 0);
    cell.duration += Number(row.duration || 0);
    cell.slots += 1;
  }
  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const hours = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
  return {
    rows: dayNames,
    cols: hours,
    getCell: (r, c) => {
      const cell = buckets[r][c];
      const speed = cell.duration > 0 ? cell.distance / (cell.duration / 60) : 0;
      const avgRev = cell.trips > 0 ? cell.revenue / cell.trips : 0;
      if (mode === 'speed') {
        return {
          value: speed,
          detail: `${dayNames[r]} ${hours[c]}:00 — ${decimal.format(speed)} mph (${count.format(cell.trips)} trips)`,
        };
      }
      if (mode === 'revenue') {
        return {
          value: cell.revenue,
          detail: `${dayNames[r]} ${hours[c]}:00 — ${money.format(cell.revenue)} across ${count.format(cell.trips)} trips`,
        };
      }
      if (mode === 'avg_rev') {
        return {
          value: avgRev,
          detail: `${dayNames[r]} ${hours[c]}:00 — ${money.format(avgRev)}/trip (${money.format(cell.revenue)} total)`,
        };
      }
      return {
        value: cell.trips,
        detail: `${dayNames[r]} ${hours[c]}:00 — ${count.format(cell.trips)} trips · ${decimal.format(speed)} mph`,
      };
    },
  };
}

const NYC_BOROUGHS = new Set(['Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten Island']);

function groupBoroughs(zones, nycBoroughsOnly = false) {
  const byBorough = new Map();
  for (const row of zones) {
    // Transport comparisons can omit TLC's special "Unknown", "N/A" and EWR rows.
    if (nycBoroughsOnly && !NYC_BOROUGHS.has(String(row.borough || '').trim())) continue;
    const entry = byBorough.get(row.borough) || {
      borough: row.borough,
      trips: 0,
      revenue: 0,
      fares: 0,
      distance: 0,
      duration: 0,
    };
    entry.trips += Number(row.trips || 0);
    entry.revenue += Number(row.revenue || 0);
    entry.fares += Number(row.fares || 0);
    entry.distance += Number(row.distance || 0);
    entry.duration += Number(row.duration || 0);
    byBorough.set(row.borough, entry);
  }
  return [...byBorough.values()];
}

function formatDateTick(dayKey, entries, idx) {
  const step = Math.max(1, Math.ceil(entries.length / 8));
  if (!(entries.length <= 12 || idx % step === 0 || idx === entries.length - 1)) return '';
  if (idx > 0 && idx < entries.length - 1 && (entries.length - 1 - idx) < Math.ceil(step * 0.6)) return '';
  const firstYM = entries[0]?.[0]?.slice(0, 7) || '';
  const lastYM = entries[entries.length - 1]?.[0]?.slice(0, 7) || '';
  if (firstYM === lastYM) return dayKey.slice(8);
  if (firstYM.slice(0, 4) === lastYM.slice(0, 4)) return dayKey.slice(5);
  return dayKey.slice(2);
}

/* ==================== TRANSPORTATION ANALYST RENDERERS ==================== */

function renderTransportOverview() {
  const hourly = state.stats.hourly || [];
  const sum = summarizeHourly(hourly);
  const avgSpeed = sum.duration > 0 ? sum.distance / (sum.duration / 60) : 0;
  let peakRow = null;
  for (const r of hourly) {
    if (!peakRow || Number(r.trips) > Number(peakRow.trips)) peakRow = r;
  }

  renderKpis($('tr-overview-kpis'), [
    ['Total taxi trips', formatCompactCount(sum.trips), `${count.format(sum.trips)} trips`],
    ['Peak hourly demand', peakRow ? count.format(peakRow.trips) : '—', peakRow ? peakRow.hour_local.replace('T', ' ').slice(0, 16) : undefined],
    ['Avg trip distance', sum.trips ? `${decimal.format(sum.distance / sum.trips)} mi` : '—'],
    ['Avg trip duration', sum.trips ? `${decimal.format(sum.duration / sum.trips)} min` : '—'],
    ['Avg fleet speed', avgSpeed ? `${decimal.format(avgSpeed)} mph` : '—'],
  ]);

  renderTransportTemporal();
  renderTransportHeatmap();

  const dayparts = [
    { key: 'morning', label: 'Morning rush (06:00–10:59)', trips: 0, distance: 0, duration: 0, color: '#1E40AF' },
    { key: 'midday', label: 'Midday (11:00–15:59)', trips: 0, distance: 0, duration: 0, color: '#2563EB' },
    { key: 'evening', label: 'Evening rush (16:00–20:59)', trips: 0, distance: 0, duration: 0, color: '#D97706' },
    { key: 'night', label: 'Night / Early (21:00–05:59)', trips: 0, distance: 0, duration: 0, color: '#056B61' },
  ];
  let weekdayTrips = 0;
  let weekendTrips = 0;
  for (const row of hourly) {
    const h = Number(row.hour_local.slice(11, 13));
    const bucket = h >= 6 && h <= 10 ? dayparts[0]
      : h >= 11 && h <= 15 ? dayparts[1]
      : h >= 16 && h <= 20 ? dayparts[2]
      : dayparts[3];
    bucket.trips += Number(row.trips || 0);
    bucket.distance += Number(row.distance || 0);
    bucket.duration += Number(row.duration || 0);
    if (Number(row.iso_weekday) >= 6) weekendTrips += Number(row.trips || 0);
    else weekdayTrips += Number(row.trips || 0);
  }

  TaxiCharts.renderHorizontalBarChart($('tr-daypart-chart'), {
    items: dayparts.map((d) => {
      const spd = d.duration > 0 ? d.distance / (d.duration / 60) : 0;
      return {
        key: d.key,
        label: d.label,
        value: d.trips,
        subValue: `${decimal.format(spd)} mph avg`,
        color: d.color,
      };
    }),
    formatValue: (v) => `${count.format(Math.round(v))} trips`,
  });

  TaxiCharts.renderDonutChart($('tr-weekend-donut'), {
    items: [
      { key: 'weekday', label: 'Weekdays (Mon–Fri)', value: weekdayTrips, color: '#1E40AF' },
      { key: 'weekend', label: 'Weekend (Sat–Sun)', value: weekendTrips, color: '#D97706' },
    ],
    centerLabel: 'Total trips',
    centerValue: formatCompactCount(weekdayTrips + weekendTrips),
    formatValue: (v) => count.format(Math.round(v)),
  });

  TaxiCharts.renderGroupedBarChart($('tr-daypart-efficiency-chart'), {
    scaleEachSeries: true,
    series: [
      { key: 'speed', label: 'Avg speed (mph)', color: '#1E40AF', format: (v) => `${decimal.format(v)} mph` },
      { key: 'duration', label: 'Avg duration (min)', color: '#D97706', format: (v) => `${decimal.format(v)} min` },
    ],
    groups: dayparts.map((d) => {
      const spd = d.duration > 0 ? d.distance / (d.duration / 60) : 0;
      const dur = d.trips > 0 ? d.duration / d.trips : 0;
      const dist = d.trips > 0 ? d.distance / d.trips : 0;
      return {
        key: d.key,
        label: d.label.split(' (')[0],
        sublabel: `${decimal.format(dist)} mi avg`,
        values: { speed: spd, duration: dur },
        detail: `${d.label} — ${decimal.format(spd)} mph · ${decimal.format(dur)} min · ${decimal.format(dist)} mi avg`,
      };
    }),
    defaultPrompt: 'Each metric uses its own scale. Hover or click a window to compare.',
  });
}

function renderTransportTemporal() {
  if (!state.stats) return;
  const interval = $('tr-interval').value;
  const roleLabel = $('location-role').value === 'pickup' ? 'pickup' : 'drop-off';
  const titles = {
    day: `Daily ${roleLabel} trip demand`,
    month: `Monthly ${roleLabel} trip demand`,
    hour: `Hourly ${roleLabel} trip profile`,
    dow: `Day-of-week ${roleLabel} demand`,
    weekday: `Weekday vs weekend ${roleLabel} demand`,
  };
  $('tr-temporal-title').textContent = titles[interval];

  const dowNames = ['1 · Mon', '2 · Tue', '3 · Wed', '4 · Thu', '5 · Fri', '6 · Sat', '7 · Sun'];
  const bins = new Map();
  for (const row of state.stats.hourly) {
    const key = interval === 'day' ? row.hour_local.slice(0, 10)
      : interval === 'month' ? row.hour_local.slice(0, 7)
      : interval === 'hour' ? row.hour_local.slice(11, 13) + ':00'
      : interval === 'dow' ? dowNames[Number(row.iso_weekday) - 1]
      : (Number(row.iso_weekday) >= 6 ? '2 · Weekend' : '1 · Weekdays');
    const b = bins.get(key) || { trips: 0, distance: 0, duration: 0 };
    b.trips += Number(row.trips || 0);
    b.distance += Number(row.distance || 0);
    b.duration += Number(row.duration || 0);
    bins.set(key, b);
  }
  const entries = [...bins.entries()].sort(([a], [b]) => a.localeCompare(b));
  TaxiCharts.renderColumnChart($('tr-temporal-chart'), {
    legend: [
      { label: 'Trips', color: '#1E40AF' },
      { label: 'Avg speed (mph) trend', color: '#056B61' },
    ],
    secondaryColor: '#056B61',
    items: entries.map(([key, b], idx) => {
      const spd = b.duration > 0 ? b.distance / (b.duration / 60) : 0;
      const shortLabel = interval === 'day'
        ? formatDateTick(key, entries, idx)
        : interval === 'month'
          ? key
          : interval === 'hour'
            ? (idx % 2 === 0 ? key.slice(0, 2) : '')
            : key.slice(4);
      const displayKey = interval === 'dow' || interval === 'weekday' ? key.slice(4) : key;
      return {
        key,
        label: displayKey,
        shortLabel,
        value: b.trips,
        secondaryValue: spd,
        color: '#1E40AF',
        detail: `${displayKey}: ${count.format(b.trips)} trips · ${decimal.format(spd)} mph avg speed`,
      };
    }),
    formatValue: (v) => formatCompactCount(Math.round(v)),
  });
}

function renderTransportHeatmap() {
  if (!state.stats) return;
  const mode = $('tr-heatmap-metric').value;
  const hm = buildHeatmapLookup(state.stats.hourly, mode);
  TaxiCharts.renderHeatmap($('tr-heatmap-chart'), {
    ...hm,
    formatValue: (v) => mode === 'speed' ? `${decimal.format(v)} mph` : `${formatCompactCount(Math.round(v))} trips`,
    ramp: mode === 'speed'
      ? ['#ecfeff', '#a5f3fc', '#22d3ee', '#0891b2', '#0e7490']
      : ['#eff6ff', '#bfdbfe', '#60a5fa', '#2563eb', '#1e40af'],
  });
}

function renderTransportSpatial() {
  const zones = state.stats.zones || [];
  const level = $('tr-spatial-level').value;
  const roleTitle = $('location-role').value === 'pickup' ? 'pickup' : 'drop-off';
  const byBorough = groupBoroughs(zones, true).sort((a, b) => b.trips - a.trips);

  if (level === 'borough') {
    $('tr-zone-title').textContent = `Top ${roleTitle} boroughs by trips`;
    TaxiCharts.renderHorizontalBarChart($('tr-spatial-bar-chart'), {
      ranked: true,
      items: byBorough.map((b) => {
        const spd = b.duration > 0 ? b.distance / (b.duration / 60) : 0;
        return {
          key: b.borough,
          label: b.borough,
          sublabel: `Click to filter ${roleTitle} borough`,
          value: b.trips,
          subValue: `${decimal.format(spd)} mph · ${b.trips ? decimal.format(b.distance / b.trips) : 0} mi avg`,
          color: '#1E40AF',
          active: $('borough').value === b.borough,
        };
      }),
      formatValue: (v) => `${count.format(v)} trips`,
      onClick: (item) => {
        $('borough').value = item.key;
        setZones('');
        loadRouteData();
      },
    });
  } else {
    $('tr-zone-title').textContent = `Top 12 ${roleTitle} zones by trips`;
    const topZones = [...zones].sort((a, b) => Number(b.trips) - Number(a.trips)).slice(0, 12);
    TaxiCharts.renderHorizontalBarChart($('tr-spatial-bar-chart'), {
      ranked: true,
      items: topZones.map((z) => ({
        key: String(z.location_id),
        borough: z.borough,
        label: z.zone_name,
        sublabel: z.borough,
        value: Number(z.trips),
        subValue: `${decimal.format(z.average_distance || 0)} mi · ${decimal.format(z.average_duration || 0)} min`,
        color: '#1E40AF',
        active: String($('zone').value) === String(z.location_id),
      })),
      formatValue: (v) => `${count.format(v)} trips`,
      onClick: (item) => {
        $('borough').value = item.borough;
        setZones(item.key);
        loadRouteData();
      },
    });
  }

  const totalBoroughTrips = byBorough.reduce((s, b) => s + b.trips, 0);
  TaxiCharts.renderNycBoroughMap($('tr-borough-map'), {
    activeBorough: $('borough').value,
    activeZone: $('zone').value,
    includeEwr: false,
    onSelectBorough: (boroughName) => {
      $('borough').value = $('borough').value === boroughName && !$('zone').value ? '' : boroughName;
      setZones('');
      loadRouteData();
    },
    onSelectZone: (locId, boroughName) => {
      $('borough').value = boroughName;
      setZones(String($('zone').value) === String(locId) ? '' : String(locId));
      loadRouteData();
    },
    onReset: () => {
      $('borough').value = '';
      setZones('');
      loadRouteData();
    },
  });

  TaxiCharts.renderDonutChart($('tr-borough-donut'), {
    items: byBorough.map((b, i) => ({
      key: b.borough,
      label: b.borough,
      value: b.trips,
      color: TaxiCharts.PALETTE[i % TaxiCharts.PALETTE.length],
    })),
    centerLabel: 'All trips',
    centerValue: formatCompactCount(totalBoroughTrips),
    formatValue: (v) => count.format(Math.round(v)),
    onClick: (item) => {
      $('borough').value = item.key;
      setZones('');
      loadRouteData();
    },
  });

  const corridors = state.corridors?.top_corridors || [];
  TaxiCharts.renderHorizontalBarChart($('tr-corridors-chart'), {
    ranked: true,
    items: corridors.map((c) => ({
      key: `${c.pickup_zone} -> ${c.dropoff_zone}`,
      label: `${c.pickup_zone} → ${c.dropoff_zone}`,
      sublabel: `${c.pickup_borough} → ${c.dropoff_borough}`,
      value: Number(c.trips),
      subValue: `${decimal.format(c.avg_distance || 0)} mi · ${decimal.format(c.avg_speed_mph || 0)} mph`,
      color: '#056B61',
    })),
    formatValue: (v) => `${count.format(v)} trips`,
  });

  TaxiCharts.renderGroupedBarChart($('tr-borough-speed-chart'), {
    scaleEachSeries: true,
    series: [
      { key: 'speed', label: 'Avg speed (mph)', color: '#1E40AF', format: (v) => `${decimal.format(v)} mph` },
      { key: 'duration', label: 'Avg duration (min)', color: '#D97706', format: (v) => `${decimal.format(v)} min` },
    ],
    groups: byBorough.map((b) => ({
      key: b.borough,
      label: b.borough,
      values: {
        speed: b.duration > 0 ? b.distance / (b.duration / 60) : 0,
        duration: b.trips > 0 ? b.duration / b.trips : 0,
      },
      detail: `${b.borough} — Avg speed: ${decimal.format(b.duration > 0 ? b.distance / (b.duration / 60) : 0)} mph · Avg duration: ${decimal.format(b.trips > 0 ? b.duration / b.trips : 0)} min`,
    })),
    defaultPrompt: 'Each metric is scaled independently. Select a borough to inspect the actual values.',
  });

  TaxiCharts.renderHorizontalBarChart($('tr-borough-distance-chart'), {
    ranked: true,
    items: [...byBorough]
      .sort((a, b) => (b.trips ? b.distance / b.trips : 0) - (a.trips ? a.distance / a.trips : 0))
      .map((b) => {
        const avgDist = b.trips > 0 ? b.distance / b.trips : 0;
        const spd = b.duration > 0 ? b.distance / (b.duration / 60) : 0;
        return {
          key: b.borough,
          label: b.borough,
          sublabel: `${count.format(b.trips)} trips · ${totalBoroughTrips ? decimal.format((b.trips / totalBoroughTrips) * 100) : 0}% share`,
          value: avgDist,
          subValue: `${decimal.format(spd)} mph avg`,
          color: '#056B61',
          active: $('borough').value === b.borough,
        };
      }),
    formatValue: (v) => `${decimal.format(v)} mi`,
    onClick: (item) => {
      $('borough').value = $('borough').value === item.key ? '' : item.key;
      setZones('');
      loadRouteData();
    },
  });

  const flows = state.corridors?.borough_flows || [];
  TaxiCharts.renderHorizontalBarChart($('tr-borough-flow-chart'), {
    items: flows.map((f) => ({
      key: `${f.pickup_borough}-${f.dropoff_borough}`,
      label: `${f.pickup_borough} → ${f.dropoff_borough}`,
      sublabel: f.same_borough ? 'Intra-borough trip' : 'Cross-borough corridor',
      value: Number(f.trips),
      subValue: `${decimal.format(f.avg_duration || 0)} min avg`,
      color: f.same_borough ? '#2563EB' : '#D97706',
    })),
    formatValue: (v) => `${count.format(v)} trips`,
  });

  const passengers = state.corridors?.passengers || [];
  TaxiCharts.renderHorizontalBarChart($('tr-passenger-chart'), {
    items: passengers.map((p, idx) => ({
      key: p.group_label,
      label: p.group_label,
      value: Number(p.trips),
      subValue: `${decimal.format(p.avg_distance || 0)} mi avg`,
      color: TaxiCharts.PALETTE[idx % TaxiCharts.PALETTE.length],
    })),
    formatValue: (v) => `${count.format(v)} trips`,
  });
}

function renderTransportWeather() {
  const hourly = state.stats.hourly || [];
  const stats = {
    dry: { hours: 0, trips: 0, distance: 0, duration: 0 },
    wet: { hours: 0, trips: 0, distance: 0, duration: 0 },
  };
  let tempSum = 0;
  let precipSum = 0;
  const dailyMap = new Map();

  for (const row of hourly) {
    const bucket = row.wet ? stats.wet : stats.dry;
    bucket.hours += 1;
    bucket.trips += Number(row.trips || 0);
    bucket.distance += Number(row.distance || 0);
    bucket.duration += Number(row.duration || 0);
    tempSum += Number(row.temperature_c || 0);
    precipSum += Number(row.precipitation_mm || 0);

    const dayKey = row.hour_local.slice(0, 10);
    const d = dailyMap.get(dayKey) || { trips: 0, precip: 0 };
    d.trips += Number(row.trips || 0);
    d.precip += Number(row.precipitation_mm || 0);
    dailyMap.set(dayKey, d);
  }

  const dryRate = stats.dry.hours ? stats.dry.trips / stats.dry.hours : 0;
  const wetRate = stats.wet.hours ? stats.wet.trips / stats.wet.hours : 0;
  const impactPct = dryRate > 0 && stats.wet.hours > 0 ? ((wetRate - dryRate) / dryRate) * 100 : null;

  renderKpis($('tr-weather-kpis'), [
    ['Dry hourly rate', stats.dry.hours ? `${decimal.format(dryRate)} /hr` : '—', `${count.format(stats.dry.hours)} dry hours`],
    ['Rain/snow hourly rate', stats.wet.hours ? `${decimal.format(wetRate)} /hr` : '—', `${count.format(stats.wet.hours)} wet hours`],
    ['Precipitation shift', impactPct === null ? '—' : `${impactPct >= 0 ? '+' : ''}${decimal.format(impactPct)}%`, 'Wet vs dry trips/hr'],
    ['Mean temperature', hourly.length ? `${decimal.format(tempSum / hourly.length)} °C` : '—'],
    ['Cumulative precip', `${decimal.format(precipSum)} mm`],
  ]);

  const conditions = state.stats.weather_conditions || [];
  const baseCond = conditions.find((c) => c.key === 'clear_mild')
    || (dryRate > 0 ? { key: 'dry', trips_per_hour: dryRate } : null);
  const baseRate = baseCond ? Number(baseCond.trips_per_hour || 0) : 0;

  TaxiCharts.renderWeatherConditionCards($('tr-weather-condition-cards'), {
    items: conditions.map((c) => {
      const rate = Number(c.trips_per_hour || 0);
      const diffPct = baseRate > 0 && c.key !== baseCond?.key ? ((rate - baseRate) / baseRate) * 100 : null;
      return {
        key: c.key,
        label: c.label,
        criteria: c.criteria,
        primaryValue: `${decimal.format(rate)} trips/hr`,
        secondaryValue: `${decimal.format(c.avg_speed_mph || 0)} mph · ${decimal.format(c.avg_duration_min || 0)} min`,
        hoursLabel: `${count.format(c.hours)} hrs · ${formatCompactCount(c.trips)} trips`,
        deltaText: c.key === baseCond?.key
          ? 'Baseline'
          : (diffPct === null ? '' : `${diffPct >= 0 ? '+' : ''}${decimal.format(diffPct)}% vs base`),
        deltaTone: c.key === baseCond?.key || diffPct === null ? 'neutral' : (diffPct >= 0 ? 'pos' : 'neg'),
      };
    }),
  });

  const drySpeed = stats.dry.duration > 0 ? stats.dry.distance / (stats.dry.duration / 60) : 0;
  const wetSpeed = stats.wet.duration > 0 ? stats.wet.distance / (stats.wet.duration / 60) : 0;
  const dryDur = stats.dry.trips > 0 ? stats.dry.duration / stats.dry.trips : 0;
  const wetDur = stats.wet.trips > 0 ? stats.wet.duration / stats.wet.trips : 0;

  TaxiCharts.renderGroupedBarChart($('tr-weather-grouped-chart'), {
    series: [
      { key: 'dry', label: 'Dry (0 mm)', color: '#1E40AF' },
      { key: 'wet', label: 'Rain / snow (>0 mm)', color: '#056B61' },
    ],
    groups: [
      {
        key: 'rate',
        label: 'Trips / hour',
        values: { dry: dryRate, wet: wetRate },
        detail: `Trips/hr — Dry: ${decimal.format(dryRate)} · Rain/snow: ${decimal.format(wetRate)}`,
      },
      {
        key: 'speed',
        label: 'Avg speed (mph)',
        values: { dry: drySpeed, wet: wetSpeed },
        detail: `Avg speed — Dry: ${decimal.format(drySpeed)} mph · Rain/snow: ${decimal.format(wetSpeed)} mph`,
      },
      {
        key: 'duration',
        label: 'Avg duration (min)',
        values: { dry: dryDur, wet: wetDur },
        detail: `Avg duration — Dry: ${decimal.format(dryDur)} min · Rain/snow: ${decimal.format(wetDur)} min`,
      },
    ],
    formatValue: (v) => decimal.format(v),
  });

  TaxiCharts.renderDonutChart($('tr-weather-hours-donut'), {
    items: [
      { key: 'dry', label: 'Dry hours', value: stats.dry.hours, color: '#1E40AF' },
      { key: 'wet', label: 'Rain / snow hours', value: stats.wet.hours, color: '#056B61' },
    ],
    centerLabel: 'Local hours',
    centerValue: count.format(stats.dry.hours + stats.wet.hours),
    formatValue: (v) => `${count.format(Math.round(v))} hrs`,
  });

  const groups = state.stats.weather_groups || [];
  TaxiCharts.renderHorizontalBarChart($('tr-temp-band-chart'), {
    items: groups.map((g) => ({
      key: g.temperature_band,
      label: g.temperature_band,
      sublabel: `${count.format(g.hours)} hrs · ${decimal.format(g.average_precipitation)} mm/hr avg`,
      value: Number(g.trips_per_hour || 0),
      subValue: `${count.format(g.trips)} total trips`,
      color: '#2563EB',
    })),
    formatValue: (v) => `${decimal.format(v)} trips/hr`,
  });

  const dailyEntries = [...dailyMap.entries()].sort(([a], [b]) => a.localeCompare(b));
  TaxiCharts.renderColumnChart($('tr-daily-precip-chart'), {
    legend: [
      { label: 'Daily trips (bars)', color: '#93C5FD' },
      { label: 'Daily precipitation mm (line)', color: '#056B61' },
    ],
    secondaryColor: '#056B61',
    secondaryFormat: (v) => `${decimal.format(v)} mm`,
    items: dailyEntries.map(([dayKey, d], idx) => ({
      key: dayKey,
      label: dayKey,
      shortLabel: formatDateTick(dayKey, dailyEntries, idx),
      value: d.trips,
      secondaryValue: d.precip,
      color: '#93C5FD',
      detail: `${dayKey}: ${count.format(d.trips)} trips · ${decimal.format(d.precip)} mm precipitation`,
    })),
    formatValue: (v) => formatCompactCount(Math.round(v)),
  });

  TaxiCharts.renderGroupedBarChart($('tr-weather-conditions-chart'), {
    scaleEachSeries: true,
    series: [
      { key: 'rate', label: 'Trips / hour', color: '#2563EB', format: (v) => `${decimal.format(v)} /hr` },
      { key: 'speed', label: 'Avg speed (mph)', color: '#056B61', format: (v) => `${decimal.format(v)} mph` },
      { key: 'duration', label: 'Avg duration (min)', color: '#D97706', format: (v) => `${decimal.format(v)} min` },
    ],
    groups: conditions.map((c) => ({
      key: c.key,
      label: c.label,
      sublabel: c.criteria,
      values: {
        rate: Number(c.trips_per_hour || 0),
        speed: Number(c.avg_speed_mph || 0),
        duration: Number(c.avg_duration_min || 0),
      },
      detail: `${c.label} — ${decimal.format(c.trips_per_hour)} trips/hr · ${decimal.format(c.avg_speed_mph)} mph · ${decimal.format(c.avg_duration_min)} min · ${count.format(c.hours)} hrs`,
    })),
    defaultPrompt: 'Each metric uses its own scale. Hover or click a weather condition to compare.',
  });
}

/* ==================== BUSINESS ANALYST RENDERERS ==================== */

function renderBusinessOverview() {
  const hourly = state.stats.hourly || [];
  const sum = summarizeHourly(hourly);
  const extras = Math.max(0, sum.revenue - sum.fares);
  const avgRev = sum.trips > 0 ? sum.revenue / sum.trips : 0;
  const revPerMile = sum.distance > 0 ? sum.revenue / sum.distance : 0;

  renderKpis($('biz-overview-kpis'), [
    ['Total charges', formatCompactMoney(sum.revenue), money.format(sum.revenue)],
    ['Base fares', formatCompactMoney(sum.fares), money.format(sum.fares)],
    ['Tips & surcharges', formatCompactMoney(extras), money.format(extras)],
    ['Avg total / trip', sum.trips ? money.format(avgRev) : '—'],
    ['Yield / mile', sum.distance ? `${money.format(revPerMile)}/mi` : '—'],
  ]);

  renderBusinessTemporal();
  renderBusinessComposition();
  renderBusinessHeatmap();
  renderBusinessWeatherComparison();
}

function renderBusinessWeatherComparison() {
  const conditions = state.stats?.weather_conditions || [];
  const dryHours = conditions
    .filter((c) => c.key === 'clear_mild' || c.key === 'cold_dry')
    .reduce((s, c) => s + Number(c.hours || 0), 0);
  const dryRev = conditions
    .filter((c) => c.key === 'clear_mild' || c.key === 'cold_dry')
    .reduce((s, c) => s + Number(c.revenue || 0), 0);
  const dryRevPerHr = dryHours > 0 ? dryRev / dryHours : 0;

  TaxiCharts.renderWeatherConditionCards($('biz-weather-cards'), {
    items: conditions.map((c) => {
      const revHr = Number(c.revenue_per_hour || 0);
      const isDry = c.key === 'clear_mild' || c.key === 'cold_dry';
      const diffPct = dryRevPerHr > 0 ? ((revHr - dryRevPerHr) / dryRevPerHr) * 100 : null;
      return {
        key: c.key,
        label: c.label,
        criteria: c.criteria,
        primaryValue: `${formatCompactMoney(revHr)}/hr`,
        secondaryValue: `${money.format(c.avg_revenue_per_trip || 0)}/trip · ${decimal.format(c.trips_per_hour || 0)} trips/hr`,
        hoursLabel: `${count.format(c.hours)} hrs · ${formatCompactMoney(c.revenue)}`,
        deltaText: diffPct === null
          ? ''
          : (isDry && Math.abs(diffPct) < 0.5 ? 'Dry baseline' : `${diffPct >= 0 ? '+' : ''}${decimal.format(diffPct)}% vs dry`),
        deltaTone: diffPct === null || (isDry && Math.abs(diffPct) < 0.5) ? 'neutral' : (diffPct >= 0 ? 'pos' : 'neg'),
      };
    }),
  });

  TaxiCharts.renderGroupedBarChart($('biz-weather-chart'), {
    scaleEachSeries: true,
    series: [
      { key: 'revPerHr', label: 'Revenue / hour', color: '#D97706', format: (v) => `${formatCompactMoney(v)}/hr` },
      { key: 'avgTrip', label: 'Avg charge / trip', color: '#1E40AF', format: (v) => money.format(v) },
    ],
    groups: conditions.map((c) => ({
      key: c.key,
      label: c.label,
      sublabel: c.criteria,
      values: {
        revPerHr: Number(c.revenue_per_hour || 0),
        avgTrip: Number(c.avg_revenue_per_trip || 0),
      },
      detail: `${c.label} — Rev/hr: ${formatCompactMoney(c.revenue_per_hour || 0)} · Avg charge: ${money.format(c.avg_revenue_per_trip || 0)} · ${count.format(c.hours)} hrs`,
    })),
    defaultPrompt: 'Each metric uses its own scale. Hover or click a weather type to compare.',
  });

  TaxiCharts.renderStackedColumnChart($('biz-weather-mix-chart'), {
    series: [
      { key: 'fare', label: 'Avg base fare / trip', color: '#1E40AF' },
      { key: 'extras', label: 'Avg tips & extras / trip', color: '#D97706' },
    ],
    items: conditions.map((c) => {
      const avgFare = Number(c.avg_fare_per_trip || 0);
      const avgExtras = Number(c.avg_extras_per_trip || 0);
      const avgTotal = avgFare + avgExtras;
      return {
        key: c.key,
        label: c.label,
        shortLabel: c.label,
        values: { fare: avgFare, extras: avgExtras },
        detail: `${c.label}: ${money.format(avgTotal)}/trip (Base fare: ${money.format(avgFare)} · Tips & extras: ${money.format(avgExtras)} · ${decimal.format(c.extras_share_pct || 0)}% extras)`,
      };
    }),
    formatValue: (v) => money.format(v),
  });
}

function renderBusinessTemporal() {
  if (!state.stats) return;
  const interval = $('biz-interval').value;
  const roleLabel = $('location-role').value === 'pickup' ? 'pickup' : 'drop-off';
  const titles = {
    day: `Daily ${roleLabel} revenue`,
    month: `Monthly ${roleLabel} revenue`,
    hour: `Hourly ${roleLabel} revenue`,
    dow: `Day-of-week ${roleLabel} revenue`,
    weekday: `Weekday vs weekend ${roleLabel} revenue`,
  };
  $('biz-temporal-title').textContent = titles[interval];

  const dowNames = ['1 · Mon', '2 · Tue', '3 · Wed', '4 · Thu', '5 · Fri', '6 · Sat', '7 · Sun'];
  const bins = new Map();
  for (const row of state.stats.hourly) {
    const key = interval === 'day' ? row.hour_local.slice(0, 10)
      : interval === 'month' ? row.hour_local.slice(0, 7)
      : interval === 'hour' ? row.hour_local.slice(11, 13) + ':00'
      : interval === 'dow' ? dowNames[Number(row.iso_weekday) - 1]
      : (Number(row.iso_weekday) >= 6 ? '2 · Weekend' : '1 · Weekdays');
    const b = bins.get(key) || { dry: 0, wet: 0, revenue: 0, trips: 0 };
    const rev = Number(row.revenue || 0);
    if (row.wet) b.wet += rev;
    else b.dry += rev;
    b.revenue += rev;
    b.trips += Number(row.trips || 0);
    bins.set(key, b);
  }
  const entries = [...bins.entries()].sort(([a], [b]) => a.localeCompare(b));

  TaxiCharts.renderStackedColumnChart($('biz-temporal-chart'), {
    series: [
      { key: 'dry', label: 'Dry revenue', color: '#F59E0B' },
      { key: 'wet', label: 'Rain / snow revenue', color: '#056B61' },
    ],
    secondaryLabel: 'Avg revenue / trip',
    secondaryColor: '#1E40AF',
    secondaryFormat: (v) => money.format(v),
    items: entries.map(([key, b], idx) => {
      const avg = b.trips > 0 ? b.revenue / b.trips : 0;
      const shortLabel = interval === 'day'
        ? formatDateTick(key, entries, idx)
        : interval === 'month'
          ? key
          : interval === 'hour'
            ? (idx % 2 === 0 ? key.slice(0, 2) : '')
            : key.slice(4);
      const displayKey = interval === 'dow' || interval === 'weekday' ? key.slice(4) : key;
      return {
        key,
        label: displayKey,
        shortLabel,
        values: { dry: b.dry, wet: b.wet },
        secondaryValue: avg,
        detail: `${displayKey}: ${money.format(b.revenue)} (Dry: ${money.format(b.dry)} · Rain/snow: ${money.format(b.wet)}) · Avg: ${money.format(avg)}/trip (${count.format(b.trips)} trips)`,
      };
    }),
    formatValue: (v) => formatCompactMoney(v),
  });
}

function renderBusinessComposition() {
  const daily = new Map();
  for (const row of state.stats.hourly || []) {
    const dayKey = row.hour_local.slice(0, 10);
    const d = daily.get(dayKey) || { fares: 0, extras: 0 };
    const rev = Number(row.revenue || 0);
    const fare = Number(row.fares || 0);
    d.fares += fare;
    d.extras += Math.max(0, rev - fare);
    daily.set(dayKey, d);
  }
  const entries = [...daily.entries()].sort(([a], [b]) => a.localeCompare(b));
  TaxiCharts.renderStackedColumnChart($('biz-composition-chart'), {
    series: [
      { key: 'fares', label: 'Base fare', color: '#1E40AF' },
      { key: 'extras', label: 'Tips & surcharges', color: '#D97706' },
    ],
    items: entries.map(([dayKey, d], idx) => ({
      key: dayKey,
      label: dayKey,
      shortLabel: formatDateTick(dayKey, entries, idx),
      values: d,
    })),
    formatValue: (v) => formatCompactMoney(v),
  });
}

function renderBusinessHeatmap() {
  if (!state.stats) return;
  const mode = $('biz-heatmap-metric').value;
  const hm = buildHeatmapLookup(state.stats.hourly, mode);
  TaxiCharts.renderHeatmap($('biz-heatmap-chart'), {
    ...hm,
    formatValue: (v) => mode === 'avg_rev' ? money.format(v) : formatCompactMoney(v),
    ramp: ['#fffbeb', '#fde68a', '#fbbf24', '#d97706', '#92400e'],
  });
}

function renderBusinessZones() {
  const zones = state.stats.zones || [];
  const level = $('biz-spatial-level').value;
  const rankBy = $('biz-rank-metric').value;
  const roleTitle = $('location-role').value === 'pickup' ? 'pickup' : 'drop-off';
  const byBorough = groupBoroughs(zones).map((b) => ({
    ...b,
    average_fare: b.trips > 0 ? b.fares / b.trips : 0,
  }));

  if (level === 'borough') {
    $('biz-zone-title').textContent = `Top ${roleTitle} boroughs by ${rankBy === 'revenue' ? 'revenue' : 'average fare'}`;
    const sorted = [...byBorough].sort((a, b) => Number(b[rankBy]) - Number(a[rankBy]));
    TaxiCharts.renderHorizontalBarChart($('biz-zone-bar-chart'), {
      ranked: true,
      items: sorted.map((b) => ({
        key: b.borough,
        label: b.borough,
        sublabel: `${count.format(b.trips)} trips`,
        value: Number(b[rankBy]),
        subValue: rankBy === 'revenue' ? `${money.format(b.average_fare)} avg fare` : `${money.format(b.revenue)} total`,
        color: '#D97706',
        active: $('borough').value === b.borough,
      })),
      formatValue: (v) => money.format(v),
      onClick: (item) => {
        $('borough').value = item.key;
        setZones('');
        loadRouteData();
      },
    });
  } else {
    $('biz-zone-title').textContent = `Top 12 ${roleTitle} zones by ${rankBy === 'revenue' ? 'revenue' : 'average fare'}`;
    const sorted = [...zones].sort((a, b) => Number(b[rankBy] || 0) - Number(a[rankBy] || 0)).slice(0, 12);
    TaxiCharts.renderHorizontalBarChart($('biz-zone-bar-chart'), {
      ranked: true,
      items: sorted.map((z) => ({
        key: String(z.location_id),
        borough: z.borough,
        label: z.zone_name,
        sublabel: z.borough,
        value: Number(z[rankBy] || 0),
        subValue: rankBy === 'revenue'
          ? `${count.format(z.trips)} trips · ${money.format(z.average_fare || 0)} avg`
          : `${money.format(z.revenue)} total · ${count.format(z.trips)} trips`,
        color: '#D97706',
        active: String($('zone').value) === String(z.location_id),
      })),
      formatValue: (v) => money.format(v),
      onClick: (item) => {
        $('borough').value = item.borough;
        setZones(item.key);
        loadRouteData();
      },
    });
  }

  const boroughRev = [...byBorough].sort((a, b) => b.revenue - a.revenue);
  const totalBoroughRev = boroughRev.reduce((s, b) => s + b.revenue, 0);
  TaxiCharts.renderNycBoroughMap($('biz-borough-map'), {
    activeBorough: $('borough').value,
    activeZone: $('zone').value,
    includeEwr: true,
    onSelectBorough: (boroughName) => {
      $('borough').value = $('borough').value === boroughName && !$('zone').value ? '' : boroughName;
      setZones('');
      loadRouteData();
    },
    onSelectZone: (locId, boroughName) => {
      $('borough').value = boroughName;
      setZones(String($('zone').value) === String(locId) ? '' : String(locId));
      loadRouteData();
    },
    onReset: () => {
      $('borough').value = '';
      setZones('');
      loadRouteData();
    },
  });

  TaxiCharts.renderDonutChart($('biz-borough-donut'), {
    items: boroughRev.map((b, i) => ({
      key: b.borough,
      label: b.borough,
      value: b.revenue,
      color: TaxiCharts.PALETTE[i % TaxiCharts.PALETTE.length],
    })),
    centerLabel: 'Total revenue',
    centerValue: formatCompactMoney(totalBoroughRev),
    formatValue: (v) => formatCompactMoney(v),
    onClick: (item) => {
      $('borough').value = item.key;
      setZones('');
      loadRouteData();
    },
  });

  const puDo = state.economics?.borough_comparison || [];
  TaxiCharts.renderGroupedBarChart($('biz-pu-do-chart'), {
    series: [
      { key: 'pickup', label: 'Pickup revenue', color: '#1E40AF', format: (v) => formatCompactMoney(v) },
      { key: 'dropoff', label: 'Drop-off revenue', color: '#D97706', format: (v) => formatCompactMoney(v) },
    ],
    groups: puDo.map((row) => ({
      key: row.borough,
      label: row.borough,
      values: {
        pickup: Number(row.pickup_revenue || 0),
        dropoff: Number(row.dropoff_revenue || 0),
      },
    })),
  });

  const topYieldZones = [...zones].sort((a, b) => Number(b.revenue) - Number(a.revenue)).slice(0, 8);
  TaxiCharts.renderGroupedBarChart($('biz-yield-chart'), {
    series: [
      { key: 'fare', label: 'Avg base fare', color: '#1E40AF', format: (v) => money.format(v) },
      { key: 'total', label: 'Avg total charge', color: '#056B61', format: (v) => money.format(v) },
    ],
    groups: topYieldZones.map((z) => ({
      key: String(z.location_id),
      label: z.zone_name.length > 14 ? z.zone_name.slice(0, 13) + '…' : z.zone_name,
      sublabel: z.borough,
      values: {
        fare: Number(z.average_fare || 0),
        total: Number(z.trips) > 0 ? Number(z.revenue) / Number(z.trips) : 0,
      },
    })),
  });

  const topMixZones = [...zones].sort((a, b) => Number(b.revenue) - Number(a.revenue)).slice(0, 12);
  TaxiCharts.renderStackedColumnChart($('biz-zones-mix-chart'), {
    series: [
      { key: 'fares', label: 'Base fare', color: '#1E40AF' },
      { key: 'extras', label: 'Tips & surcharges', color: '#D97706' },
    ],
    items: topMixZones.map((z) => {
      const rev = Number(z.revenue || 0);
      const fares = Number(z.fares || 0);
      const extras = Math.max(0, rev - fares);
      const shortName = z.zone_name.length > 13 ? z.zone_name.slice(0, 12) + '…' : z.zone_name;
      return {
        key: String(z.location_id),
        label: z.zone_name,
        shortLabel: shortName,
        values: { fares, extras },
        detail: `${z.zone_name} (${z.borough}): ${money.format(rev)} total (Base fare: ${money.format(fares)} · Tips & surcharges: ${money.format(extras)} · ${count.format(z.trips)} trips)`,
      };
    }),
    formatValue: (v) => formatCompactMoney(v),
  });
}

function renderBusinessPricing() {
  const bands = state.distance || [];
  const payments = state.economics?.payment_types || [];
  const brackets = state.economics?.tip_brackets || [];
  const sum = summarizeHourly(state.stats.hourly || []);

  let totalTips = 0;
  let totalFares = 0;
  for (const p of payments) {
    totalTips += Number(p.tips || 0);
    totalFares += Number(p.fares || 0);
  }
  const shortHaulTrips = bands.filter((b) => Number(b.band) <= 2).reduce((s, b) => s + Number(b.trips || 0), 0);
  const longHaulRev = bands.filter((b) => Number(b.band) >= 5).reduce((s, b) => s + Number(b.trips || 0) * Number(b.average_total || 0), 0);
  const totalBandTrips = bands.reduce((s, b) => s + Number(b.trips || 0), 0);
  const totalBandRev = bands.reduce((s, b) => s + Number(b.trips || 0) * Number(b.average_total || 0), 0);

  renderKpis($('biz-pricing-kpis'), [
    ['Avg base fare', sum.trips ? money.format(sum.fares / sum.trips) : '—'],
    ['Avg tip / trip', sum.trips ? money.format(totalTips / sum.trips) : '—'],
    ['Effective tip rate', totalFares > 0 ? `${decimal.format((totalTips / totalFares) * 100)}%` : '—'],
    ['Short-haul share (<3 mi)', totalBandTrips ? `${decimal.format((shortHaulTrips / totalBandTrips) * 100)}%` : '—'],
    ['Long-haul rev (10+ mi)', totalBandRev ? `${decimal.format((longHaulRev / totalBandRev) * 100)}%` : '—'],
  ]);

  const bandLabels = ['< 1 mi', '1–3 mi', '3–5 mi', '5–10 mi', '10–20 mi', '20+ mi'];
  TaxiCharts.renderGroupedBarChart($('biz-distance-fare-chart'), {
    series: [
      { key: 'fare', label: 'Avg base fare', color: '#1E40AF', format: (v) => money.format(v) },
      { key: 'total', label: 'Avg total charge', color: '#D97706', format: (v) => money.format(v) },
    ],
    groups: bands.map((b) => ({
      key: String(b.band),
      label: bandLabels[b.band - 1] || `Band ${b.band}`,
      sublabel: `${decimal.format(b.average_distance || 0)} mi avg`,
      values: {
        fare: Number(b.average_fare || 0),
        total: Number(b.average_total || 0),
      },
    })),
  });

  TaxiCharts.renderHorizontalBarChart($('biz-distance-volume-chart'), {
    items: bands.map((b) => ({
      key: String(b.band),
      label: bandLabels[b.band - 1] || `Band ${b.band}`,
      sublabel: `${money.format(b.fare_per_mile || 0)}/mi · ${decimal.format(b.average_duration || 0)} min avg`,
      value: Number(b.trips || 0),
      subValue: `${money.format(b.average_total || 0)} avg total`,
      color: '#056B61',
    })),
    formatValue: (v) => `${count.format(v)} trips`,
  });

  TaxiCharts.renderDonutChart($('biz-payment-donut'), {
    items: payments.map((p, idx) => ({
      key: p.payment_label,
      label: p.payment_label,
      value: Number(p.revenue || 0),
      color: TaxiCharts.PALETTE[idx % TaxiCharts.PALETTE.length],
    })),
    centerLabel: 'Total charges',
    centerValue: formatCompactMoney(payments.reduce((s, p) => s + Number(p.revenue || 0), 0)),
    formatValue: (v) => formatCompactMoney(v),
  });

  TaxiCharts.renderGroupedBarChart($('biz-payment-bar'), {
    series: [
      { key: 'fare', label: 'Avg base fare', color: '#1E40AF', format: (v) => money.format(v) },
      { key: 'tip', label: 'Avg tip', color: '#056B61', format: (v) => money.format(v) },
    ],
    groups: payments.slice(0, 5).map((p) => ({
      key: String(p.payment_code),
      label: p.payment_label,
      values: {
        fare: Number(p.avg_fare || 0),
        tip: Number(p.avg_tip || 0),
      },
    })),
  });

  TaxiCharts.renderHorizontalBarChart($('biz-tip-brackets-chart'), {
    items: brackets.map((b, idx) => ({
      key: b.bracket,
      label: b.bracket,
      sublabel: `${money.format(b.avg_tip || 0)} avg tip · ${money.format(b.avg_total || 0)} avg total`,
      value: Number(b.trips || 0),
      color: TaxiCharts.PALETTE[idx % TaxiCharts.PALETTE.length],
    })),
    formatValue: (v) => `${count.format(v)} trips`,
  });

  TaxiCharts.renderDonutChart($('biz-distance-rev-donut'), {
    items: bands.map((b, idx) => ({
      key: String(b.band),
      label: bandLabels[b.band - 1] || `Band ${b.band}`,
      value: Number(b.trips || 0) * Number(b.average_total || 0),
      color: TaxiCharts.PALETTE[idx % TaxiCharts.PALETTE.length],
    })),
    centerLabel: 'Total charges',
    centerValue: formatCompactMoney(totalBandRev),
    formatValue: (v) => formatCompactMoney(v),
  });

  TaxiCharts.renderGroupedBarChart($('biz-distance-perf-chart'), {
    scaleEachSeries: true,
    series: [
      { key: 'dist', label: 'Avg distance (mi)', color: '#1E40AF', format: (v) => `${decimal.format(v)} mi` },
      { key: 'dur', label: 'Avg duration (min)', color: '#D97706', format: (v) => `${decimal.format(v)} min` },
    ],
    groups: bands.map((b) => ({
      key: String(b.band),
      label: bandLabels[b.band - 1] || `Band ${b.band}`,
      sublabel: `${money.format(b.fare_per_mile || 0)}/mi`,
      values: {
        dist: Number(b.average_distance || 0),
        dur: Number(b.average_duration || 0),
      },
      detail: `${bandLabels[b.band - 1] || `Band ${b.band}`}: ${decimal.format(b.average_distance || 0)} mi avg · ${decimal.format(b.average_duration || 0)} min avg · ${money.format(b.fare_per_mile || 0)}/mi`,
    })),
    defaultPrompt: 'Each metric uses its own scale. Hover or click a distance tier to compare.',
  });
}

/* ==================== DATA ENGINEER RENDERERS ==================== */

function renderDePipeline() {
  const { runs, run } = state.audit;
  $('de-run-select').replaceChildren();
  for (const item of runs) option($('de-run-select'), item.run_id, `#${item.run_id} · ${item.status}`);
  $('de-run-select').value = run?.run_id ?? '';
  $('de-run-select').disabled = !runs.length;

  $('de-run-summary').textContent = run
    ? `#${run.run_id} · ${run.status} (${run.source_kind})` + (run.finished_at ? ` · finished ${new Date(run.finished_at).toLocaleString()}` : '')
    : 'Waiting for a pipeline run.';

  const read = Number(run?.rows_read || 0);
  const loaded = Number(run?.rows_loaded || 0);
  const rejected = Number(run?.rows_rejected || 0);
  const passRate = read > 0 ? (loaded / read) * 100 : 0;

  renderKpis($('de-pipeline-kpis'), [
    ['Active run', run ? `#${run.run_id}` : '—', run ? `${run.status} · ${run.source_kind}` : undefined],
    ['Bronze rows read', run?.rows_read != null ? formatCompactCount(read) : '—', run?.rows_read != null ? count.format(read) : undefined],
    ['Gold rows committed', run?.rows_loaded != null ? formatCompactCount(loaded) : '—', run?.rows_loaded != null ? count.format(loaded) : undefined],
    ['Quarantined rows', run?.rows_rejected != null ? count.format(rejected) : '—'],
    ['Validation pass rate', read > 0 ? `${decimal.format(passRate)}%` : '—'],
  ]);

  if (!['bronze', 'silver', 'gold'].includes(state.stage)) state.stage = 'bronze';
  TaxiCharts.renderMedallionFunnel($('de-funnel-chart'), {
    activeStage: state.stage,
    formatValue: (v) => count.format(v),
    onSelect: (stageKey) => {
      if (stageKey === 'quarantine') {
        navigateTo('/de/quality');
        return;
      }
      state.stage = stageKey;
      renderDePipelineStage();
    },
    stages: [
      { key: 'bronze', label: '1. Bronze', pct: '100% input', value: run?.rows_read ?? null, subtitle: `${run?.bronze_files?.length || 0} source snapshots`, color: '#b45309' },
      { key: 'silver', label: '2. Silver (in RAM)', pct: read ? `${decimal.format(passRate)}% valid` : '', value: run?.rows_loaded ?? null, subtitle: '0 persisted Silver tables', color: '#2563eb' },
      { key: 'gold', label: '3. Gold Warehouse', pct: 'Reconciled', value: run?.rows_loaded ?? null, subtitle: 'fact_trip + 3 marts', color: '#056b61' },
      { key: 'quarantine', label: 'Quarantine', pct: read ? `${decimal.format((rejected / read) * 100)}% rejected` : '', value: run?.rows_rejected ?? null, subtitle: 'Open Quality view →', color: '#dc2626' },
    ],
  });

  const chronologicalRuns = [...runs].reverse();
  TaxiCharts.renderStackedColumnChart($('de-run-history-chart'), {
    series: [
      { key: 'loaded', label: 'Gold loaded', color: '#056B61' },
      { key: 'rejected', label: 'Quarantined', color: '#DC2626' },
    ],
    items: chronologicalRuns.map((r) => ({
      key: String(r.run_id),
      label: `Run #${r.run_id} (${r.status})`,
      shortLabel: `#${r.run_id}`,
      values: {
        loaded: Number(r.rows_loaded || 0),
        rejected: Number(r.rows_rejected || 0),
      },
    })),
    formatValue: (v) => formatCompactCount(Math.round(v)),
  });

  renderDePipelineStage();
}

function renderDePipelineStage() {
  const { run } = state.audit;
  const target = $('de-stage-panel');
  const titles = {
    bronze: 'Bronze Source Snapshots (No SHA)',
    silver: 'Silver In-Memory Validation',
    gold: 'Gold Load & Mart Reconciliation',
  };
  target.replaceChildren(el('h2', titles[state.stage] || 'Pipeline Stage'));

  for (const btn of $('de-funnel-chart').querySelectorAll('.funnel-stage')) {
    const label = btn.querySelector('.funnel-badge')?.textContent?.toLowerCase() || '';
    const isCurrent = label.includes(state.stage);
    btn.setAttribute('aria-pressed', String(isCurrent));
  }

  if (!run?.bronze_files) {
    target.append(el('p', 'This run has no committed output. Check Airflow task logs for failure details.', 'muted'));
    return;
  }
  if (run.status !== 'success' && (state.stage === 'silver' || state.stage === 'gold')) {
    target.append(el('p', 'No trip passed validation in this run. Previously committed Gold partitions remain intact.', 'muted'));
    return;
  }

  if (state.stage === 'bronze') {
    target.append(el('p', 'Source files ingested into Bronze for this run, visualized by row count and storage footprint.', 'muted'));
    const rowsChart = el('div');
    const sizeChart = el('div');
    target.append(el('h3', 'Row volume by Bronze file', 'sub-heading'), rowsChart);
    target.append(el('h3', 'File size (KiB) by Bronze file', 'sub-heading'), sizeChart);

    TaxiCharts.renderHorizontalBarChart(rowsChart, {
      items: run.bronze_files.filter((f) => f.rows !== null && f.rows !== undefined).map((f) => ({
        key: f.file,
        label: f.file,
        sublabel: f.source,
        value: Number(f.rows || 0),
        subValue: `${decimal.format((f.bytes || 0) / 1024)} KiB`,
        color: '#B45309',
      })),
      formatValue: (v) => `${count.format(v)} rows`,
    });

    TaxiCharts.renderHorizontalBarChart(sizeChart, {
      items: run.bronze_files.map((f) => ({
        key: f.file,
        label: f.file,
        sublabel: f.source,
        value: Number(f.bytes || 0) / 1024,
        color: '#1E40AF',
      })),
      formatValue: (v) => `${decimal.format(v)} KiB`,
    });

    target.append(el('h3', 'Sample Bronze input records', 'sub-heading'));
    for (const sample of run.preview || []) {
      target.append(preview('Source row ' + sample.silver.source_row, sample.bronze));
    }
  } else if (state.stage === 'silver') {
    target.append(el('p', 'Transient in-memory validation transforms Bronze rows directly into Gold COPY batches with zero persisted Silver tables.', 'muted'));
    const rules = el('ol', undefined, 'rule-list');
    for (const rule of [
      'Great Expectations schema check validates required TLC columns prior to batch iteration.',
      'Normalize pickup/dropoff timestamps to America/New_York, flag DST ambiguous hours, and align hourly Manhattan weather.',
      'Compute deterministic MD5 trip_id and route invalid or duplicate records atomically to Quarantine.',
    ]) rules.append(el('li', rule));
    target.append(rules);
    for (const sample of run.preview || []) {
      const pair = el('div', undefined, 'details-grid');
      pair.append(
        preview('Bronze row ' + sample.silver.source_row, sample.bronze),
        preview('Silver normalized ' + sample.silver.source_row, sample.silver),
      );
      target.append(pair);
    }
  } else {
    target.append(el('p', 'Transaction reconciliation across fact_trip and all three dbt-modeled Gold marts.', 'muted'));
    const recChart = el('div');
    const partChart = el('div');
    target.append(el('h3', 'Fact vs Mart Trip Reconciliation', 'sub-heading'), recChart);
    target.append(el('h3', 'Committed Monthly Partitions', 'sub-heading'), partChart);

    const rec = state.warehouse?.reconciliation || [];
    TaxiCharts.renderGroupedBarChart(recChart, {
      series: [
        { key: 'trips', label: 'Trip count', color: '#1E40AF', format: (v) => count.format(Math.round(v)) },
        { key: 'revenue', label: 'Total revenue ($)', color: '#056B61', format: (v) => money.format(v) },
      ],
      groups: rec.map((r) => ({
        key: r.table_name,
        label: r.table_name,
        values: { trips: Number(r.trip_count || 0), revenue: Number(r.total_revenue || 0) },
      })),
    });

    const parts = state.warehouse?.partitions || [];
    TaxiCharts.renderHorizontalBarChart(partChart, {
      items: parts.map((p) => ({
        key: p.month,
        label: `Partition ${p.month}`,
        sublabel: `${p.days} days · ${money.format(p.revenue)}`,
        value: Number(p.trips || 0),
        color: '#056B61',
      })),
      formatValue: (v) => `${count.format(v)} trips`,
    });

    const navBtn = el('button', 'Open Interactive Gold Star Schema →', 'primary-btn');
    navBtn.type = 'button';
    navBtn.style.marginTop = '12px';
    navBtn.addEventListener('click', () => navigateTo('/de/warehouse'));
    target.append(navBtn);
  }
}

function renderDeQuality() {
  const { run, reasons, rejected, page, total_pages, total_rows } = state.audit;
  const read = Number(run?.rows_read || 0);
  const loaded = Number(run?.rows_loaded || 0);
  const rejectedCount = Number(run?.rows_rejected || 0);
  const rejectRate = read > 0 ? (rejectedCount / read) * 100 : 0;

  renderKpis($('de-quality-kpis'), [
    ['Run inspected', run ? `#${run.run_id}` : '—', run?.status],
    ['Accepted trips', formatCompactCount(loaded), count.format(loaded)],
    ['Rejected trips', count.format(rejectedCount)],
    ['Rejection rate', read > 0 ? `${decimal.format(rejectRate)}%` : '—'],
    ['Distinct error rules', count.format(reasons.length)],
  ]);

  TaxiCharts.renderHorizontalBarChart($('de-reasons-chart'), {
    ranked: true,
    items: reasons.map((r) => ({
      key: r.reason,
      label: r.reason,
      value: Number(r.records),
      subValue: rejectedCount ? `${decimal.format((Number(r.records) / rejectedCount) * 100)}% of rejections` : '',
      color: '#DC2626',
      active: state.reason === r.reason,
    })),
    formatValue: (v) => `${count.format(v)} rows`,
    onClick: (item) => {
      state.reason = state.reason === item.key ? '' : item.key;
      state.quarantinePage = 1;
      loadRouteData();
    },
  });

  TaxiCharts.renderDonutChart($('de-quality-donut'), {
    items: [
      { key: 'accepted', label: 'Accepted → Gold', value: loaded, color: '#056B61' },
      { key: 'rejected', label: 'Rejected → Quarantine', value: rejectedCount, color: '#DC2626' },
    ],
    centerLabel: 'Bronze read',
    centerValue: formatCompactCount(read),
    formatValue: (v) => count.format(Math.round(v)),
  });

  const select = $('de-reason-select');
  select.replaceChildren();
  option(select, '', 'All reasons');
  for (const r of reasons) option(select, r.reason, `${r.reason} · ${count.format(r.records)}`);
  select.value = state.reason;

  $('de-rejected-subtitle').textContent = state.reason
    ? `Filtered to "${state.reason}" (${count.format(total_rows)} rows).`
    : `Showing all rejection reasons (${count.format(total_rows)} rows).`;

  const list = $('de-rejected-list');
  list.replaceChildren();
  if (!rejected.length) {
    list.append(el('p', 'No rejected rows match this selection.', 'muted'));
  } else {
    for (const row of rejected) {
      list.append(preview(`Source row ${row.source_row} · ${row.reason}`, row.raw_record));
    }
  }
  renderPageControls($('de-rejected-pagination'), page, total_pages, total_rows, (nextPage) => {
    state.quarantinePage = nextPage;
    loadRouteData();
  });
}

/* ==================== INTERACTIVE STAR SCHEMA & GOLD BROWSER ==================== */

function renderStarSchemaDiagram() {
  const tables = state.warehouse?.tables || {};
  const svg = $('star-schema-svg');
  const nodesWrap = $('star-schema-nodes');
  svg.replaceChildren();
  nodesWrap.replaceChildren();

  const selected = state.goldTable;
  const connectedSet = new Set([selected]);
  for (const edge of STAR_EDGES) {
    if (edge.from === selected) connectedSet.add(edge.to);
    if (edge.to === selected) connectedSet.add(edge.from);
  }

  for (const edge of STAR_EDGES) {
    const p1 = STAR_LAYOUT[edge.from];
    const p2 = STAR_LAYOUT[edge.to];
    const isHighlighted = edge.from === selected || edge.to === selected;
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2 + edge.curve;
    const d = edge.curve !== 0
      ? `M ${p1.x} ${p1.y} Q ${midX} ${midY} ${p2.x} ${p2.y}`
      : `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', [
      'star-edge',
      edge.type === 'lineage' ? 'lineage' : 'fk',
      isHighlighted ? 'highlighted' : 'dimmed',
    ].join(' '));
    svg.append(path);

    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    const lblX = edge.curve !== 0 ? midX : (p1.x + p2.x) / 2;
    const lblY = (edge.curve !== 0 ? (p1.y + p2.y) / 2 + edge.curve * 0.55 : midY) - 6;
    text.setAttribute('x', String(lblX));
    text.setAttribute('y', String(lblY));
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('class', `star-edge-label ${isHighlighted ? 'highlighted' : 'dimmed'}`);
    text.textContent = edge.label;
    svg.append(text);
  }

  for (const [name, pos] of Object.entries(STAR_LAYOUT)) {
    const meta = tables[name] || { name, badge: 'TABLE', kind: 'dimension', pk: [], row_count: 0 };
    const btn = el('button', undefined, `star-node kind-${meta.kind}`);
    btn.type = 'button';
    btn.dataset.table = name;
    btn.style.left = pos.x + 'px';
    btn.style.top = pos.y + 'px';
    btn.setAttribute('aria-pressed', String(name === selected));
    if (name !== selected) {
      btn.classList.add(connectedSet.has(name) ? 'connected' : 'dimmed');
    }

    const head = el('div', undefined, 'star-node-head');
    head.append(
      el('span', meta.badge, 'star-node-badge'),
      el('span', `${formatCompactCount(meta.row_count)} rows`, 'star-node-rows'),
    );
    const title = el('strong', name, 'star-node-name');
    const pkText = meta.pk?.length ? `PK: ${meta.pk.join(', ')}` : '';
    const keys = el('span', pkText, 'star-node-keys');

    btn.append(head, title, keys);
    btn.addEventListener('click', () => selectGoldTable(name));
    nodesWrap.append(btn);
  }
}

function selectGoldTable(tableName) {
  if (!tableName || state.goldTable === tableName) return;
  state.goldTable = tableName;
  state.goldPage = 1;
  $('dataset').value = tableName;
  loadRouteData();
}

function renderDeWarehouse() {
  const tables = state.warehouse?.tables || {};
  const meta = tables[state.goldTable];
  $('dataset').value = state.goldTable;
  $('star-selected-badge').textContent = `Selected: ${state.goldTable}`;

  renderStarSchemaDiagram();

  if (meta) {
    $('star-meta-title').textContent = meta.title;
    $('star-meta-desc').textContent = meta.description;
    $('star-meta-kind').textContent = meta.badge;

    const details = $('star-meta-details');
    details.replaceChildren();
    const grainRow = el('div', undefined, 'star-meta-row');
    grainRow.append(el('strong', 'Grain:'), el('span', meta.grain));
    const pkRow = el('div', undefined, 'star-meta-row');
    pkRow.append(el('strong', 'Primary key:'), el('span', meta.pk.join(', ')));
    const rowsRow = el('div', undefined, 'star-meta-row');
    rowsRow.append(el('strong', 'Row count:'), el('span', `${count.format(meta.row_count)} rows`));
    details.append(grainRow, pkRow, rowsRow);

    if (meta.fks?.length) {
      const fkRow = el('div', undefined, 'star-meta-row');
      fkRow.append(el('strong', 'Foreign keys:'));
      const fkList = el('span', meta.fks.map((f) => `${f.column} → ${f.references} (${f.role})`).join(' · '));
      fkRow.append(fkList);
      details.append(fkRow);
    }

    const pkSet = new Set(meta.pk || []);
    const fkSet = new Set((meta.fks || []).map((f) => f.column));
    const colsWrap = $('star-meta-columns');
    colsWrap.replaceChildren();
    for (const col of meta.columns || []) {
      const pill = el('span', undefined, 'col-pill');
      if (pkSet.has(col.name)) pill.classList.add('is-pk');
      else if (fkSet.has(col.name)) pill.classList.add('is-fk');
      const prefix = pkSet.has(col.name) ? 'PK ' : fkSet.has(col.name) ? 'FK ' : '';
      pill.append(el('code', prefix + col.name), el('span', col.type));
      colsWrap.append(pill);
    }
  }

  TaxiCharts.renderHorizontalBarChart($('de-gold-sizes-chart'), {
    items: Object.values(tables).map((t) => ({
      key: t.name,
      label: t.name,
      sublabel: t.badge,
      value: Number(t.row_count || 0),
      color: t.name === state.goldTable ? '#D97706' : '#1E40AF',
      active: t.name === state.goldTable,
    })),
    formatValue: (v) => `${count.format(v)} rows`,
    onClick: (item) => selectGoldTable(item.key),
  });

  if (state.goldData) {
    $('gold-browser-title').textContent = `Table Preview: gold.${state.goldData.table}`;
    $('gold-browser-desc').textContent = meta?.description || '';
    renderGoldTable($('gold-data'), state.goldData.rows);
    renderPageControls(
      $('gold-pagination'),
      state.goldData.page,
      state.goldData.total_pages,
      state.goldData.total_rows,
      (nextPage) => {
        state.goldPage = nextPage;
        loadRouteData();
      },
    );
  }
}

/* ==================== BOOT & EVENT WIRING ==================== */

async function boot() {
  window.addEventListener('popstate', () => {
    if (state.user) navigateTo(location.pathname, { replace: true });
  });

  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await performLogin($('login-username').value, $('login-password').value);
  });

  $('logout-btn').addEventListener('click', async () => {
    try {
      await apiPost('auth/logout');
    } catch (_) {
      // Ignore network hiccup on logout and reset client session view
    }
    try {
      const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json());
      state.demoAccounts = me.demo_accounts || state.demoAccounts;
      renderRoleQuickCards();
    } catch (_) {
      // Keep existing quick cards
    }
    handleSessionExpired('');
  });

  $('month').addEventListener('change', () => {
    state.run = state.reason = '';
    state.quarantinePage = 1;
    state.goldPage = 1;
    loadRouteData();
  });
  $('borough').addEventListener('change', () => {
    setZones('');
    loadRouteData();
  });
  for (const id of ['zone', 'weather', 'hour', 'location-role']) {
    $(id).addEventListener('change', loadRouteData);
  }
  $('date-from').addEventListener('change', () => {
    const bounds = getDateBounds();
    if (bounds) {
      if (!$('date-from').value || $('date-from').value < bounds.min_date) $('date-from').value = bounds.min_date;
      if ($('date-from').value > bounds.max_date) $('date-from').value = bounds.max_date;
      if ($('date-to').value && $('date-from').value > $('date-to').value) $('date-to').value = $('date-from').value;
    }
    loadRouteData();
  });
  $('date-to').addEventListener('change', () => {
    const bounds = getDateBounds();
    if (bounds) {
      if (!$('date-to').value || $('date-to').value > bounds.max_date) $('date-to').value = bounds.max_date;
      if ($('date-to').value < bounds.min_date) $('date-to').value = bounds.min_date;
      if ($('date-from').value && $('date-to').value < $('date-from').value) $('date-from').value = $('date-to').value;
    }
    loadRouteData();
  });
  $('reset-filters').addEventListener('click', () => {
    $('borough').value = $('hour').value = '';
    setDateBounds();
    $('location-role').value = 'pickup';
    $('weather').value = 'all';
    setZones('');
    loadRouteData();
  });

  $('tr-interval').addEventListener('change', renderTransportTemporal);
  $('tr-heatmap-metric').addEventListener('change', renderTransportHeatmap);
  $('tr-spatial-level').addEventListener('change', renderTransportSpatial);
  $('biz-interval').addEventListener('change', renderBusinessTemporal);
  $('biz-heatmap-metric').addEventListener('change', renderBusinessHeatmap);
  for (const id of ['biz-spatial-level', 'biz-rank-metric']) {
    $(id).addEventListener('change', renderBusinessZones);
  }
  $('biz-distance-refresh').addEventListener('click', loadRouteData);

  $('de-run-select').addEventListener('change', () => {
    state.run = $('de-run-select').value;
    state.reason = '';
    state.quarantinePage = 1;
    loadRouteData();
  });
  $('de-reason-select').addEventListener('change', () => {
    state.reason = $('de-reason-select').value;
    state.quarantinePage = 1;
    loadRouteData();
  });
  $('de-clear-reason').addEventListener('click', () => {
    state.reason = '';
    state.quarantinePage = 1;
    loadRouteData();
  });
  $('dataset').addEventListener('change', () => selectGoldTable($('dataset').value));

  try {
    const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json());
    if (me.authenticated && me.user) {
      state.user = me.user;
      await enterAuthenticatedShell(location.pathname);
    } else {
      state.demoAccounts = me.demo_accounts || [];
      renderRoleQuickCards();
      handleSessionExpired('');
    }
  } catch (err) {
    $('login-view').hidden = false;
    $('login-error').textContent = 'Unable to reach dashboard server.';
    $('login-error').hidden = false;
  }
}

boot();
