const MODE = document.body.dataset.mode || 'guest';
let state = null;
let step = 1; // 1: bean, 2: drink, 3: customize, 4: track, 5: rate, 6: rated
let guestForm = {
  beanId: null,
  beanName: '',
  drinkName: '',
  milk: 'Whole Milk',
  sugar: 'No Sugar',
  stars: 5,
  tags: new Set(['Sweet', 'Balanced']),
};

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function getMyOrderId() {
  const v = Number(localStorage.getItem('bar_my_order_id') || '0');
  return v > 0 ? v : null;
}

function setMyOrderId(id) {
  if (id) localStorage.setItem('bar_my_order_id', String(id));
  else localStorage.removeItem('bar_my_order_id');
}

function findMyOrder() {
  const id = getMyOrderId();
  if (!id || !state) return null;
  return (state.orders || []).find((o) => o.id === id) || null;
}

function updateHeader() {
  if (!state) return;
  document.getElementById('top-title').textContent = state.barTitle || "Tavish's Coffee Bar";
  if (MODE === 'machine') {
    const active = (state.orders || []).filter((o) => o.status === 'queued' || o.status === 'pulling').length;
    document.getElementById('top-sub').textContent = `${active} in queue · ${state.beans.length} beans on bar`;
  } else {
    document.getElementById('top-sub').textContent = state.barSubtitle || 'Dialed in & live from Crema';
  }
}

function renderPinGate(root) {
  const targetLen = state.pinLength || 4;
  let entered = '';
  let busy = false;

  const dotsHtml = Array.from({ length: targetLen }, () => '<span class="pin-dot"></span>').join('');
  root.innerHTML = `
    <div class="pin-fullscreen step-panel">
      <div class="pin-box">
        <div class="eyebrow" style="color:#c4734f">Homelab Espresso Bar</div>
        <h2 style="color:#faf6ee;margin-bottom:4px">${esc(state.barTitle || "Tavish's Coffee Bar")}</h2>
        <p class="muted-sm" style="color:rgba(250,246,238,0.68)">Tap the Guest PIN to enter</p>
        <div class="pin-dots" id="pin-dots">${dotsHtml}</div>
        <div id="pin-err" style="min-height:22px;font-size:13px;color:#f3a89b;font-weight:600"></div>
        <div class="numpad">
          ${['1','2','3','4','5','6','7','8','9'].map((d) => `<button type="button" class="num-key" data-digit="${d}">${d}</button>`).join('')}
          <button type="button" class="num-key fn" data-act="clear">Clear</button>
          <button type="button" class="num-key" data-digit="0">0</button>
          <button type="button" class="num-key fn" data-act="back">⌫</button>
        </div>
      </div>
    </div>
  `;

  const dotEls = Array.from(root.querySelectorAll('#pin-dots .pin-dot'));
  const errEl = root.querySelector('#pin-err');

  const syncDots = (errMsg = '') => {
    dotEls.forEach((el, i) => el.classList.toggle('filled', i < entered.length));
    errEl.textContent = errMsg;
  };

  const trySubmit = async () => {
    if (busy || entered.length < targetLen) return;
    busy = true;
    try {
      const res = await api('/api/guest/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: entered }),
      });
      state = res.state;
      render();
    } catch (err) {
      entered = '';
      busy = false;
      syncDots(err.message || 'Incorrect PIN');
    }
  };

  root.querySelectorAll('[data-digit]').forEach((btn) => {
    btn.onclick = () => {
      if (busy || entered.length >= targetLen) return;
      entered += btn.dataset.digit;
      syncDots('');
      if (entered.length === targetLen) trySubmit();
    };
  });
  root.querySelector('[data-act="clear"]').onclick = () => { if (!busy) { entered = ''; syncDots(''); } };
  root.querySelector('[data-act="back"]').onclick = () => { if (!busy && entered.length) { entered = entered.slice(0, -1); syncDots(''); } };
}

