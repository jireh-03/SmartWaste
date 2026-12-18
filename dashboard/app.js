
'use strict';

const $ = id => document.getElementById(id);

const API = {
  telemetry: '/api/telemetry',
  health: '/api/health',
  history: '/api/history'
};

const REFRESH_INTERVAL = 3000;
const HISTORY_LIMIT = 100;
const FULL_THRESHOLD = 80;

let historyRecords = [];
let historyOffset = 0;
let historyHasMore = true;
let historyLoading = false;

// =====================================
// GENERAL HELPERS
// =====================================

function formatNumber(value, digits = 2) {
  const number = Number(value);

  return Number.isFinite(number)
    ? number.toFixed(digits)
    : '--';
}

function formatTime(value) {
  if (!value) return '--';

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? '--'
    : date.toLocaleString();
}

function setText(id, value) {
  const element = $(id);

  if (element) {
    element.textContent = value;
  }
}

function getFill(bin) {
  const value = bin?.fill_percentage ?? bin?.fill;
  return value == null ? NaN : Number(value);
}

function getBinStatus(bin) {
  return bin?.status || 'Unknown';
}

// =====================================
// LIVE BIN MONITORING
// =====================================

function updateBin(name, bin) {
  const fill = getFill(bin);
  const distance = Number(bin?.distance_cm);
  const status = getBinStatus(bin);

  const validFill = Number.isFinite(fill);
  const validDistance = Number.isFinite(distance);

  const isFull =
    String(status).toLowerCase() === 'full' ||
    (validFill && fill >= FULL_THRESHOLD);

  setText(
    name + '-summary',
    validFill ? formatNumber(fill) + '%' : '--%'
  );

  setText(name + '-status', status);

  setText(
    name + '-fill',
    validFill ? formatNumber(fill) + '%' : '--%'
  );

  setText(
    name + '-distance',
    validDistance ? formatNumber(distance) + ' cm' : '-- cm'
  );

  setText(name + '-time', formatTime(bin?.recorded_at));
  setText(name + '-badge', status);

  const progress = $(name + '-progress');

  if (progress) {
    progress.style.width = validFill
      ? Math.max(0, Math.min(100, fill)) + '%'
      : '0%';

    progress.style.backgroundColor = isFull
      ? '#DC2626'
      : '#43A581';
  }

  const badge = $(name + '-badge');

  if (badge) {
    badge.style.backgroundColor = isFull
      ? '#FEE2E2'
      : '#DCFCE7';

    badge.style.color = isFull
      ? '#991B1B'
      : '#166534';
  }
}

// =====================================
// LATEST LIVE READINGS TABLE
// =====================================

function renderLatestReadings(bins) {
  const body = $('latest-body');

  if (!body) return;

  body.replaceChildren();

  ['paper', 'plastic'].forEach(name => {
    const bin = bins?.[name];

    const tr = document.createElement('tr');

    const values = [
      name.charAt(0).toUpperCase() + name.slice(1),

      bin?.distance_cm != null
        ? formatNumber(bin.distance_cm) + ' cm'
        : '--',

      Number.isFinite(getFill(bin))
        ? formatNumber(getFill(bin)) + '%'
        : '--',

      getBinStatus(bin),

      formatTime(bin?.recorded_at)
    ];

    values.forEach(value => {
      const td = document.createElement('td');
      td.textContent = String(value);
      tr.appendChild(td);
    });

    body.appendChild(tr);
  });
}

// =====================================
// BIN ALERT NOTIFICATIONS
// =====================================

function prepareBinAlert() {
  if ($('bin-alert-container')) return;

  const container = document.createElement('div');

  container.id = 'bin-alert-container';
  container.setAttribute('role', 'status');
  container.setAttribute('aria-live', 'polite');

  container.style.display = 'none';
  container.style.margin = '0 0 20px';
  container.style.padding = '16px 20px';
  container.style.borderRadius = '10px';
  container.style.background = '#FEE2E2';
  container.style.border = '1px solid #FCA5A5';
  container.style.color = '#991B1B';

  const heading = Array.from(
    document.querySelectorAll('h1')
  ).find(element =>
    element.textContent.toLowerCase().includes('waste bin overview')
  );

  if (heading && heading.parentElement) {
    heading.parentElement.insertAdjacentElement(
      'afterend',
      container
    );
  } else {
    const main = document.querySelector('main') || document.body;
    main.prepend(container);
  }
}

