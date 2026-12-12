'use strict';

const paths={
  recycle:'<path d="m7 7 3-5 4 1 2 4m-4 0h4V3M19 9l3 5-2 4h-5m2-4-2 4 4 2M13 21H6l-3-4 3-5m-4 1 4-1 2 4"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list:'<path d="M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1"/>',
  bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
  cpu:'<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
  checklist:'<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2m-6 8 2 2 4-4"/>',
  settings:'<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="white"/><circle cx="15" cy="12" r="2" fill="white"/><circle cx="10" cy="18" r="2" fill="white"/>',
  terminal:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  paper:'<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
  plastic:'<path d="M10 3h4m-4 0v4l-3 4v7a3 3 0 0 0 3 3h4a3 3 0 0 0 3-3v-7l-3-4V3m-7 10h10m-10 4h10"/>',
  layers:'<path d="m12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  pulse:'<path d="M2 12h5l3-7 4 14 3-7h5"/>',
  camera:'<rect x="3" y="7" width="14" height="11" rx="2"/><path d="m17 11 4-2v7l-4-2"/>',
  bin:'<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
  play:'<path d="m8 5 12 7-12 7z"/>',
  pause:'<path d="M9 5v14m6-14v14"/>',
  wifi:'<path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0m-9 4a4 4 0 0 1 6 0m-3 4h.01"/>',
  switch:'<path d="M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4"/>',
  warn:'<path d="M12 3 2 20h20L12 3zm0 6v5m0 3h.01"/>',
  check:'<path d="m5 12 4 4 10-10"/>'
};

const icon=(key)=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths[key]+'</svg>';

document.querySelectorAll('[data-icon]').forEach(node=>node.innerHTML=icon(node.dataset.icon));

const $=(selector)=>document.querySelector(selector);

const h=(value)=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const read=(key,fallback)=>{
  try{
    return JSON.parse(localStorage.getItem('sortcycle.'+key))??fallback;
  }catch{
    return fallback;
  }
};

const write=(key,value)=>{
  try{
    localStorage.setItem('sortcycle.'+key,JSON.stringify(value));
    return true;
  }catch{
    return false;
  }
};

const defaults={
  name:'ESP32-S3-CAM',
  source:'live',
  base:'',
  interval:3,
  full:80,
  minConfidence:75,
  paperAngle:45,
  plasticAngle:135,
  neutralAngle:90
};

let settings={...defaults,...read('settings',{}),source:'live',base:'http://10.54.187.13:8000'};
let checks=read('checks',{});
let filter='all';
let noticeFilter='all';
let running=true;
let timer;
let generation=0;
let demoStep=0;
let page;
let testBusy=false;
let toastTimer;

let testDraft={
  base:null,
  path:'/api/test/telemetry',
  body:JSON.stringify({
    device_id:'sortcycle-test',
    classification:{label:'paper',confidence:.94},
    bins:{
      paper:{fill:42,distance_cm:29},
      plastic:{fill:76,distance_cm:12}
    }
  },null,2)
};

let testOutput='No request sent yet.';

const at=(offset)=>new Date(Date.now()-offset*1000).toISOString();

const demo={
  updated_at:at(0),
  classification:{label:'paper',confidence:.967,at:at(0)},
  counts:{paper:128,plastic:96},
  bins:{
    paper:{fill:42,distance_cm:29},
    plastic:{fill:76,distance_cm:12}
  },
  components:{
    camera:'Ready',
    sensors:'Sampling',
    gate:'Standby'
  },
  activity:[
    {label:'paper',confidence:.967,status:'Sorted',at:at(0)},
    {label:'plastic',confidence:.982,status:'Sorted',at:at(26)},
    {label:'paper',confidence:.945,status:'Sorted',at:at(59)},
    {label:'plastic',confidence:.913,status:'Sorted',at:at(116)}
  ],
  notifications:[
    {
      id:'n1',
      severity:'warning',
      title:'Plastic bin nearing capacity',
      detail:'Plastic bin is at 76% in the simulation.',
      at:at(140)
    },
    {
      id:'n2',
      severity:'info',
      title:'Simulation ready',
      detail:'Camera, bin sensors and sorting gate are simulated.',
      at:at(520)
    }
  ]
};

let live=null;
let liveStatus='Waiting for backend';
let liveError='';
let dismissed=new Set();

/* Server-controlled scanning state */
let scanEnabled=null;
let scanBusy=false;
let captureBusy=false;

const data=()=>settings.source==='demo'?demo:live;

const time=(s)=>s&&Number.isFinite(Date.parse(s))
  ?new Date(s).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})
  :'â€”';

