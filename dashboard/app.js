'use strict';

/* =========================================
   SMARTWASTE / SORTCYCLE DASHBOARD
   Servo-free | On-demand camera capture
   Two ultrasonic sensors: Paper + Plastic
========================================= */

const paths = {
  recycle: '<path d="m7 7 3-5 4 1 2 4m-4 0h4V3M19 9l3 5-2 4h-5m2-4-2 4 4 2M13 21H6l-3-4 3-5m-4 1 4-1 2 4"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
  checklist: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2m-6 8 2 2 4-4"/>',
  settings: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="white"/><circle cx="15" cy="12" r="2" fill="white"/><circle cx="10" cy="18" r="2" fill="white"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  paper: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
  plastic: '<path d="M10 3h4m-4 0v4l-3 4v7a3 3 0 0 0 3 3h4a3 3 0 0 0 3-3v-7l-3-4V3m-7 10h10m-10 4h10"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  pulse: '<path d="M2 12h5l3-7 4 14 3-7h5"/>',
  camera: '<rect x="3" y="7" width="14" height="11" rx="2"/><path d="m17 11 4-2v7l-4-2"/>',
  bin: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  play: '<path d="m8 5 12 7-12 7z"/>',
  wifi: '<path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0m-9 4a4 4 0 0 1 6 0m-3 4h.01"/>',
  warn: '<path d="M12 3 2 20h20L12 3zm0 6v5m0 3h.01"/>',
  check: '<path d="m5 12 4 4 10-10"/>'
};

const icon = key =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  (paths[key] || paths.info) +
  '</svg>';

document.querySelectorAll('[data-icon]').forEach(node => {
  node.innerHTML = icon(node.dataset.icon);
});

const $ = selector => document.querySelector(selector);

const h = value =>
  String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem('sortcycle.' + key)) ?? fallback;
  } catch {
    return fallback;
  }
};

const write = (key, value) => {
  try {
    localStorage.setItem('sortcycle.' + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

const defaults = {
  name: 'ESP32-S3-CAM',
  source: 'live',
  base: '',
  interval: 3,
  full: 80,
  minConfidence: 75
};

let settings = {
  ...defaults,
  ...read('settings', {})
};

let checks = read('checks', {});
let filter = 'all';
let noticeFilter = 'all';
let running = true;
let timer;
let demoStep = 0;
let page = 'overview';
let testBusy = false;
let captureBusy = false;
let toastTimer;

let testOutput = 'No request sent yet.';

const at = offset =>
  new Date(Date.now() - offset * 1000).toISOString();

/* Demo data is only for dashboard preview. */

const demo = {
  updated_at: at(0),

  classification: {
    label: 'paper',
    confidence: 0.967,
    at: at(0)
  },

  counts: {
    paper: 128,
    plastic: 96
  },

  bins: {
    paper: {
      fill: 42,
      distance_cm: 29
    },
    plastic: {
      fill: 76,
      distance_cm: 12
    }
  },

  components: {
    camera: 'Ready',
    sensors: 'Sampling'
  },

  activity: [
    {
      label: 'paper',
      confidence: 0.967,
      status: 'Classified',
      at: at(0)
    },
    {
      label: 'plastic',
      confidence: 0.982,
      status: 'Classified',
      at: at(26)
    },
    {
      label: 'paper',
      confidence: 0.945,
      status: 'Classified',
      at: at(59)
    },
    {
      label: 'plastic',
      confidence: 0.913,
      status: 'Classified',
      at: at(116)
    }
  ],

  notifications: [
    {
      id: 'n1',
      severity: 'warning',
      title: 'Plastic bin nearing capacity',
      detail: 'Plastic bin is at 76% in the simulation.',
      at: at(140)
    },
    {
      id: 'n2',
      severity: 'info',
      title: 'Simulation ready',
      detail: 'Camera and two bin sensors are simulated.',
      at: at(520)
    }
  ]
};

let live = null;
let liveStatus = 'Waiting for backend';
let liveError = '';
let dismissed = new Set();

/* =========================================
   BASIC DISPLAY HELPERS
========================================= */

const data = () =>
  settings.source === 'demo' ? demo : live;

const time = value =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : '—';

const count = value =>
  Number.isFinite(Number(value))
    ? Number(value).toLocaleString()
    : '—';

const percent = value =>
  Number.isFinite(Number(value))
    ? Number(value) + '%'
    : '—';

const confidence = value =>
  Number.isFinite(Number(value))
    ? (Number(value) * 100).toFixed(1) + '%'
    : '—';

const material = value => ({
  paper: 'Paper',
  plastic: 'Plastic',
  unknown: 'Unknown',
  untrained: 'Model not trained',
  empty: 'No waste detected'
}[value] || 'Awaiting result');

const color = value => ({
  paper: 'mint',
  plastic: 'blue'
}[value] || 'gray');

const kind = value =>
  ['paper', 'plastic'].includes(value) ? value : 'info';

const glyph = (key, theme = 'mint') =>
  '<span class="glyph ' + theme + '">' + icon(key) + '</span>';

const pill = (text, theme = 'mint', dot = false) =>
  '<span class="pill ' + theme + '">' +
  (dot ? '<b></b>' : '') +
  h(text) +
  '</span>';

const button = (label, ico, attrs = '', primary = false) =>
  '<button type="button" class="btn ' +
  (primary ? 'primary' : '') +
  '" ' + attrs + '>' +
  icon(ico) +
  h(label) +
  '</button>';

const heading = (category, title, subtitle, actions = '') =>
  '<div class="page-head"><div>' +
  '<p class="eyebrow">' + category + '</p>' +
  '<h1>' + title + '</h1>' +
  '<p class="sub">' + subtitle + '</p>' +
  '</div>' +
  (actions ? '<div class="actions">' + actions + '</div>' : '') +
  '</div>';

const panelHead = (title, sub = '', right = '') =>
  '<div class="card-head"><div>' +
  '<h2>' + title + '</h2>' +
  (sub ? '<p>' + sub + '</p>' : '') +
  '</div>' + right + '</div>';

function toast(message) {
  const node = $('#toast');
  if (!node) return;

  node.textContent = message;
  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    node.textContent = '';
  }, 3200);
}

/* =========================================
   BACKEND URL VALIDATION
========================================= */

function validUrl(value) {
  const input = String(value || '').trim();

  if (!input) {
    return location.origin;
  }

  let url;

  try {
    url = new URL(input);
  } catch {
    throw Error('Enter a valid Python backend base URL.');
  }

  const local = [
    'localhost',
    '127.0.0.1',
    '[::1]'
  ].includes(url.hostname);

  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' &&
        (local || url.origin === location.origin))) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw Error(
      'Use an HTTPS backend URL or the local server HTTP URL.'
    );
  }

  return url.href.replace(/\/+$/, '');
}