function updateBinAlerts(bins) {
  prepareBinAlert();

  const container = $('bin-alert-container');

  if (!container) return;

  const alerts = [];

  ['paper', 'plastic'].forEach(name => {
    const bin = bins?.[name] || {};
    const fill = getFill(bin);

    const status = String(
      bin.status || ''
    ).toLowerCase();

    const isFull =
      status === 'full' ||
      (Number.isFinite(fill) && fill >= FULL_THRESHOLD);

    if (isFull) {
      alerts.push({
        name: name.charAt(0).toUpperCase() + name.slice(1),
        fill: Number.isFinite(fill)
          ? formatNumber(fill) + '%'
          : 'Full'
      });
    }
  });

  container.replaceChildren();

  if (alerts.length === 0) {
    container.style.display = 'none';
    return;
  }

  const title = document.createElement('strong');
  title.textContent = '⚠ BIN FULL ALERT';
  title.style.display = 'block';
  title.style.fontSize = '16px';
  title.style.marginBottom = '8px';

  container.appendChild(title);

  alerts.forEach(alert => {
    const message = document.createElement('p');

    message.textContent =
      alert.name + ' Bin is Full (' + alert.fill +
      ') — Please empty the bin.';

    message.style.margin = '5px 0';
    message.style.fontWeight = '600';

    container.appendChild(message);
  });

  container.style.display = 'block';
}

// =====================================
// HISTORY TABLE STRUCTURE
// =====================================

function prepareHistoryTable() {
  const body = $('history-body');

  if (!body) return;

  const table = body.closest('table');

  if (!table) return;

  let thead = table.querySelector('thead');

  if (!thead) {
    thead = document.createElement('thead');
    table.insertBefore(thead, body);
  }

  const headerRow = document.createElement('tr');

  [
    'Bin Type',
    'Record ID',
    'Distance',
    'Fill Level',
    'Status',
    'Recorded At'
  ].forEach(label => {
    const th = document.createElement('th');
    th.textContent = label;
    headerRow.appendChild(th);
  });

  thead.replaceChildren(headerRow);

  let controls = $('history-controls');

  if (!controls) {
    controls = document.createElement('div');
    controls.id = 'history-controls';

    controls.style.display = 'flex';
    controls.style.justifyContent = 'center';
    controls.style.alignItems = 'center';
    controls.style.gap = '12px';
    controls.style.flexWrap = 'wrap';
    controls.style.padding = '18px 0';

    table.insertAdjacentElement('afterend', controls);
  }

  if (!$('load-more-history')) {
    const button = document.createElement('button');

    button.id = 'load-more-history';
    button.type = 'button';
    button.textContent = 'Load Older Records';

    button.style.padding = '10px 18px';
    button.style.border = 'none';
    button.style.borderRadius = '6px';
    button.style.cursor = 'pointer';

    button.addEventListener('click', loadOlderHistory);

    controls.appendChild(button);
  }

  if (!$('history-info')) {
    const info = document.createElement('span');

    info.id = 'history-info';
    info.style.fontSize = '13px';

    controls.appendChild(info);
  }
}

// =====================================
// HISTORY TABLE DISPLAY
// =====================================

function renderHistory() {
  const body = $('history-body');

  if (!body) return;

  const sortedRecords = [...historyRecords].sort(
    (a, b) =>
      new Date(b.recorded_at).getTime() -
      new Date(a.recorded_at).getTime()
  );

  body.replaceChildren();

  if (sortedRecords.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');

    td.colSpan = 6;
    td.textContent = 'No detected waste insertion events yet.';

    tr.appendChild(td);
    body.appendChild(tr);
  }

  sortedRecords.forEach(record => {
    const tr = document.createElement('tr');

    const values = [
      record.material
        ? record.material.charAt(0).toUpperCase() +
          record.material.slice(1)
        : '--',

      record.id ?? '--',

      record.distance_cm != null
        ? formatNumber(record.distance_cm) + ' cm'
        : '--',

      record.fill_percentage != null
        ? formatNumber(record.fill_percentage) + '%'
        : '--',

      record.status || 'Unknown',

      formatTime(record.recorded_at)
    ];

    values.forEach(value => {
      const td = document.createElement('td');
      td.textContent = String(value);
      tr.appendChild(td);
    });

    body.appendChild(tr);
  });

  const info = $('history-info');

  if (info) {
    info.textContent =
      'Displaying ' + historyRecords.length + ' records';
  }

  const button = $('load-more-history');

  if (button) {
    button.disabled = !historyHasMore || historyLoading;

    button.textContent = historyLoading
      ? 'Loading...'
      : historyHasMore
        ? 'Load Older Records'
        : 'No More Records';

    button.style.opacity = button.disabled ? '0.6' : '1';
  }
}