const count=(n)=>Number.isFinite(n)?n.toLocaleString():'â€”';
const percent=(n)=>Number.isFinite(n)?n+'%':'â€”';
const confidence=(n)=>Number.isFinite(n)?(n*100).toFixed(1)+'%':'â€”';

const material=(v)=>({
  paper:'Paper',
  plastic:'Plastic',
  unknown:'Unknown',
  untrained:'Model not trained'
}[v]||'Awaiting result');

const color=(v)=>({
  paper:'mint',
  plastic:'blue'
}[v]||'gray');

const kind=(v)=>['paper','plastic'].includes(v)?v:'info';

const glyph=(i,c='mint')=>'<span class="glyph '+c+'">'+icon(i)+'</span>';

const pill=(text,theme='mint',dot=false)=>
  '<span class="pill '+theme+'">'+(dot?'<b></b>':'')+h(text)+'</span>';

const button=(label,ico,attrs='',primary=false)=>
  '<button type="button" class="btn '+(primary?'primary':'')+'" '+attrs+'>'+icon(ico)+h(label)+'</button>';

const heading=(category,title,subtitle,actions='')=>
  '<div class="page-head"><div><p class="eyebrow">'+category+'</p><h1>'+title+'</h1><p class="sub">'+subtitle+'</p></div>'+
  (actions?'<div class="actions">'+actions+'</div>':'')+'</div>';

const panelHead=(title,sub='',right='')=>
  '<div class="card-head"><div><h2>'+title+'</h2>'+(sub?'<p>'+sub+'</p>':'')+'</div>'+right+'</div>';

function toast(message){
  $('#toast').textContent=message;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('#toast').textContent='',3200);
}

function validUrl(value){
  let url;

  try{
    url=new URL(value);
  }catch{
    throw Error('Enter a valid Python backend base URL.');
  }

  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);

  if(
    (url.protocol!=='https:'&&!(url.protocol==='http:'&&(local||url.origin===location.origin)))||
    url.username||
    url.password||
    url.search||
    url.hash
  ){
    throw Error('Use an HTTPS base URL or the local serverâ€™s own HTTP URL, without credentials, query or fragment.');
  }

  return url.href.replace(/\/+$/,'');
}

function imageUrl(value){
  if(!value)return '';

  try{
    const url=new URL(value,validUrl(settings.base)+'/');

    return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password
      ?url.href
      :'';
  }catch{
    return '';
  }
}

function cameraArt(label){
  return '<svg viewBox="0 0 640 286" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><radialGradient id="table"><stop stop-color="#405c4e"/><stop offset="1" stop-color="#172c24"/></radialGradient><pattern id="grid" width="28" height="28" patternUnits="userSpaceOnUse"><path d="M28 0H0v28" fill="none" stroke="#a2cbb4" stroke-opacity=".09"/></pattern><linearGradient id="paper" x2=".8" y2="1"><stop stop-color="#fffdf0"/><stop offset="1" stop-color="#c5cfc1"/></linearGradient><linearGradient id="bottle"><stop stop-color="#437f9d"/><stop offset=".5" stop-color="#add7e2"/><stop offset="1" stop-color="#427c9d"/></linearGradient></defs><rect width="640" height="286" fill="url(#table)"/><rect width="640" height="286" fill="url(#grid)"/><path d="M47 0h33v286H47zm513 0h33v286h-33z" fill="#192f26" opacity=".68"/><path d="M80 0v286M560 0v286" stroke="#82aa93" opacity=".23"/><ellipse cx="322" cy="211" rx="107" ry="18" fill="#10241b" opacity=".45"/>'+(label==='plastic'?'<g transform="rotate(-24 320 143)"><path d="M296 94q0-13 14-22v-15h21v15q14 9 14 22v108q0 12-12 12h-25q-12 0-12-12z" fill="url(#bottle)" stroke="#d5eafa" stroke-width="2"/><path d="M309 55v-11h23v11z" fill="#3965a0"/><path d="M298 123h45v37h-45z" fill="#e4edf1"/><path d="M305 112h30m-30 56h30m-30 12h30m-30 12h30" stroke="#e2f6ff" opacity=".7"/></g>':label==='paper'?'<g transform="rotate(-13 320 145)"><path d="M266 78l103 7 14 118-119 10-13-96z" fill="#142d24" opacity=".5" transform="translate(7 7)"/><path d="M262 75l100 1 19 120-117 14-14-101z" fill="url(#paper)" stroke="#e0e7d8"/><path d="m262 75 10 31-22 3m112-33-7 28 14 12m-105 94 18-28 16 24" fill="#a6b6a9" opacity=".55"/><path d="m281 115 63-8m-62 22 70-9m-68 23 60-7m-58 22 61-9m-59 24 45-6" stroke="#7c9388" stroke-width="2" opacity=".75"/><path d="m251 110 19 12 6 29 15 12 6 43m64-127-10 42 13 26-8 52" fill="none" stroke="#fffdf4" stroke-width="2" opacity=".7"/></g>':'')+(label==='paper'||label==='plastic'?'<path d="M218 83V59h28m149 0h28v24m0 116v24h-28m-149 0h-28v-24" fill="none" stroke="#a8f2bd" stroke-width="2.5"/><rect x="218" y="59" width="205" height="164" rx="3" fill="none" stroke="#a8f2bd" stroke-dasharray="4 5" opacity=".5"/><rect x="218" y="41" width="68" height="18" rx="3" fill="#a8f2bd"/><text x="226" y="54" fill="#153525" font-family="monospace" font-size="10" font-weight="700">'+label.toUpperCase()+'</text>':'')+'<path d="M320 132v23m-11-12h22" stroke="#e2f3ea" stroke-opacity=".48"/></svg>';
}