function imageUrl(value) {
  if (!value) return '';

  try {
    const url = new URL(value, validUrl(settings.base) + '/');

    return ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : '';
  } catch {
    return '';
  }
}

/* =========================================
   BIN DISPLAY
========================================= */

function binCard(key, bin) {
  const level = Number(bin?.fill);
  const valid = Number.isFinite(level);
  const warn = valid && level >= settings.full;
  const near = valid && level >= settings.full - 10;

  const description = warn
    ? 'Full alert'
    : near
      ? 'Nearing full'
      : valid
        ? 'Normal'
        : 'No reading';

  return `
    <article class="bin">
      <div class="bin-title">
        ${glyph('bin', color(key))}
        <div>
          <h3>${material(key)} bin</h3>
          <small>HC-SR04 · Sensor ${key === 'paper' ? '01' : '02'}</small>
        </div>
        <strong>${valid ? percent(level) : '—'}</strong>
      </div>

      <div class="bar ${near ? 'warning' : key === 'plastic' ? 'bluebar' : ''}"
        ${valid
          ? 'role="progressbar" aria-valuenow="' + level + '"'
          : 'aria-hidden="true"'}>
        <span style="width:${valid ? Math.max(0, Math.min(100, level)) : 0}%"></span>
      </div>

      <div class="bin-bottom">
        <span>${description}</span>
        <span>
          ${Number.isFinite(Number(bin?.distance_cm))
            ? Number(bin.distance_cm) + ' cm to surface'
            : 'Distance unavailable'}
        </span>
      </div>
    </article>
  `;
}

/* =========================================
   ACTIVITY AND NOTIFICATIONS
========================================= */

function activityRows(items, empty = 'No classification events yet.') {
  return items.length
    ? items.map(event => `
        <div class="event">
          ${glyph(kind(event.label), color(event.label))}
          <div>
            <strong>${material(event.label)}</strong>
            <small>
              ${h(event.status || 'Classified')} ·
              ${confidence(event.confidence)} confidence
            </small>
          </div>
          <time>${time(event.at)}</time>
        </div>
      `).join('')
    : '<p class="empty-state">' + empty + '</p>';
}