function renderGuest() {
  const root = document.getElementById('app');
  if ((state.pinRequired || state.pinEnabled) && !state.guestUnlocked) {
    renderPinGate(root);
    return;
  }

  const myOrder = findMyOrder();
  if (myOrder && myOrder.status !== 'served' && step < 4) {
    step = 4;
  }
  if (guestForm.beanId === null && state.beans.length) {
    guestForm.beanId = state.beans[0].id;
    guestForm.beanName = state.beans[0].name;
  }
  if (!guestForm.drinkName && state.drinks.length) {
    guestForm.drinkName = state.drinks[0].name;
  }
  if (state.milks.length && !state.milks.includes(guestForm.milk)) {
    guestForm.milk = state.milks[0];
  }

  const stepperHtml = step <= 4 ? `
    <div class="stepper">
      <div class="step-pill ${step === 1 ? 'active' : step > 1 ? 'done' : ''}">1. Bean</div>
      <div class="step-pill ${step === 2 ? 'active' : step > 2 ? 'done' : ''}">2. Drink</div>
      <div class="step-pill ${step === 3 ? 'active' : step > 3 ? 'done' : ''}">3. Cup</div>
      <div class="step-pill ${step === 4 ? 'active' : ''}">4. Live</div>
    </div>
  ` : '';

  if (step === 1) {
    const cards = state.beans.map((b) => `
      <button type="button" class="choice-card ${guestForm.beanId === b.id ? 'active' : ''}" data-bean-id="${b.id}" data-bean-name="${esc(b.name)}">
        <div class="eyebrow">${esc(b.roaster || 'Single Origin')}</div>
        <div class="choice-title">${esc(b.name)}</div>
        <div class="muted-sm">${esc([b.origin, b.process, b.roast_level].filter(Boolean).join(' · '))}</div>
        ${b.tasting_notes ? `<div class="muted-sm" style="margin-top:4px">“${esc(b.tasting_notes)}”</div>` : ''}
        <div style="margin-top:auto;padding-top:8px;display:flex;gap:6px;flex-wrap:wrap">
          ${b.dial_in ? `<span class="tag copper">${esc(b.dial_in.dose_g)}g → ${esc(b.dial_in.yield_g)}g · ${esc(b.dial_in.time_s)}s</span>` : ''}
          ${b.remaining_g !== null ? `<span class="tag">${b.remaining_g}g left</span>` : ''}
        </div>
      </button>
    `).join('');

    const noBeanCard = `
      <button type="button" class="choice-card ${guestForm.beanId === 0 ? 'active' : ''}" data-bean-id="0" data-bean-name="No Bean">
        <div class="eyebrow">Non-Coffee</div>
        <div class="choice-title">No Bean</div>
        <div class="muted-sm">Hot chocolate, matcha, chai, or caffeine-free drinks</div>
        <div style="margin-top:auto;padding-top:8px">
          <span class="tag">No espresso</span>
        </div>
      </button>
    `;

    root.innerHTML = `
      ${stepperHtml}
      <section class="panel step-panel">
        <div class="eyebrow">Step 1 of 3</div>
        <h2>Pick your coffee bean</h2>
        <p class="muted-sm">Tap any bean on bar today—or choose No Bean for non-coffee drinks.</p>
        <div class="card-grid">${cards}${noBeanCard}</div>
      </section>
    `;
    root.querySelectorAll('[data-bean-id]').forEach((el) => {
      el.onclick = () => {
        guestForm.beanId = Number(el.dataset.beanId);
        guestForm.beanName = el.dataset.beanName;
        step = 2;
        renderGuest();
      };
    });
    return;
  }

  if (step === 2) {
    const cards = state.drinks.map((d) => `
      <button type="button" class="choice-card ${guestForm.drinkName === d.name ? 'active' : ''}" data-drink="${esc(d.name)}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <div class="choice-title">${esc(d.name)}</div>
          <span class="tag copper">${esc(d.tag || 'Bar')}</span>
        </div>
        <div class="muted-sm">${esc(d.desc || '')}</div>
      </button>
    `).join('');

    root.innerHTML = `
      ${stepperHtml}
      <section class="panel step-panel">
        <div class="eyebrow">Step 2 of 3 · ${esc(guestForm.beanName)}</div>
        <h2>What are you drinking?</h2>
        <p class="muted-sm">Choose your style and we’ll dial it in.</p>
        <div class="card-grid">${cards}</div>
        <div class="btn-row">
          <button class="btn-ghost" id="btn-back-1">← Change bean</button>
        </div>
      </section>
    `;
    document.getElementById('btn-back-1').onclick = () => { step = 1; renderGuest(); };
    root.querySelectorAll('[data-drink]').forEach((el) => {
      el.onclick = () => {
        guestForm.drinkName = el.dataset.drink;
        step = 3;
        renderGuest();
      };
    });
    return;
  }

  if (step === 3) {
    const milkBtns = state.milks.map((m) => `
      <button type="button" class="pick-btn ${guestForm.milk === m ? 'active' : ''}" data-milk="${esc(m)}">${esc(m)}</button>
    `).join('');
    const sugarBtns = ['No Sugar', 'Sugar'].map((sg) => `
      <button type="button" class="pick-btn ${guestForm.sugar === sg ? 'active' : ''}" data-sugar="${esc(sg)}">${esc(sg)}</button>
    `).join('');

    root.innerHTML = `
      ${stepperHtml}
      <section class="panel step-panel">
        <div class="eyebrow">Step 3 of 3</div>
        <h2>Customize your ${esc(guestForm.drinkName)}</h2>
        <p class="muted-sm">Bean: <strong>${esc(guestForm.beanName)}</strong></p>

        <div style="margin-top:16px">
          <div class="eyebrow">Milk</div>
          <div class="pick-row" id="pick-milks">${milkBtns}</div>
        </div>

        <div style="margin-top:16px">
          <div class="eyebrow">Sweetness</div>
          <div class="pick-row" id="pick-sugar">${sugarBtns}</div>
        </div>

        <div style="margin-top:18px">
          <div class="eyebrow" style="margin-bottom:6px">Your Name</div>
          <input class="field" id="g-name" type="text" placeholder="e.g. Aarav" value="${esc(localStorage.getItem('bar_guest_name') || '')}">
        </div>

        <div id="order-err"></div>

        <div class="btn-row">
          <button class="btn-ghost" id="btn-back-2">← Change drink</button>
          <button class="btn-primary" id="btn-send-order">Send Order →</button>
        </div>
      </section>
    `;
    document.getElementById('btn-back-2').onclick = () => { step = 2; renderGuest(); };
    root.querySelectorAll('[data-milk]').forEach((b) => {
      b.onclick = () => { guestForm.milk = b.dataset.milk; renderGuest(); };
    });
    root.querySelectorAll('[data-sugar]').forEach((b) => {
      b.onclick = () => { guestForm.sugar = b.dataset.sugar; renderGuest(); };
    });
    document.getElementById('btn-send-order').onclick = async () => {
      const gname = document.getElementById('g-name').value.trim() || 'Guest';
      localStorage.setItem('bar_guest_name', gname);
      const btn = document.getElementById('btn-send-order');
      btn.disabled = true; btn.textContent = 'Sending…';
      try {
        const res = await api('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guest_name: gname,
            bean_id: guestForm.beanId,
            bean_name: guestForm.beanName,
            drink_name: guestForm.drinkName,
            milk: guestForm.milk,
            sugar: guestForm.sugar,
          }),
        });
        state = res.state;
        if (res.orderId) setMyOrderId(res.orderId);
        step = 4;
        renderGuest();
      } catch (err) {
        document.getElementById('order-err').innerHTML = `<div class="err">${esc(err.message)}</div>`;
        btn.disabled = false; btn.textContent = 'Send Order →';
      }
    };
    return;
  }

  if (step === 4) {
    const o = findMyOrder();
    if (!o) {
      step = 1;
      renderGuest();
      return;
    }
    const st = o.status || 'queued';
    const isPulling = st === 'pulling' || st === 'pulled';
    const isReady = st === 'ready' || st === 'served';
    const pos = o.queue_position || 1;

    let headline = `#${pos} in queue`;
    let subtitle = pos === 1 ? 'You’re up next at the machine.' : `${pos - 1} ${pos - 1 === 1 ? 'drink' : 'drinks'} ahead of yours.`;
    if (isPulling) {
      headline = 'Pulling your shot';
      subtitle = `Tavish is dialing in ${o.bean_name} right now.`;
    } else if (isReady) {
      headline = 'Ready at the bar!';
      subtitle = `Your ${o.drink_name} is ready for pickup.`;
    }

    root.innerHTML = `
      ${stepperHtml}
      <div class="tracker-hero ${isReady ? 'ready' : ''} step-panel">
        <div class="eyebrow" style="color:${isReady ? '#a9e5b4' : '#f3c1a5'}">Order for ${esc(o.guest_name)}</div>
        <div class="queue-number">${esc(headline)}</div>
        <div style="font-size:15px;opacity:0.86">${esc(subtitle)}</div>
        <div style="margin-top:14px;font-size:13px;opacity:0.78">
          ${esc(o.drink_name)} · ${esc(o.bean_name)} · ${esc(o.milk)} · ${esc(o.sugar || 'No Sugar')}
        </div>

        <div class="stage-bar">
          <div class="stage ${st === 'queued' ? 'on' : ''}">In Queue</div>
          <div class="stage ${isPulling ? 'on' : ''}">Pulling Shot</div>
          <div class="stage ${isReady ? 'on' : ''}">Ready</div>
        </div>
      </div>

      <div class="btn-row" style="margin-top:18px">
        ${isReady ? `<button class="btn-primary" id="btn-go-rate">Rate Your Cup ★</button>` : ''}
        <button class="btn-ghost" id="btn-new-order">Order Another Cup</button>
      </div>
    `;
    if (isReady) {
      document.getElementById('btn-go-rate').onclick = () => {
        guestForm.beanId = o.bean_id;
        guestForm.beanName = o.bean_name;
        guestForm.drinkName = o.drink_name;
        step = 5;
        renderGuest();
      };
    }
    document.getElementById('btn-new-order').onclick = () => {
      setMyOrderId(null);
      step = 1;
      renderGuest();
    };
    return;
  }

  if (step === 5) {
    const starBtns = [1, 2, 3, 4, 5].map((n) => `
      <button type="button" class="pick-btn ${guestForm.stars === n ? 'active' : ''}" data-star="${n}">${'★'.repeat(n)}</button>
    `).join('');
    const tagBtns = state.tastingTags.map((t) => `
      <button type="button" class="pick-btn ${guestForm.tags.has(t) ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}</button>
    `).join('');

    root.innerHTML = `
      <section class="panel step-panel">
        <div class="eyebrow">Tasting Notes</div>
        <h2>How was your ${esc(guestForm.drinkName)}?</h2>
        <p class="muted-sm">Bean: <strong>${esc(guestForm.beanName)}</strong></p>

        <div style="margin-top:14px">
          <div class="eyebrow">Rating</div>
          <div class="pick-row" id="pick-stars">${starBtns}</div>
        </div>

        <div style="margin-top:14px">
          <div class="eyebrow">Notes</div>
          <div class="pick-row" id="pick-tags">${tagBtns}</div>
        </div>

        <div style="margin-top:14px">
          <input class="field" id="g-comment" type="text" placeholder="Optional note (e.g. super velvety, loved the sweetness)">
        </div>

        <div class="btn-row">
          <button class="btn-ghost" id="btn-skip-rate">Back</button>
          <button class="btn-primary" id="btn-submit-rate">Submit Rating</button>
        </div>
      </section>
    `;
    document.getElementById('btn-skip-rate').onclick = () => { step = 4; renderGuest(); };
    root.querySelectorAll('[data-star]').forEach((b) => {
      b.onclick = () => { guestForm.stars = Number(b.dataset.star); renderGuest(); };
    });
    root.querySelectorAll('[data-tag]').forEach((b) => {
      b.onclick = () => {
        const t = b.dataset.tag;
        if (guestForm.tags.has(t)) guestForm.tags.delete(t); else guestForm.tags.add(t);
        renderGuest();
      };
    });
    document.getElementById('btn-submit-rate').onclick = async () => {
      const gname = localStorage.getItem('bar_guest_name') || 'Guest';
      await api('/api/ratings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guest_name: gname,
          bean_id: guestForm.beanId,
          bean_name: guestForm.beanName,
          drink_name: guestForm.drinkName,
          stars: guestForm.stars,
          tags: Array.from(guestForm.tags).join(', '),
          comment: document.getElementById('g-comment').value.trim(),
        }),
      });
      setMyOrderId(null);
      step = 6;
      renderGuest();
    };
    return;
  }

  root.innerHTML = `
    <section class="panel step-panel" style="text-align:center;padding:34px 22px">
      <div class="eyebrow">Thank you</div>
      <h2>Rating logged!</h2>
      <p class="muted-sm" style="margin-bottom:18px">Glad you enjoyed your ${esc(guestForm.drinkName)}.</p>
      <button class="btn-primary" id="btn-done-order">Order Another Cup</button>
    </section>
  `;
  document.getElementById('btn-done-order').onclick = () => { step = 1; renderGuest(); };
}