function binCard(key,bin){
  const level=bin?.fill;
  const warn=Number.isFinite(level)&&level>=settings.full;
  const near=Number.isFinite(level)&&level>=settings.full-10;
  const desc=warn?'Full alert':near?'Nearing full':Number.isFinite(level)?'Normal':'No reading';

  return '<article class="bin"><div class="bin-title">'+glyph('bin',color(key))+'<div><h3>'+material(key)+' bin</h3><small>HC-SR04 Â· Sensor '+(key==='paper'?'01':'02')+'</small></div><strong>'+percent(level)+'</strong></div><div class="bar '+(near?'warning':key==='plastic'?'bluebar':'')+'" '+(Number.isFinite(level)?'role="progressbar" aria-label="'+material(key)+' bin fill" aria-valuenow="'+level+'"':'aria-hidden="true')+'><span style="width:'+(level??0)+'%"></span></div><div class="bin-bottom"><span>'+desc+'</span><span>'+(Number.isFinite(bin?.distance_cm)?bin.distance_cm+' cm to surface':'Distance unavailable')+'</span></div></article>';
}

function activityRows(items,empty='No sorting events yet.'){
  return items.length
    ?items.map(e=>'<div class="event">'+glyph(kind(e.label),color(e.label))+'<div><strong>'+material(e.label)+'</strong><small>'+h(e.status)+' Â· '+confidence(e.confidence)+' confidence</small></div><time>'+time(e.at)+'</time></div>').join('')
    :'<p class="empty-state">'+empty+'</p>';
}

const notices=()=> (data()?.notifications??[]).filter(n=>!dismissed.has(settings.source+':'+n.id));

function noticeRows(items,allowDismiss=false){
  return items.length
    ?items.map((n)=>'<div class="event">'+glyph(n.severity==='warning'?'warn':'info',n.severity==='warning'?'amber':'mint')+'<div><strong>'+h(n.title)+'</strong><small>'+h(n.detail)+'</small></div><time>'+time(n.at)+'</time>'+(allowDismiss?'<button class="btn" type="button" data-dismiss="'+h(n.id)+'">Dismiss</button>':'')+'</div>').join('')
    :'<p class="empty-state">No notification events to show.</p>';
}