const notices = () =>
  (data()?.notifications ?? []).filter(
    item => !dismissed.has(settings.source + ':' + item.id)
  );

function noticeRows(items, allowDismiss = false) {
  return items.length
    ? items.map(item => `
        <div class="event">
          ${glyph(
            item.severity === 'warning' ? 'warn' : 'info',
            item.severity === 'warning' ? 'amber' : 'mint'
          )}
          <div>
            <strong>${h(item.title)}</strong>
            <small>${h(item.detail)}</small>
          </div>
          <time>${time(item.at)}</time>
          ${allowDismiss
            ? '<button class="btn" type="button" data-dismiss="' +
              h(item.id) + '">Dismiss</button>'
            : ''}
        </div>
      `).join('')
    : '<p class="empty-state">No notification events to show.</p>';
}

/* =========================================
   METRIC CARDS
========================================= */

function metric(title, value, sub, ico, theme = 'mint') {
  return `
    <article class="metric">
      <div class="metric-top">
        <span>${title}</span>
        ${glyph(ico, theme)}
      </div>
      <strong>${value}</strong>
      <small>${sub}</small>
    </article>
  `;
}

function getCounts(d) {
  const counts = d?.counts || {};

  const paper = Number.isFinite(Number(counts.paper))
    ? Number(counts.paper)
    : 0;

  const plastic = Number.isFinite(Number(counts.plastic))
    ? Number(counts.plastic)
    : 0;

  return {
    paper,
    plastic,
    total: paper + plastic
  };
}

/* =========================================
   OVERVIEW PAGE
========================================= */

function overview() {
  const d = data();
  const classification = d?.classification;
  const picture = imageUrl(classification?.image_url);
  const isDemo = settings.source === 'demo';
  const counts = getCounts(d);

  const state = isDemo
    ? (running ? 'Simulation running' : 'Simulation paused')
    : liveStatus;

  const mode = isDemo
    ? 'Simulated data. Use Device settings to connect your backend.'
    : liveError ||
      'Live mode displays the latest ESP32 telemetry and classifications.';

  const actions = isDemo
    ? button(
        running ? 'Pause simulation' : 'Resume simulation',
        'play',
        'id="toggle"'
      ) +
      button('Simulate item', 'play', 'id="simulate"', true)
    : button(
        captureBusy ? 'Requesting...' : 'Capture Image',
        'camera',
        'data-capture' + (captureBusy ? ' disabled' : ''),
        true
      ) +
      button('Refresh now', 'pulse', 'id="refresh"');

  return heading(
    'Monitoring workspace',
    'System overview',
    'Camera classifications and bin capacity monitoring.',
    actions
  ) +

  `
    <div class="banner ${!isDemo && liveError ? 'warn' : ''}">
      ${icon('info')}
      <span>${h(mode)} · <strong>${h(state)}</strong></span>
      <a href="#settings">
        Device settings ${icon('arrow')}
      </a>
    </div>

    <section class="metrics" aria-label="Key metrics">
      ${metric(
        'Total classified',
        count(counts.total),
        'Paper and plastic combined',
        'layers',
        'mint'
      )}

      ${metric(
        'Paper items',
        count(counts.paper),
        'Classified as paper',
        'paper',
        'mint'
      )}

      ${metric(
        'Plastic items',
        count(counts.plastic),
        'Classified as plastic',
        'plastic',
        'blue'
      )}

      ${metric(
        'System status',
        state,
        d ? 'Updated ' + time(d.updated_at) : 'Awaiting telemetry',
        'pulse',
        !isDemo && liveStatus !== 'Online' ? 'amber' : 'mint'
      )}
    </section>

    <div class="dashboard-grid">
      <div class="stack">

        <section class="card panel">
          ${panelHead(
            'Camera classification',
            'ESP32-S3-CAM · Latest captured frame',
            pill(
              isDemo ? 'SIMULATED' : picture ? 'LATEST FRAME' : 'NO IMAGE',
              isDemo ? 'mint' : 'gray',
              true
            )
          )}

          <div class="camera">
            <span class="camera-label">CAM 01</span>

            ${
              isDemo
                ? '<div class="empty">' +
                  icon('camera') +
                  '<br>Demo camera preview</div>'
                : picture
                  ? '<img src="' + h(picture) +
                    '" alt="Latest frame from ESP32 camera" ' +
                    'referrerpolicy="no-referrer">' +
                    '<span class="empty" id="frame-error" hidden>' +
                    'Camera image unavailable</span>'
                  : '<span class="empty">' +
                    icon('camera') +
                    '<br>No image supplied by the backend</span>'
            }

            <span class="camera-time">${time(classification?.at)}</span>
          </div>

          <div class="classification">
            ${glyph(
              kind(classification?.label),
              color(classification?.label)
            )}

            <div>
              <small>Detected material</small>
              <strong>${material(classification?.label)}</strong>
            </div>

            <div class="confidence">
              <small>Model confidence</small>
              <strong>${confidence(classification?.confidence)}</strong>
            </div>
          </div>
        </section>

        <section class="card panel">
          ${panelHead(
            'Recent classification activity',
            'Latest reported classification results',
            '<a class="more" href="#activity">View activity ' +
            icon('arrow') + '</a>'
          )}

          ${activityRows((d?.activity ?? []).slice(0, 3))}
        </section>
      </div>

      <div class="stack">

        <section class="card panel">
          ${panelHead(
            'Bin fill levels',
            'Two ultrasonic distance readings',
            pill('Alert at ' + settings.full + '%', 'gray')
          )}

          ${binCard('paper', d?.bins?.paper)}
          ${binCard('plastic', d?.bins?.plastic)}
        </section>

        <section class="card panel">
          ${panelHead(
            'Device status',
            'Camera and ultrasonic sensors'
          )}

          <div class="component-list">
            <div class="component">
              <span>${icon('camera')} ESP32-S3-CAM</span>
              ${pill(d?.components?.camera || 'Unknown', 'gray', true)}
            </div>

            <div class="component">
              <span>${icon('pulse')} Paper HC-SR04</span>
              ${pill(
                d?.components?.paper_sensor ||
                d?.components?.sensors ||
                'Unknown',
                'gray',
                true
              )}
            </div>

            <div class="component">
              <span>${icon('pulse')} Plastic HC-SR04</span>
              ${pill(
                d?.components?.plastic_sensor ||
                d?.components?.sensors ||
                'Unknown',
                'gray',
                true
              )}
            </div>
          </div>
        </section>

        <section class="card panel">
          ${panelHead(
            'Notifications',
            'Capacity alerts and device events',
            '<a class="more" href="#notifications">View all ' +
            icon('arrow') + '</a>'
          )}

          ${noticeRows(notices().slice(0, 2))}
        </section>
      </div>
    </div>
  `;
}