async function machineSetStatus(id, status) {
  const res = await api('/api/machine/order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, status }),
  });
  state = res.state;
  renderMachine();
}

function renderMachine() {
  const root = document.getElementById('app');
  const orders = (state.orders || []).slice().reverse(); // oldest first for FIFO queue
  const pulling = orders.filter((o) => o.status === 'pulling' || o.status === 'pulled');
  const queued = orders.filter((o) => o.status === 'queued');
  const ready = orders.filter((o) => o.status === 'ready');
  const servedCount = orders.filter((o) => o.status === 'served').length;
  const beansById = Object.fromEntries((state.beans || []).map((b) => [b.id, b]));

  const cardFor = (o, idxLabel, actionBtn) => {
    const bean = beansById[o.bean_id];
    const dial = bean && bean.dial_in ? `${bean.dial_in.dose_g}g → ${bean.dial_in.yield_g}g · ${bean.dial_in.time_s}s` : '';
    return `
      <div class="machine-card ${o.status === 'pulling' ? 'pulling' : ''}">
        <div>
          <div class="eyebrow" style="${o.status === 'pulling' ? 'color:#f3c1a5' : ''}">${esc(idxLabel)}</div>
          <div class="machine-title">${esc(o.guest_name)} — ${esc(o.drink_name)}</div>
          <div class="muted-sm" style="margin-top:4px">
            <strong>${esc(o.bean_name)}</strong> · ${esc(o.milk)} · ${esc(o.sugar || 'No Sugar')}
            ${dial ? ` · <span>${esc(dial)}</span>` : ''}
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center">${actionBtn}</div>
      </div>
    `;
  };

  root.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:10px">
      <div class="muted-sm">${pulling.length} pulling · ${queued.length} waiting · ${ready.length} ready</div>
      ${servedCount ? `<button class="btn-ghost" id="btn-clear-served">Clear served (${servedCount})</button>` : ''}
    </div>

    <div class="machine-grid">
      ${pulling.length ? `
        <div>
          <div class="eyebrow" style="margin-bottom:8px">Pulling Now</div>
          <div class="machine-grid">
            ${pulling.map((o) => cardFor(o, 'AT THE MACHINE', `<button class="btn-primary" onclick="machineSetStatus(${o.id},'ready')">Mark Ready ✓</button>`)).join('')}
          </div>
        </div>
      ` : ''}

      <div>
        <div class="eyebrow" style="margin-bottom:8px">Up Next (${queued.length})</div>
        <div class="machine-grid">
          ${queued.length
            ? queued.map((o, i) => cardFor(o, `QUEUE #${i + 1}`, `<button class="btn-primary" onclick="machineSetStatus(${o.id},'pulling')">Pull Shot →</button>`)).join('')
            : '<div class="panel"><span class="muted-sm">No drinks waiting in queue.</span></div>'
          }
        </div>
      </div>

      ${ready.length ? `
        <div>
          <div class="eyebrow" style="margin-bottom:8px">Ready for Pickup (${ready.length})</div>
          <div class="machine-grid">
            ${ready.map((o) => cardFor(o, 'READY', `<button class="btn-ghost" onclick="machineSetStatus(${o.id},'served')">Mark Served</button>`)).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;

  const clr = document.getElementById('btn-clear-served');
  if (clr) {
    clr.onclick = async () => {
      const res = await api('/api/machine/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      state = res.state;
      renderMachine();
    };
  }
}

function render() {
  updateHeader();
  if (MODE === 'machine') renderMachine();
  else renderGuest();
}

async function boot() {
  state = await api('/api/state');
  render();
  const es = new EventSource('/api/events');
  es.addEventListener('refresh', async () => {
    const lockedOnPin = MODE !== 'machine' && (state?.pinRequired || state?.pinEnabled) && !state?.guestUnlocked;
    state = await api('/api/state');
    if (lockedOnPin && (state.pinRequired || state.pinEnabled) && !state.guestUnlocked) return;
    render();
  });
}

boot();