/* Dashboard overview with Start and Stop scanning controls */
function overview(){
  const d=data();
  const c=d?.classification;
  const pic=imageUrl(c?.image_url);
  const isDemo=settings.source==='demo';

  const state=isDemo
    ?(running?'Simulated':'Paused')
    :liveStatus;

  const scanState=isDemo
    ?(running?'Simulation running':'Simulation paused')
    :scanEnabled===true
      ?'Automatic scanning ON'
      :scanEnabled===false
        ?'Automatic scanning OFF'
        :'Checking scanning status';

  const sum=d?d.counts.paper+d.counts.plastic:null;

  const mode=isDemo
    ?'Simulated feed. Use Device settings to connect your Python backend.'
    :(liveError||'Live mode polls your Python backend for the latest device telemetry.');

  const scanControls=isDemo
    ?button(running?'Pause simulation':'Resume simulation',running?'pause':'play','id="toggle"')+
      button('Simulate item','play','id="simulate"',true)
    :button(captureBusy?'Requesting...':'Capture Image','camera','data-capture'+(captureBusy?' disabled':'') ,true)+
      button('Refresh now','pulse','id="refresh"');

  return heading(
    'Monitoring workspace',
    'System overview',
    'Camera classifications, bin capacity and sorting events in one place.',
    scanControls
  )+

  '<div class="banner '+(!isDemo&&liveError?'warn':'')+'">'+
    icon('info')+
    '<span>'+h(mode)+' Â· <strong>'+h(scanState)+'</strong></span>'+
    '<a href="#settings">Device settings '+icon('arrow')+'</a>'+
  '</div>'+

  '<section class="metrics" aria-label="Key metrics">'+
    metric('Total sorted',count(sum),'Paper and plastic combined','layers','mint')+
    metric('Paper items',count(d?.counts.paper),'Routed to paper bin','paper','mint')+
    metric('Plastic items',count(d?.counts.plastic),'Routed to plastic bin','plastic','blue')+
    metric('System status',state,d?'Updated '+time(d.updated_at):'Awaiting telemetry','pulse',!isDemo&&liveStatus!=='Online'?'amber':'mint')+
  '</section>'+

  '<div class="dashboard-grid"><div class="stack">'+
    '<section class="card panel">'+
      panelHead('Camera classification','ESP32-S3-CAM Â· Latest classified frame',pill(isDemo?'SIMULATED':pic?'LATEST FRAME':'TELEMETRY',isDemo?'mint':'gray',true))+
      '<div class="camera">'+
        '<span class="camera-label">'+(isDemo?'SIM CAM 01':'CAM 01')+'</span>'+
        (isDemo
          ?cameraArt(c?.label)
          :pic
            ?'<img src="'+h(pic)+'" alt="Latest frame from the ESP32 camera" referrerpolicy="no-referrer"><span class="empty" id="frame-error" hidden>Camera image unavailable</span>'
            :'<span class="empty">'+icon('camera')+'<br>No image supplied by the backend</span>'
        )+
        '<span class="camera-time">'+time(c?.at)+'</span>'+
      '</div>'+
      '<div class="classification">'+glyph(kind(c?.label),color(c?.label))+
        '<div><small>Detected material</small><strong>'+material(c?.label)+'</strong></div>'+
        '<div class="confidence"><small>Model confidence</small><strong>'+confidence(c?.confidence)+'</strong></div>'+
      '</div>'+
    '</section>'+

    '<section class="card panel">'+
      panelHead('Recent sorting activity','Latest reported sorting outcomes','<a class="more" href="#activity">View activity '+icon('arrow')+'</a>')+
      activityRows((d?.activity??[]).slice(0,3))+
    '</section>'+
  '</div>'+

  '<div class="stack">'+
    '<section class="card panel">'+
      panelHead('Bin fill levels','Ultrasonic distance readings',pill('Alert at '+settings.full+'%','gray'))+
      binCard('paper',d?.bins.paper)+
      binCard('plastic',d?.bins.plastic)+
    '</section>'+

    '<section class="card panel">'+
      panelHead('Device status','Camera, sensors and sorting gate')+
      '<div class="component-list">'+
        [['camera','ESP32-S3-CAM','camera'],['pulse','Ultrasonic sensors','sensors'],['switch','Servo sorting gate','gate']].map(([i,label,key])=>
          '<div class="component"><span>'+icon(i)+label+'</span>'+pill(d?.components?.[key]||'Unknown',!isDemo?'gray':'mint',true)+'</div>'
        ).join('')+
      '</div>'+
    '</section>'+

    '<section class="card panel">'+
      panelHead('Notifications','Capacity alerts and device events','<a class="more" href="#notifications">View all '+icon('arrow')+'</a>')+
      noticeRows(notices().slice(0,2))+
    '</section>'+
  '</div></div>';
}

function metric(title,value,sub,ico,theme='mint'){
  return '<article class="metric">'+
    '<div class="metric-top"><span>'+title+'</span>'+glyph(ico,theme)+'</div>'+
    '<strong>'+value+'</strong>'+
    '<small>'+sub+'</small>'+
  '</article>';
}

function activityPage(){
  const d=data();
  const items=d?.activity??[];

  const filtered=items.filter(e=>
    filter==='all'||e.label===filter
  );

  return heading(
    'System records',
    'Sorting activity',
    'Review the materials classified and reported by SortCycle.',
    button('Refresh','pulse','id="refresh"')
  )+

  '<section class="card panel">'+
    panelHead(
      'Classification history',
      filtered.length+' records displayed',
      '<select id="activity-filter" class="select"><option value="all" '+(filter==='all'?'selected':'')+'>All materials</option><option value="paper" '+(filter==='paper'?'selected':'')+'>Paper</option><option value="plastic" '+(filter==='plastic'?'selected':'')+'>Plastic</option></select>'
    )+

    (filtered.length
      ?'<div class="table-wrap"><table><thead><tr><th>Material</th><th>Confidence</th><th>Status</th><th>Time</th></tr></thead><tbody>'+
        filtered.map(e=>
          '<tr><td><span class="table-material">'+glyph(kind(e.label),color(e.label))+material(e.label)+'</span></td>'+
          '<td>'+confidence(e.confidence)+'</td>'+
          '<td>'+pill(e.status||'Reported','mint')+'</td>'+
          '<td>'+time(e.at)+'</td></tr>'
        ).join('')+
        '</tbody></table></div>'
      :'<p class="empty-state">No matching sorting records.</p>'
    )+
  '</section>';
}

