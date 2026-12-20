  const slider = document.getElementById('loadSlider');
  const stage = document.getElementById('stage');
  const statCpu = document.getElementById('statCpu');
  const statActiveTime = document.getElementById('statActiveTime');
  const statTimeBar = document.getElementById('statTimeBar');
  const statTemp = document.getElementById('statTemp');
  const statTempBar = document.getElementById('statTempBar');
  const statRam = document.getElementById('statRam');
  const statRamBar = document.getElementById('statRamBar');
  const statusLabel = document.getElementById('statusLabel');
  const captionText = document.getElementById('captionText');
  const leafNote = document.getElementById('leafNote');
  const sparkLine = document.getElementById('sparkLine');
  const dayNightToggle = document.getElementById('dayNightToggle');
  const plantShape = document.getElementById('plantShape');
  const speciesRow = document.getElementById('speciesRow');
  const statGpu = document.getElementById('statGpu');
  const statGpuBar = document.getElementById('statGpuBar');
  const statFan = document.getElementById('statFan');
  const statFanBar = document.getElementById('statFanBar');

  const captions = {
    healthy: "YOUR COMPUTER IS BREATHING EASY",
    tired: "YOUR COMPUTER COULD USE A BREAK",
    wilting: "YOUR COMPUTER NEEDS HELP"
  };
  const notes = {
    healthy: "Your plant is doing great.",
    tired: "Check your cooling.",
    wilting: "Close some heavy processes — your computer needs a rest."
  };

  // each shape is pre-mapped into the 220x230 plantSvg viewBox, sharing the
  // same pot + gradient so switching species is just an innerHTML swap
  const PLANT_SHAPES = {
    cactus: `
      <g id="cactusArm" transform="rotate(0 150 130)">
        <rect x="128" y="96" width="30" height="50" rx="15" fill="url(#stemGrad)"/>
        <rect x="112" y="126" width="46" height="16" rx="8" fill="url(#stemGrad)"/>
      </g>
      <rect x="94" y="60" width="32" height="128" rx="16" fill="url(#stemGrad)"/>
      <line x1="110" y1="72" x2="110" y2="176" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>`,
    fern: `
      <path d="M110 188 V92 M110 136.8 C78 130.4 65.2 104.8 71.6 79.2 M110 136.8 C142 130.4 154.8 104.8 148.4 79.2 M110 104.8 C84.4 98.4 78 79.2 84.4 60 M110 104.8 C135.6 98.4 142 79.2 135.6 60"
        stroke="url(#stemGrad)" stroke-width="7.7" fill="none" stroke-linecap="round"/>`,
    sprout: `
      <path d="M110 188 V124 C110 98.4 97.2 85.6 84.4 72.8 M110 124 C110 98.4 122.8 85.6 135.6 72.8"
        stroke="url(#stemGrad)" stroke-width="9.6" fill="none" stroke-linecap="round"/>
      <circle cx="84.4" cy="72.8" r="9.6" fill="url(#stemGrad)"/>
      <circle cx="135.6" cy="72.8" r="9.6" fill="url(#stemGrad)"/>`,
    vine: `
      <path d="M110 188 C52.4 175.2 46 136.8 71.6 124 C39.6 111.2 46 79.2 78 79.2 M110 188 C167.6 175.2 174 136.8 148.4 124"
        stroke="url(#stemGrad)" stroke-width="9.6" fill="none" stroke-linecap="round"/>`,
    carnivorous: `
      <path d="M110 188 V117.6" stroke="url(#stemGrad)" stroke-width="9.6" fill="none" stroke-linecap="round"/>
      <path d="M110 117.6 C84.4 117.6 71.6 92 91.2 72.8 C103.6 92 110 104.8 110 117.6 C110 104.8 116.4 92 129.2 72.8 C148.4 92 135.6 117.6 110 117.6 Z"
        fill="url(#stemGrad)"/>`
  };
  let species = 'cactus';

  function setSpecies(id){
    species = id;
    plantShape.innerHTML = PLANT_SHAPES[id];
    speciesRow.querySelectorAll('.species-btn').forEach(b=>b.classList.toggle('active', b.dataset.species===id));
    update();
  }
  speciesRow.addEventListener('click', (e)=>{
    const btn = e.target.closest('.species-btn');
    if(btn) setSpecies(btn.dataset.species);
  });

  function setPlantVars(state){
    const root = document.getElementById('plantSvg').style;
    if(state==='healthy'){ root.setProperty('--g1','#8fdcae'); root.setProperty('--g2','#2c7a52'); }
    if(state==='tired'){ root.setProperty('--g1','#e3c17a'); root.setProperty('--g2','#a8781f'); }
    if(state==='wilting'){ root.setProperty('--g1','#cf9a78'); root.setProperty('--g2','#7c3c22'); }
  }

  function update(){
    const v = parseInt(slider.value,10);

    // CPU load
    const cpu = Math.min(99, Math.round(v*0.9));
    statCpu.textContent = cpu;

    // temperature climbs with load, same as real CPU behavior
    const temp = Math.round(34 + v*0.48);
    statTemp.textContent = temp;
    statTempBar.style.width = Math.min(100, Math.round((temp-30)/70*100)) + '%';

    // RAM usage scales with load too
    const ram = (4 + v/100*10.7).toFixed(1);
    statRam.textContent = ram;
    statRamBar.style.width = Math.min(100, Math.round(ram/15.7*100)) + '%';

    // active time — busier sessions mean more time on the machine
    const mins = Math.round(20 + v*2.3);
    const h = Math.floor(mins/60), m = mins%60;
    statActiveTime.textContent = h > 0 ? `${h}h ${m}m` : `${m} min`;
    statTimeBar.style.width = Math.min(100, Math.round(mins/280*100)) + '%';

    stage.classList.remove('tired-mode','wilting-mode');
    const arm = document.getElementById('cactusArm');
    if(arm) arm.style.transform = 'rotate(0deg)';
    plantShape.style.transform = 'rotate(0deg)';
    plantShape.style.transformOrigin = '110px 150px';

    let state='healthy';
    if(v>=40 && v<75) state='tired';
    if(v>=75) state='wilting';

    if(state==='healthy'){
      statusLabel.textContent='HEALTHY';
    } else if(state==='tired'){
      statusLabel.textContent='TIRED';
      stage.classList.add('tired-mode');
      if(arm) arm.style.transform='rotate(-6deg)';
      plantShape.style.transform = 'rotate(-3deg)';
    } else {
      statusLabel.textContent='WILTING';
      stage.classList.add('wilting-mode');
      if(arm) arm.style.transform='rotate(-16deg)';
      plantShape.style.transform = 'rotate(-8deg)';
    }
    captionText.textContent = captions[state];
    leafNote.textContent = notes[state];
    setPlantVars(state);

    const sparkColors = {healthy:'#2c7a52', tired:'#8a5a1f', wilting:'#7c3c22'};
    sparkLine.setAttribute('stroke', sparkColors[state]);

    const pts = [0,20,40,60,80,100].map((x,i)=>{
      const y = 10 + (v/100)*10 + Math.sin(i)*2;
      return x+','+y.toFixed(1);
    }).join(' ');
    sparkLine.setAttribute('points', pts);

    // advanced metrics — GPU tracks temperature loosely, fan spins up with load
    const gpu = Math.round(30 + v*0.34);
    statGpu.textContent = gpu;
    statGpuBar.style.width = Math.min(100, Math.round((gpu-28)/62*100)) + '%';
    const fan = Math.round(900 + v*17);
    statFan.textContent = fan;
    statFanBar.style.width = Math.min(100, Math.round(fan/3400*100)) + '%';

    demoLive = { cpu, temp, ram: Math.round(ram/15.7*100), gpu, fan };
    if(document.getElementById('statsPanel').classList.contains('open')) renderStats();
  }
  slider.addEventListener('input', update);

  // --- Advanced metrics / Statistics: interactive collapse ---
  function bindCollapse(toggleId, panelId){
    const toggle = document.getElementById(toggleId);
    const panel = document.getElementById(panelId);
    toggle.addEventListener('click', ()=>{
      const open = !panel.classList.contains('open');
      panel.classList.toggle('open', open);
      toggle.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if(panelId==='statsPanel' && open) renderStats();
    });
  }
  bindCollapse('advToggle','advPanel');
  bindCollapse('statsToggle','statsPanel');

  // --- Widget drag-to-reorder, mirroring the desktop app's layout customization ---
  function bindDrag(container){
    let dragged = null;
    container.querySelectorAll('.stat-card').forEach(card=>{
      card.addEventListener('dragstart', ()=>{ dragged = card; setTimeout(()=>card.classList.add('dragging'),0); });
      card.addEventListener('dragend', ()=>{ card.classList.remove('dragging'); container.querySelectorAll('.stat-card').forEach(c=>c.classList.remove('drag-over')); });
      card.addEventListener('dragover', (e)=>{ e.preventDefault(); if(card!==dragged) card.classList.add('drag-over'); });
      card.addEventListener('dragleave', ()=>card.classList.remove('drag-over'));
      card.addEventListener('drop', (e)=>{
        e.preventDefault();
        card.classList.remove('drag-over');
        if(!dragged || dragged===card) return;
        const cards = [...container.children];
        const a = cards.indexOf(dragged), b = cards.indexOf(card);
        if(a<b) container.insertBefore(dragged, card.nextSibling);
        else container.insertBefore(dragged, card);
        dragged = null;
      });
    });
  }
  bindDrag(document.getElementById('statGrid'));
  bindDrag(document.getElementById('advGrid'));

  // --- Statistics demo: the same three sections as the app (Overview / Apps / Hardware) and the same ranges,
  // filled with FIXED, made-up numbers. Nothing here is measured or stored; "Latest" in Hardware follows the slider.
  let demoLive = { cpu: 18, temp: 34, ram: 62, gpu: 31, fan: 1180 };
  const statsState = { tab: 'overview', range: '7d' };
  const SD = {
    today: { total: '3 h 12 min', sub: 'Active work today', bars: [0,0,0,0,0,0,0,8,35,60,72,40,22,55,80,66,48,30,12,0,0,0,0,0], unit: 'hours of the day',
      apps: [['Visual Studio Code','Productivity',84],['Chrome','Productivity',52],['Spotify','Entertainment',31],['Discord','Entertainment',14]], cats: [['Productivity',71],['Entertainment',23],['Other',6]],
      hw: [['CPU load','%',22,81],['CPU temperature','°C',41,67],['RAM in use','%',58,74]] },
    '7d': { total: '24 h 40 min', sub: 'Active work in 7 days', bars: [52,64,48,71,80,34,22], unit: 'days, oldest first',
      apps: [['Visual Studio Code','Productivity',612],['Chrome','Productivity',403],['Steam','Games',188],['Spotify','Entertainment',166],['Discord','Entertainment',74]], cats: [['Productivity',58],['Games',14],['Entertainment',22],['Other',6]],
      hw: [['CPU load','%',24,93],['CPU temperature','°C',43,78],['RAM in use','%',61,86]] },
    '30d': { total: '98 h 05 min', sub: 'Active work in 30 days', bars: [40,55,62,48,70,30,25,58,66,52,74,81,36,20,49,63,57,69,77,33,28,54,61,59,72,83,38,24,50,65], unit: 'days, oldest first',
      apps: [['Visual Studio Code','Productivity',2410],['Chrome','Productivity',1630],['Steam','Games',902],['Spotify','Entertainment',655],['Discord','Entertainment',301]], cats: [['Productivity',61],['Games',15],['Entertainment',18],['Other',6]],
      hw: [['CPU load','%',23,97],['CPU temperature','°C',42,82],['RAM in use','%',60,91]] }
  };
  const fmtMin = (m)=> m>=60 ? Math.floor(m/60)+' h '+String(m%60).padStart(2,'0')+' min' : m+' min';
  function renderStats(){
    const d = SD[statsState.range], body = document.getElementById('statsBody');
    let h = '';
    if(statsState.tab==='overview'){
      const max = Math.max.apply(null, d.bars) || 1;
      h = '<div class="sd-big">'+d.total+'</div><div class="sd-sub">'+d.sub+'</div>'
        + '<div class="sd-chart" role="img" aria-label="Active work over time, '+d.unit+'">'+d.bars.map(v=>'<b data-h="'+Math.max(3,Math.round(v/max*100))+'"></b>').join('')+'</div>'
        + '<div class="sd-sub">Top apps and hardware are on the next tabs.</div>';
    } else if(statsState.tab==='apps'){
      const top = Math.max.apply(null, d.apps.map(a=>a[2]));
      h = d.apps.map(a=>'<div class="sd-row"><span>'+a[0]+' · '+a[1]+'</span><span>'+fmtMin(a[2])+'</span></div><div class="sd-meter"><i data-w="'+Math.round(a[2]/top*100)+'"></i></div>').join('')
        + '<div class="sd-sub sd-sub-gap">Categories: '+d.cats.map(c=>c[0]+' '+c[1]+' %').join(' · ')+'</div>';
    } else {
      const last = { 'CPU load': demoLive.cpu, 'CPU temperature': demoLive.temp, 'RAM in use': demoLive.ram };
      h = d.hw.map(r=>'<div class="sd-row"><span>'+r[0]+'</span><span>avg '+r[2]+' '+r[1]+' · max '+r[3]+' '+r[1]+' · latest '+last[r[0]]+' '+r[1]+'</span></div>').join('');
    }
    body.innerHTML = h;
    body.querySelectorAll('[data-h]').forEach(e=>{ e.style.height = e.dataset.h + '%'; });
    body.querySelectorAll('[data-w]').forEach(e=>{ e.style.width = e.dataset.w + '%'; });
    document.querySelectorAll('#statsDemo [data-tab]').forEach(b=>b.setAttribute('aria-selected', b.dataset.tab===statsState.tab ? 'true':'false'));
    document.querySelectorAll('#statsDemo [data-range]').forEach(b=>b.setAttribute('aria-pressed', b.dataset.range===statsState.range ? 'true':'false'));
  }
  document.querySelectorAll('#statsDemo [data-tab]').forEach(b=>b.addEventListener('click', ()=>{ statsState.tab=b.dataset.tab; renderStats(); }));
  document.querySelectorAll('#statsDemo [data-range]').forEach(b=>b.addEventListener('click', ()=>{ statsState.range=b.dataset.range; renderStats(); }));
  update();

  let isNight=false;
  function applyDayNight(){
    stage.classList.toggle('night', isNight);
    document.getElementById('dayNightLabel').textContent = isNight ? 'Night mode' : 'Day mode';
    document.getElementById('dayNightIcon').innerHTML = isNight
      ? '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z"/>'
      : '<circle cx="12" cy="12" r="4.5"/><path d="M12 3v2M12 19v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M3 12h2M19 12h2M4.6 19.4l1.4-1.4M18 6l1.4-1.4"/>';
  }
  dayNightToggle.addEventListener('click', ()=>{ isNight=!isNight; applyDayNight(); });
  applyDayNight();

  function tickClock(){
    const d = new Date();
    document.getElementById('statTime').textContent =
      String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
  }
  tickClock();
  setInterval(tickClock, 30000);

  // mobile nav toggle
  const menuToggle = document.getElementById('menuToggle');
  const navLinks = document.getElementById('navLinks');
  menuToggle.addEventListener('click', ()=>{
    const isOpen = navLinks.classList.toggle('open');
    menuToggle.classList.toggle('open', isOpen);
    menuToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });
  navLinks.querySelectorAll('a').forEach(a=>{
    a.addEventListener('click', ()=>{
      navLinks.classList.remove('open');
      menuToggle.classList.remove('open');
      menuToggle.setAttribute('aria-expanded','false');
    });
  });

  // smooth scroll-reveal so the page reads as one continuous flow
  const io = new IntersectionObserver((entries)=>{
    entries.forEach(e=>{
      if(e.isIntersecting){
        e.target.classList.add('in');
        const chart = e.target.querySelector('.mini-chart');
        if(chart) chart.classList.add('animate');
        io.unobserve(e.target);
      }
    });
  }, {threshold:0.12, rootMargin:'0px 0px -40px 0px'});
  document.querySelectorAll('.reveal').forEach(el=>io.observe(el));

  // beta notice — shown every time the page is opened, not just once
  const betaModal = document.getElementById('betaModal');
  function closeBetaModal(){ betaModal.classList.remove('show'); }
  betaModal.classList.add('show');
  document.getElementById('betaModalOk').addEventListener('click', closeBetaModal);
  betaModal.addEventListener('click', (e)=>{ if(e.target===betaModal) closeBetaModal(); });