// =====================================
// FETCH HISTORY FROM DATABASE
// =====================================

async function fetchHistory(material, offset) {
  const params = new URLSearchParams({
    material,
    limit: String(HISTORY_LIMIT),
    offset: String(offset)
  });

  return fetchJSON(
    API.history + '?' + params.toString()
  );
}

function mergeHistory(records) {
  const recordMap = new Map();

  historyRecords.forEach(record => {
    recordMap.set(
      record.material + '-' + record.id,
      record
    );
  });

  records.forEach(record => {
    recordMap.set(
      record.material + '-' + record.id,
      record
    );
  });

  historyRecords = Array.from(recordMap.values());
}

async function refreshHistory() {
  if (historyLoading) return;

  try {
    const [paper, plastic] = await Promise.all([
      fetchHistory('paper', 0),
      fetchHistory('plastic', 0)
    ]);

    const latestRecords = [
      ...(paper.history || []),
      ...(plastic.history || [])
    ];

    mergeHistory(latestRecords);

    historyHasMore =
      Boolean(paper.has_more) ||
      Boolean(plastic.has_more);

    renderHistory();

  } catch (error) {
    console.error('History update failed:', error);
  }
}

// =====================================
// LOAD OLDER RECORDS
// =====================================

async function loadOlderHistory() {
  if (historyLoading || !historyHasMore) return;

  historyLoading = true;
  renderHistory();

  try {
    const nextOffset = historyOffset + HISTORY_LIMIT;

    const [paper, plastic] = await Promise.all([
      fetchHistory('paper', nextOffset),
      fetchHistory('plastic', nextOffset)
    ]);

    const olderRecords = [
      ...(paper.history || []),
      ...(plastic.history || [])
    ];

    mergeHistory(olderRecords);

    historyOffset = nextOffset;

    historyHasMore =
      Boolean(paper.has_more) ||
      Boolean(plastic.has_more);

  } catch (error) {
    console.error('Unable to load older records:', error);

  } finally {
    historyLoading = false;
    renderHistory();
  }
}

// =====================================
// FETCH JSON
// =====================================

async function fetchJSON(url) {
  const response = await fetch(url, {
    cache: 'no-store',
    headers: {
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error('HTTP ' + response.status);
  }

  return response.json();
}

// =====================================
// DASHBOARD REFRESH
// =====================================

async function refreshDashboard() {
  try {
    const [telemetry, health] = await Promise.all([
      fetchJSON(API.telemetry),
      fetchJSON(API.health)
    ]);

    const bins = telemetry.bins || {};

    updateBin('paper', bins.paper || {});
    updateBin('plastic', bins.plastic || {});

    // Update the latest live readings table.
    renderLatestReadings(bins);

    // Update automatic full-bin alerts.
    updateBinAlerts(bins);

    setText('updated', formatTime(telemetry.updated_at));

    setText(
      'device-id',
      telemetry.device_id || health.device_id || '--'
    );

    const sensorsOnline =
      telemetry.components?.sensors === 'Online';

    setText(
      'sensor-status',
      sensorsOnline ? 'Online' : 'Offline'
    );

    setText('backend-status', 'Connected');

    setText(
      'database-status',
      health.database_connected
        ? 'Connected'
        : 'Disconnected'
    );

    const connection = $('connection');

    if (connection) {
      connection.textContent = '● Live connection';
      connection.className = 'pill online';
    }

  } catch (error) {
    console.error('Dashboard update failed:', error);

    const connection = $('connection');

    if (connection) {
      connection.textContent = '● Connection lost';
      connection.className = 'pill offline';
    }

    setText('backend-status', 'Disconnected');
  }
}

// =====================================
// INITIALIZATION
// =====================================

async function initializeDashboard() {
  prepareHistoryTable();
  prepareBinAlert();

  renderHistory();

  await Promise.all([
    refreshDashboard(),
    refreshHistory()
  ]);

  setInterval(refreshDashboard, REFRESH_INTERVAL);
  setInterval(refreshHistory, REFRESH_INTERVAL);
}

initializeDashboard();