function notificationsPage(){
  const items=notices();

  const filtered=items.filter(n=>
    noticeFilter==='all'||n.severity===noticeFilter
  );

  return heading(
    'System messages',
    'Notifications',
    'Monitor bin capacity warnings and device events.',
    button('Refresh','pulse','id="refresh"')
  )+

  '<section class="card panel">'+
    panelHead(
      'Notification center',
      filtered.length+' active notifications',
      '<select id="notice-filter" class="select">'+
        '<option value="all" '+(noticeFilter==='all'?'selected':'')+'>All messages</option>'+
        '<option value="warning" '+(noticeFilter==='warning'?'selected':'')+'>Warnings</option>'+
        '<option value="info" '+(noticeFilter==='info'?'selected':'')+'>Information</option>'+
      '</select>'
    )+
    '<div class="notice-list">'+noticeRows(filtered,true)+'</div>'+
  '</section>';
}

function wiringPage(){
  return heading(
    'Hardware reference',
    'Wiring & pins',
    'Reference connections for the ESP32-S3-CAM and sorting components.'
  )+

  '<div class="dashboard-grid">'+
    '<section class="card panel">'+
      panelHead('System components','Main hardware used in SortCycle')+
      '<div class="wiring-list">'+
        [
          ['cpu','ESP32-S3-CAM','Main controller and camera module'],
          ['camera','OV3660 camera','Captures waste images for classification'],
          ['pulse','HC-SR04 sensor 1','Measures paper bin fill level'],
          ['pulse','HC-SR04 sensor 2','Measures plastic bin fill level'],
          ['switch','Servo motor','Moves the sorting gate'],
          ['layers','External 5V supply','Provides regulated power where required']
        ].map(item=>
          '<div class="wiring-item">'+glyph(item[0])+'<div><strong>'+item[1]+'</strong><small>'+item[2]+'</small></div></div>'
        ).join('')+
      '</div>'+
    '</section>'+

    '<section class="card panel">'+
      panelHead('Important wiring reminders','Check before powering the board')+
      '<ul class="check-list">'+
        '<li>Connect all component grounds to a common GND.</li>'+
        '<li>Use the correct voltage for each component.</li>'+
        '<li>Do not connect a 5V sensor echo output directly to an ESP32 GPIO without appropriate level shifting or voltage division.</li>'+
        '<li>Use a suitable external power supply for the servo motor.</li>'+
        '<li>Confirm the exact ESP32-S3-CAM pinout before wiring.</li>'+
        '<li>Avoid GPIO pins already assigned to the camera or onboard hardware.</li>'+
      '</ul>'+
      '<div class="callout warning">'+icon('warn')+'<span>Do not assume the GPIO numbers shown in example diagrams match your specific ESP32-S3-CAM board.</span></div>'+
    '</section>'+
  '</div>';
}

const checklistItems=[
  {
    group:'Software setup',
    items:[
      'Install Python and create the virtual environment',
      'Install the project requirements',
      'Configure the MySQL database',
      'Start the SortCycle backend',
      'Open the dashboard in a browser'
    ]
  },
  {
    group:'ESP32 setup',
    items:[
      'Install PlatformIO',
      'Configure Wi-Fi and server address',
      'Configure device ID and authentication token',
      'Connect the ESP32-S3-CAM using USB',
      'Build and upload the firmware'
    ]
  },
  {
    group:'Hardware testing',
    items:[
      'Test camera image capture',
      'Test paper bin ultrasonic sensor',
      'Test plastic bin ultrasonic sensor',
      'Test servo sorting gate',
      'Verify the external power supply'
    ]
  },
  {
    group:'System integration',
    items:[
      'Verify ESP32 connection to the backend',
      'Verify telemetry updates',
      'Test paper and plastic classification',
      'Test bin capacity alerts',
      'Verify records in the database'
    ]
  }
];