/* =========================================
   CLASSIFICATION HISTORY PAGE
========================================= */

function activityPage() {
  const items = data()?.activity ?? [];

  const filtered = items.filter(event =>
    filter === 'all' || event.label === filter
  );

  return heading(
    'System records',
    'Classification activity',
    'Review the paper and plastic materials identified by the system.',
    button('Refresh', 'pulse', 'id="refresh"')
  ) +

  `
    <section class="card panel">
      ${panelHead(
        'Classification history',
        filtered.length + ' records displayed',
        `
          <select id="activity-filter" class="select">
            <option value="all" ${filter === 'all' ? 'selected' : ''}>
              All materials
            </option>
            <option value="paper" ${filter === 'paper' ? 'selected' : ''}>
              Paper
            </option>
            <option value="plastic" ${filter === 'plastic' ? 'selected' : ''}>
              Plastic
            </option>
          </select>
        `
      )}

      ${
        filtered.length
          ? `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Material</th>
                    <th>Confidence</th>
                    <th>Status</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.map(event => `
                    <tr>
                      <td>
                        <span class="table-material">
                          ${glyph(kind(event.label), color(event.label))}
                          ${material(event.label)}
                        </span>
                      </td>
                      <td>${confidence(event.confidence)}</td>
                      <td>${pill(event.status || 'Classified', 'mint')}</td>
                      <td>${time(event.at)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `
          : '<p class="empty-state">No matching classification records.</p>'
      }
    </section>
  `;
}

/* =========================================
   NOTIFICATIONS PAGE
========================================= */

function notificationsPage() {
  const items = notices();

  const filtered = items.filter(item =>
    noticeFilter === 'all' || item.severity === noticeFilter
  );

  return heading(
    'System messages',
    'Notifications',
    'Monitor bin capacity warnings and device events.',
    button('Refresh', 'pulse', 'id="refresh"')
  ) +

  `
    <section class="card panel">
      ${panelHead(
        'Notification center',
        filtered.length + ' active notifications',
        `
          <select id="notice-filter" class="select">
            <option value="all" ${noticeFilter === 'all' ? 'selected' : ''}>
              All messages
            </option>
            <option value="warning" ${noticeFilter === 'warning' ? 'selected' : ''}>
              Warnings
            </option>
            <option value="info" ${noticeFilter === 'info' ? 'selected' : ''}>
              Information
            </option>
          </select>
        `
      )}

      <div class="notice-list">
        ${noticeRows(filtered, true)}
      </div>
    </section>
  `;
}

/* =========================================
   WIRING REFERENCE PAGE
========================================= */

function wiringPage() {
  return heading(
    'Hardware reference',
    'Wiring & pins',
    'Reference connections for the ESP32-S3-CAM and two ultrasonic sensors.'
  ) +

  `
    <div class="dashboard-grid">

      <section class="card panel">
        ${panelHead(
          'System components',
          'Main hardware used in SmartWaste'
        )}

        <div class="wiring-list">
          ${[
            [
              'cpu',
              'ESP32-S3-CAM',
              'Main controller and camera module'
            ],
            [
              'camera',
              'OV3660 camera',
              'Captures waste images for classification'
            ],
            [
              'pulse',
              'HC-SR04 sensor 1',
              'Measures paper bin fill level'
            ],
            [
              'pulse',
              'HC-SR04 sensor 2',
              'Measures plastic bin fill level'
            ],
            [
              'layers',
              'External power supply',
              'Provides suitable power where required'
            ]
          ].map(item => `
            <div class="wiring-item">
              ${glyph(item[0])}
              <div>
                <strong>${item[1]}</strong>
                <small>${item[2]}</small>
              </div>
            </div>
          `).join('')}
        </div>
      </section>

      <section class="card panel">
        ${panelHead(
          'Important wiring reminders',
          'Check before powering the board'
        )}

        <ul class="check-list">
          <li>Connect component grounds to a common GND.</li>
          <li>Use the correct voltage for each component.</li>
          <li>
            Do not connect a 5V HC-SR04 Echo output directly to
            an ESP32 GPIO. Use a voltage divider or level shifter.
          </li>
          <li>Confirm the exact ESP32-S3-CAM pinout before wiring.</li>
          <li>Avoid GPIO pins already assigned to the camera.</li>
        </ul>

        <div class="callout warning">
          ${icon('warn')}
          <span>
            Confirm the GPIO numbers against your specific
            ESP32-S3-CAM board before connecting the sensors.
          </span>
        </div>
      </section>
    </div>
  `;
}

/* =========================================
   SETUP CHECKLIST
========================================= */

const checklistItems = [
  {
    group: 'Software setup',
    items: [
      'Install Python and create the virtual environment',
      'Install the project requirements',
      'Configure the Supabase PostgreSQL database',
      'Start the SmartWaste backend',
      'Open the dashboard in a browser'
    ]
  },
  {
    group: 'ESP32 setup',
    items: [
      'Install PlatformIO',
      'Configure Wi-Fi and server address',
      'Configure device ID and authentication token',
      'Connect the ESP32-S3-CAM using USB',
      'Build and upload the firmware'
    ]
  },
  {
    group: 'Hardware testing',
    items: [
      'Test camera image capture',
      'Test paper bin ultrasonic sensor',
      'Test plastic bin ultrasonic sensor',
      'Verify both bin distance readings',
      'Verify sensor power and wiring'
    ]
  },
  {
    group: 'System integration',
    items: [
      'Verify ESP32 connection to the backend',
      'Verify telemetry updates',
      'Test paper and plastic classification',
      'Test bin capacity alerts',
      'Verify classification records in the database'
    ]
  }
];

function checklistPage() {
  const total = checklistItems.reduce(
    (sum, group) => sum + group.items.length,
    0
  );

  const done = Object.values(checks).filter(Boolean).length;
  const progress = Math.round(done / total * 100);

  return heading(
    'Implementation guide',
    'Setup checklist',
    'Track your progress while configuring SmartWaste.',
    button('Reset checklist', 'check', 'id="reset-checks"')
  ) +

  `
    <section class="card panel">
      ${panelHead(
        'Project readiness',
        done + ' of ' + total + ' tasks completed',
        pill(progress + '% complete', 'mint')
      )}

      <div class="bar">
        <span style="width:${progress}%"></span>
      </div>
    </section>

    <div class="checklist-groups">
      ${checklistItems.map((group, index) => `
        <section class="card panel">
          ${panelHead(group.group, 'Step ' + (index + 1))}

          <div class="check-list">
            ${group.items.map((item, i) => {
              const id = 'check-' + index + '-' + i;

              return `
                <label class="check-row">
                  <input
                    type="checkbox"
                    data-check="${id}"
                    ${checks[id] ? 'checked' : ''}
                  >
                  <span>${h(item)}</span>
                </label>
              `;
            }).join('')}
          </div>
        </section>
      `).join('')}
    </div>
  `;
}

/* =========================================
   DEVICE SETTINGS
========================================= */

function settingsPage() {
  return heading(
    'Configuration',
    'Device settings',
    'Configure the backend connection and dashboard preferences.'
  ) +

  `
    <section class="card panel">
      ${panelHead(
        'Connection mode',
        'Choose simulated data or your live Python backend'
      )}

      <label class="field">
        <span>Data source</span>
        <select id="source" class="select">
          <option value="demo" ${settings.source === 'demo' ? 'selected' : ''}>
            Demo simulation
          </option>
          <option value="live" ${settings.source === 'live' ? 'selected' : ''}>
            Live ESP32 backend
          </option>
        </select>
      </label>

      <label class="field">
        <span>Backend base URL</span>
        <input
          id="base"
          class="input"
          type="url"
          placeholder="https://your-backend-url"
          value="${h(settings.base)}"
        >
        <small>
          Enter your deployed backend URL, or your laptop's LAN IP
          and port 8000 for local testing. Leave blank when the
          dashboard and backend use the same origin.
        </small>
      </label>

      <label class="field">
        <span>Device display name</span>
        <input
          id="device-name"
          class="input"
          value="${h(settings.name)}"
        >
      </label>

      <label class="field">
        <span>Telemetry refresh interval (seconds)</span>
        <input
          id="interval"
          class="input"
          type="number"
          min="1"
          max="60"
          value="${settings.interval}"
        >
        <small>
          This refreshes dashboard readings. It does not trigger
          automatic camera capture.
        </small>
      </label>
    </section>

    <section class="card panel">
      ${panelHead(
        'Bin and classification settings',
        'Dashboard display thresholds'
      )}

      <label class="field">
        <span>Bin full alert threshold: ${settings.full}%</span>
        <input
          id="full"
          type="range"
          min="50"
          max="100"
          step="5"
          value="${settings.full}"
        >
      </label>

      <label class="field">
        <span>Minimum confidence display: ${settings.minConfidence}%</span>
        <input
          id="confidence"
          type="range"
          min="0"
          max="100"
          step="5"
          value="${settings.minConfidence}"
        >
      </label>

      <div class="actions">
        ${button('Save settings', 'check', 'id="save-settings"', true)}
        ${button('Restore defaults', 'check', 'id="reset-settings"')}
      </div>
    </section>

    <div class="callout">
      ${icon('info')}
      <span>
        These settings control dashboard display preferences.
        Camera capture is triggered only when you press Capture Image.
      </span>
    </div>
  `;
}

/* =========================================
   CONNECTION TEST PAGE
========================================= */

function connectionPage() {
  return heading(
    'Developer tools',
    'Connection test',
    'Check whether the dashboard can reach your Python backend.'
  ) +

  `
    <section class="card panel">
      ${panelHead(
        'Backend diagnostics',
        'Test the health and telemetry endpoints'
      )}

      <label class="field">
        <span>Backend URL</span>
        <input
          id="test-base"
          class="input"
          value="${h(settings.base)}"
          placeholder="https://your-backend-url"
        >
      </label>

      <div class="actions">
        ${button('Test health', 'pulse', 'data-test="health"', true)}
        ${button('Test telemetry', 'layers', 'data-test="telemetry"')}
      </div>

      <pre class="test-output" id="test-output">${h(testOutput)}</pre>
    </section>

    <section class="card panel">
      ${panelHead(
        'Connection guide',
        'Troubleshooting checklist'
      )}

      <ol class="check-list numbered">
        <li>Confirm the Python backend is running.</li>
        <li>Confirm the ESP32 and laptop have network access.</li>
        <li>Use the correct laptop IPv4 address for local testing.</li>
        <li>Allow Python through Windows Firewall if testing locally.</li>
        <li>Open the health endpoint to check connectivity.</li>
      </ol>
    </section>
  `;
}

/* =========================================
   RENDER AND NAVIGATION
========================================= */

function render() {
  const pages = {
    overview,
    activity: activityPage,
    notifications: notificationsPage,
    wiring: wiringPage,
    checklist: checklistPage,
    settings: settingsPage,
    connection: connectionPage
  };

  const current = pages[page] || overview;

  $('#content').innerHTML = current();

  document.querySelectorAll('[data-page]').forEach(node => {
    node.classList.toggle('active', node.dataset.page === page);
  });

  $('#crumb').textContent = ({
    overview: 'Overview',
    activity: 'Classification Activity',
    notifications: 'Notifications',
    wiring: 'Wiring & Pins',
    checklist: 'Setup Checklist',
    settings: 'Device Settings',
    connection: 'Connection Test'
  })[page] || 'Overview';

  $('#connection').textContent =
    settings.source === 'demo' ? 'Demo mode' : liveStatus;

  $('#connection').className = 'status ' + (
    settings.source === 'demo'
      ? 'demo'
      : liveStatus === 'Online'
        ? 'online'
        : 'offline'
  );

  $('#side-device').textContent = settings.name;
}

function navigate() {
  const requested = location.hash.replace('#', '');

  const allowed = [
    'overview',
    'activity',
    'notifications',
    'wiring',
    'checklist',
    'settings',
    'connection'
  ];

  page = allowed.includes(requested) ? requested : 'overview';

  render();
}

/* =========================================
   DEMO SIMULATION
========================================= */

function simulateItem() {
  const label = demoStep++ % 2 === 0 ? 'paper' : 'plastic';
  const now = new Date().toISOString();

  demo.classification = {
    label,
    confidence: 0.91 + Math.random() * 0.08,
    at: now
  };

  demo.counts[label]++;

  demo.activity.unshift({
    label,
    confidence: demo.classification.confidence,
    status: 'Classified',
    at: now
  });

  demo.activity = demo.activity.slice(0, 30);
  demo.updated_at = now;

  if (demo.counts[label] % 5 === 0) {
    demo.notifications.unshift({
      id: 'sim-' + Date.now(),
      severity: 'info',
      title: material(label) + ' item classified',
      detail: 'A simulated ' + label + ' item was classified.',
      at: now
    });
  }

  if (running) render();

  toast('Simulated ' + label + ' classification.');
}

/* =========================================
   BACKEND REQUEST
========================================= */

async function request(path, options = {}) {
  const base = validUrl(settings.base);

  const response = await fetch(base + path, {
    ...options,
    headers: {
      ...(options.headers || {})
    }
  });

  const body = await response.text();

  let result;

  try {
    result = body ? JSON.parse(body) : {};
  } catch {
    result = { message: body };
  }

  if (!response.ok) {
    throw Error(
      result.error ||
      result.message ||
      'HTTP ' + response.status
    );
  }

  return result;
}

/* =========================================
   LIVE TELEMETRY REFRESH
========================================= */

async function refreshLive() {
  if (settings.source !== 'live') return;

  try {
    await request('/api/health');

    const telemetry = await request('/api/telemetry');

    live = telemetry.telemetry ||
      telemetry.data ||
      telemetry;

    liveStatus = 'Online';
    liveError = '';
  } catch (error) {
    liveStatus = 'Offline';
    liveError = error.message;
  }

  if (
    page === 'overview' ||
    page === 'activity' ||
    page === 'notifications'
  ) {
    render();
  } else {
    $('#connection').textContent = liveStatus;
    $('#connection').className =
      'status ' + (liveStatus === 'Online' ? 'online' : 'offline');
  }
}

/* =========================================
   MANUAL CAMERA CAPTURE
========================================= */

async function requestCapture() {
  if (settings.source !== 'live') {
    toast('Switch to Live ESP32 backend mode first.');
    return;
  }

  if (captureBusy) return;

  captureBusy = true;
  render();

  try {
    await request('/api/control/capture', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });

    toast('Capture requested. Waiting for ESP32...');

    setTimeout(() => {
      refreshLive();
    }, 4000);

  } catch (error) {
    toast('Capture request failed: ' + error.message);

  } finally {
    captureBusy = false;
    render();
  }
}

/* =========================================
   POLLING SCHEDULE
========================================= */

function schedule() {
  clearInterval(timer);

  if (settings.source === 'demo') {
    timer = setInterval(() => {
      if (!running) return;

      demo.updated_at = new Date().toISOString();

      if (Math.random() > 0.65) {
        simulateItem();
      } else {
        render();
      }
    }, 4000);

  } else {
    refreshLive();

    timer = setInterval(
      refreshLive,
      Math.max(1, Number(settings.interval) || 3) * 1000
    );
  }
}

/* =========================================
   CONNECTION TEST
========================================= */

async function runTest(type) {
  if (testBusy) return;

  testBusy = true;

  const output = $('#test-output');

  if (output) {
    output.textContent = 'Sending request...';
  }

  const originalBase = settings.base;

  try {
    const testBase = $('#test-base')?.value.trim() || '';

    settings.base = testBase;

    let result;

    if (type === 'health') {
      result = await request('/api/health');
    } else {
      result = await request('/api/telemetry');
    }

    testOutput = JSON.stringify(result, null, 2);
    toast('Connection test successful.');

  } catch (error) {
    testOutput = 'Connection test failed:\n' + error.message;
    toast('Connection test failed.');

  } finally {
    settings.base = originalBase;
    testBusy = false;

    if (page === 'connection') {
      render();
    }
  }
}

/* =========================================
   SAVE AND RESET SETTINGS
========================================= */

function saveSettings() {
  const source = $('#source').value;
  const base = $('#base').value.trim();

  try {
    if (source === 'live') {
      validUrl(base);
    }

    const next = {
      ...settings,
      source,
      base,
      name: $('#device-name').value.trim() || defaults.name,
      interval: Math.max(
        1,
        Math.min(60, Number($('#interval').value) || 3)
      ),
      full: Math.max(
        50,
        Math.min(100, Number($('#full').value) || 80)
      ),
      minConfidence: Math.max(
        0,
        Math.min(100, Number($('#confidence').value) || 75)
      )
    };

    settings = next;
    write('settings', settings);

    live = null;
    liveError = '';

    schedule();
    render();

    toast('Settings saved successfully.');

  } catch (error) {
    toast(error.message);
  }
}

function resetSettings() {
  if (!confirm('Restore all device settings to their defaults?')) {
    return;
  }

  settings = { ...defaults };

  write('settings', settings);

  schedule();
  render();

  toast('Settings restored.');
}

function resetChecks() {
  if (!confirm('Reset all checklist progress?')) {
    return;
  }

  checks = {};
  write('checks', checks);

  render();
  toast('Checklist reset.');
}

/* =========================================
   MAIN DASHBOARD EVENT HANDLING
========================================= */

document.addEventListener('click', event => {
  const nav = event.target.closest('[data-page]');

  if (nav) {
    location.hash = nav.dataset.page;
    return;
  }

  const capture = event.target.closest('[data-capture]');

  if (capture) {
    requestCapture();
    return;
  }

  const dismiss = event.target.closest('[data-dismiss]');

  if (dismiss) {
    dismissed.add(
      settings.source + ':' + dismiss.dataset.dismiss
    );

    render();
    return;
  }

  const test = event.target.closest('[data-test]');

  if (test) {
    runTest(test.dataset.test);
    return;
  }

  if (event.target.closest('#toggle')) {
    running = !running;
    render();
    return;
  }

  if (event.target.closest('#simulate')) {
    simulateItem();
    return;
  }

  if (event.target.closest('#refresh')) {
    refreshLive();
    return;
  }

  if (event.target.closest('#save-settings')) {
    saveSettings();
    return;
  }

  if (event.target.closest('#reset-settings')) {
    resetSettings();
    return;
  }

  if (event.target.closest('#reset-checks')) {
    resetChecks();
    return;
  }
});

document.addEventListener('change', event => {
  const target = event.target;

  if (target.id === 'activity-filter') {
    filter = target.value;
    render();
    return;
  }

  if (target.id === 'notice-filter') {
    noticeFilter = target.value;
    render();
    return;
  }

  if (target.matches('[data-check]')) {
    checks[target.dataset.check] = target.checked;
    write('checks', checks);
    render();
  }
});

/* =========================================
   BROWSER EVENTS
========================================= */

window.addEventListener('hashchange', navigate);

window.addEventListener('online', () => {
  if (settings.source === 'live') {
    refreshLive();
  }
});

window.addEventListener('offline', () => {
  if (settings.source === 'live') {
    liveStatus = 'Offline';
    liveError = 'The browser is offline.';
    render();
  }
});

/* =========================================
   INITIAL STARTUP
========================================= */

navigate();
schedule();