function checklistPage(){
  const total=checklistItems.reduce((sum,g)=>sum+g.items.length,0);
  const done=Object.values(checks).filter(Boolean).length;
  const progress=Math.round(done/total*100);

  return heading(
    'Implementation guide',
    'Setup checklist',
    'Track your progress while configuring the SortCycle system.',
    button('Reset checklist','switch','id="reset-checks"')
  )+

  '<section class="card panel">'+
    panelHead(
      'Project readiness',
      done+' of '+total+' tasks completed',
      pill(progress+'% complete','mint')
    )+
    '<div class="bar"><span style="width:'+progress+'%"></span></div>'+
  '</section>'+

  '<div class="checklist-groups">'+
    checklistItems.map((group,index)=>
      '<section class="card panel">'+
        panelHead(group.group,'Step '+(index+1))+
        '<div class="check-list">'+
          group.items.map((item,i)=>{
            const id='check-'+index+'-'+i;
            return '<label class="check-row"><input type="checkbox" data-check="'+id+'" '+(checks[id]?'checked':'')+'><span>'+h(item)+'</span></label>';
          }).join('')+
        '</div>'+
      '</section>'
    ).join('')+
  '</div>';
}

function settingsPage(){
  return heading(
    'Configuration',
    'Device settings',
    'Configure the backend connection and dashboard preferences.'
  )+

  '<section class="card panel">'+
    panelHead('Connection mode','Choose simulated data or your live Python backend')+
    '<label class="field"><span>Data source</span>'+
      '<select id="source" class="select">'+
        '<option value="demo" '+(settings.source==='demo'?'selected':'')+'>Demo simulation</option>'+
        '<option value="live" '+(settings.source==='live'?'selected':'')+'>Live ESP32 backend</option>'+
      '</select>'+
    '</label>'+

    '<label class="field"><span>Backend base URL</span>'+
      '<input id="base" class="input" type="url" placeholder="http://192.168.7.119:8000" value="'+h(settings.base)+'">'+
      '<small>Use the current laptop IP address and port 8000 when connecting through your hotspot.</small>'+
    '</label>'+

    '<label class="field"><span>Device display name</span>'+
      '<input id="device-name" class="input" value="'+h(settings.name)+'">'+
    '</label>'+

    '<label class="field"><span>Polling interval (seconds)</span>'+
      '<input id="interval" class="input" type="number" min="1" max="60" value="'+settings.interval+'">'+
    '</label>'+
  '</section>'+

  '<section class="card panel">'+
    panelHead('Bin and classification settings','Dashboard alert thresholds')+

    '<label class="field"><span>Bin full alert threshold: '+settings.full+'%</span>'+
      '<input id="full" type="range" min="50" max="100" step="5" value="'+settings.full+'">'+
    '</label>'+

    '<label class="field"><span>Minimum confidence display: '+settings.minConfidence+'%</span>'+
      '<input id="confidence" type="range" min="0" max="100" step="5" value="'+settings.minConfidence+'">'+
    '</label>'+

    '<label class="field"><span>Paper servo angle</span>'+
      '<input id="paper-angle" class="input" type="number" min="0" max="180" value="'+settings.paperAngle+'">'+
    '</label>'+

    '<label class="field"><span>Plastic servo angle</span>'+
      '<input id="plastic-angle" class="input" type="number" min="0" max="180" value="'+settings.plasticAngle+'">'+
    '</label>'+

    '<label class="field"><span>Neutral servo angle</span>'+
      '<input id="neutral-angle" class="input" type="number" min="0" max="180" value="'+settings.neutralAngle+'">'+
    '</label>'+

    '<div class="actions">'+
      button('Save settings','check','id="save-settings"',true)+
      button('Restore defaults','switch','id="reset-settings"')+
    '</div>'+
  '</section>'+

  '<div class="callout">'+icon('info')+'<span>These settings configure the dashboard display. Servo angles only take effect on hardware if your firmware reads and applies them.</span></div>';
}

function connectionPage(){
  return heading(
    'Developer tools',
    'Connection test',
    'Check whether the dashboard can reach your Python backend.'
  )+

  '<section class="card panel">'+
    panelHead('Backend diagnostics','Test the health and telemetry endpoints')+
    '<label class="field"><span>Backend URL</span>'+
      '<input id="test-base" class="input" value="'+h(settings.base)+'" placeholder="http://192.168.7.119:8000">'+
    '</label>'+

    '<div class="actions">'+
      button('Test health','pulse','data-test="health"',true)+
      button('Test telemetry','layers','data-test="telemetry"')+
    '</div>'+

    '<pre class="test-output" id="test-output">'+h(testOutput)+'</pre>'+
  '</section>'+

  '<section class="card panel">'+
    panelHead('Connection guide','Troubleshooting checklist')+
    '<ol class="check-list numbered">'+
      '<li>Confirm the Python backend is running on port 8000.</li>'+
      '<li>Confirm the laptop and ESP32 are connected to the same hotspot or Wi-Fi network.</li>'+
      '<li>Use the laptop IPv4 address in the backend URL.</li>'+
      '<li>Allow Python through Windows Firewall on private networks.</li>'+
      '<li>Open the health endpoint from the browser to check connectivity.</li>'+
    '</ol>'+
  '</section>';
}

function render(){
  const pages={
    overview,
    activity:activityPage,
    notifications:notificationsPage,
    wiring:wiringPage,
    checklist:checklistPage,
    settings:settingsPage,
    connection:connectionPage
  };

  const current=pages[page]||overview;

  $('#content').innerHTML=current();

  document.querySelectorAll('[data-page]').forEach(node=>{
    node.classList.toggle('active',node.dataset.page===page);
  });

  $('#crumb').textContent=({
    overview:'Overview',
    activity:'Sorting Activity',
    notifications:'Notifications',
    wiring:'Wiring & Pins',
    checklist:'Setup Checklist',
    settings:'Device Settings',
    connection:'Connection Test'
  })[page]||'Overview';

  $('#connection').textContent=settings.source==='demo'
    ?'Demo mode'
    :liveStatus;

  $('#connection').className='status '+(
    settings.source==='demo'
      ?'demo'
      :liveStatus==='Online'
        ?'online'
        :'offline'
  );

  $('#side-device').textContent=settings.name;
}

function navigate(){
  const requested=location.hash.replace('#','');
  const allowed=[
    'overview',
    'activity',
    'notifications',
    'wiring',
    'checklist',
    'settings',
    'connection'
  ];

  page=allowed.includes(requested)?requested:'overview';

  render();
}

function simulateItem(){
  const label=demoStep++%2===0?'paper':'plastic';
  const now=new Date().toISOString();

  demo.classification={
    label,
    confidence:.91+Math.random()*.08,
    at:now
  };

  demo.counts[label]++;

  demo.activity.unshift({
    label,
    confidence:demo.classification.confidence,
    status:'Sorted',
    at:now
  });

  demo.activity=demo.activity.slice(0,30);

  demo.updated_at=now;

  if(demo.counts[label]%5===0){
    demo.notifications.unshift({
      id:'sim-'+Date.now(),
      severity:'info',
      title:material(label)+' item sorted',
      detail:'A simulated '+label+' item was classified and sorted.',
      at:now
    });
  }

  if(running){
    render();
  }

  toast('Simulated '+label+' classification.');
}

async function request(path,options={}){
  const base=validUrl(settings.base);

  const response=await fetch(base+path,{
    ...options,
    headers:{
      ...(options.headers||{})
    }
  });

  const body=await response.text();

  let result;

  try{
    result=body?JSON.parse(body):{};
  }catch{
    result={message:body};
  }

  if(!response.ok){
    throw Error(
      result.error||
      result.message||
      'HTTP '+response.status
    );
  }

  return result;
}

async function refreshLive(){
  if(settings.source!=='live')return;

  try{
    const health=await request('/api/health');

    scanEnabled=typeof health.scanning==='boolean'
      ?health.scanning
      :scanEnabled;

    const telemetry=await request('/api/telemetry');

    live=telemetry.telemetry||telemetry.data||telemetry;

    liveStatus='Online';
    liveError='';
  }catch(error){
    liveStatus='Offline';
    liveError=error.message;
  }

  if(page==='overview'||page==='activity'||page==='notifications'){
    render();
  }else{
    $('#connection').textContent=liveStatus;
    $('#connection').className='status offline';
  }
}

async function requestCapture(){
  if(settings.source!=='live'){
    toast('Switch to Live ESP32 backend mode first.');
    return;
  }

  if(captureBusy)return;

  captureBusy=true;
  render();

  try{
    await request('/api/control/capture',{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'Origin':location.origin
      },
      body:JSON.stringify({})
    });

    toast('Capture requested. Waiting for ESP32...');
    setTimeout(()=>refreshLive(),4000);
  }catch(error){
    toast('Capture request failed: '+error.message);
  }finally{
    captureBusy=false;
    render();
  }
}

async function toggleScanning(enabled){
  if(settings.source!=='live'){
    toast('Switch to Live ESP32 backend mode first.');
    return;
  }

  if(scanBusy)return;

  scanBusy=true;
  render();

  try{
    const result=await request('/api/control/scanning',{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'Origin':location.origin
      },
      body:JSON.stringify({enabled})
    });

    scanEnabled=typeof result.scanning==='boolean'
      ?result.scanning
      :enabled;

    toast(scanEnabled?'Automatic scanning started.':'Automatic scanning stopped.');
  }catch(error){
    toast('Scanning control failed: '+error.message);
  }finally{
    scanBusy=false;
    await refreshLive();
    render();
  }
}

function schedule(){
  clearInterval(timer);

  if(settings.source==='demo'){
    timer=setInterval(()=>{
      if(!running)return;

      demo.updated_at=new Date().toISOString();

      if(Math.random()>.65){
        simulateItem();
      }else{
        render();
      }
    },4000);
  }else{
    refreshLive();

    timer=setInterval(
      refreshLive,
      Math.max(1,Number(settings.interval)||3)*1000
    );
  }
}

async function runTest(type){
  if(testBusy)return;

  testBusy=true;

  const output=$('#test-output');

  if(output)output.textContent='Sending request...';

  try{
    const oldBase=settings.base;

    if($('#test-base')?.value.trim()){
      settings.base=$('#test-base').value.trim();
    }

    let result;

    if(type==='health'){
      result=await request('/api/health');
    }else{
      result=await request('/api/telemetry');
    }

    testOutput=JSON.stringify(result,null,2);
    toast('Connection test successful.');
  }catch(error){
    testOutput='Connection test failed:\n'+error.message;
    toast('Connection test failed.');
  }finally{
    settings.base=$('#test-base')?.value.trim()||settings.base;
    testBusy=false;

    if(page==='connection'){
      render();
    }
  }
}

function saveSettings(){
  const source=$('#source').value;
  const base=$('#base').value.trim();

  try{
    if(source==='live'){
      validUrl(base);
    }

    const next={
      ...settings,
      source,
      base,
      name:$('#device-name').value.trim()||defaults.name,
      interval:Math.max(1,Math.min(60,Number($('#interval').value)||3)),
      full:Math.max(50,Math.min(100,Number($('#full').value)||80)),
      minConfidence:Math.max(0,Math.min(100,Number($('#confidence').value)||75)),
      paperAngle:Math.max(0,Math.min(180,Number($('#paper-angle').value)||0)),
      plasticAngle:Math.max(0,Math.min(180,Number($('#plastic-angle').value)||0)),
      neutralAngle:Math.max(0,Math.min(180,Number($('#neutral-angle').value)||0))
    };

    settings=next;
    write('settings',settings);

    scanEnabled=null;
    live=null;
    liveError='';

    schedule();
    render();

    toast('Settings saved successfully.');
  }catch(error){
    toast(error.message);
  }
}

function resetSettings(){
  if(!confirm('Restore all device settings to their defaults?'))return;

  settings={...defaults};
  write('settings',settings);

  scanEnabled=null;

  schedule();
  render();

  toast('Settings restored.');
}

function resetChecks(){
  if(!confirm('Reset all checklist progress?'))return;

  checks={};
  write('checks',checks);

  render();
  toast('Checklist reset.');
}

/* Main dashboard event handling */
document.addEventListener('click',event=>{
  const nav=event.target.closest('[data-page]');

  if(nav){
    location.hash=nav.dataset.page;
    return;
  }

  const capture=event.target.closest('[data-capture]');

  if(capture){
    requestCapture();
    return;
  }

  const scan=event.target.closest('[data-scan]');

  if(scan){
    toggleScanning(scan.dataset.scan==='true');
    return;
  }

  const dismiss=event.target.closest('[data-dismiss]');

  if(dismiss){
    dismissed.add(settings.source+':'+dismiss.dataset.dismiss);
    render();
    return;
  }

  const test=event.target.closest('[data-test]');

  if(test){
    runTest(test.dataset.test);
    return;
  }

  if(event.target.closest('#toggle')){
    running=!running;
    render();
    return;
  }

  if(event.target.closest('#simulate')){
    simulateItem();
    return;
  }

  if(event.target.closest('#refresh')){
    refreshLive();
    return;
  }

  if(event.target.closest('#save-settings')){
    saveSettings();
    return;
  }

  if(event.target.closest('#reset-settings')){
    resetSettings();
    return;
  }

  if(event.target.closest('#reset-checks')){
    resetChecks();
    return;
  }
});

document.addEventListener('change',event=>{
  const target=event.target;

  if(target.id==='activity-filter'){
    filter=target.value;
    render();
    return;
  }

  if(target.id==='notice-filter'){
    noticeFilter=target.value;
    render();
    return;
  }

  if(target.matches('[data-check]')){
    checks[target.dataset.check]=target.checked;
    write('checks',checks);
    render();
  }
});

window.addEventListener('hashchange',navigate);

window.addEventListener('online',()=>{
  if(settings.source==='live'){
    refreshLive();
  }
});

window.addEventListener('offline',()=>{
  if(settings.source==='live'){
    liveStatus='Offline';
    liveError='The browser is offline.';
    render();
  }
});

/* Initial dashboard startup */
navigate();
schedule();
