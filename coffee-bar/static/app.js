const MODE = document.body.dataset.mode || 'board';
const HOST = document.body.dataset.host || location.host;
let state = null;
let guestForm = {
  beanId: null,
  beanName: '',
  drinkName: 'Flat White',
  milk: 'Whole Milk',
  sugar: 'No Sugar',
  stars: 5,
  tags: new Set(['Sweet', 'Balanced']),
};

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function formatTags(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.join(', ');
    } catch {}
  }
  return s;
}

function renderDialIn(d) {
  if (!d) return '';
  const parts = [];
  if (d.dose_g && d.yield_g) parts.push(`${d.dose_g}g -> ${d.yield_g}g`);
  if (d.time_s) parts.push(`${d.time_s}s`);
  if (d.ratio) parts.push(d.ratio);
  if (d.grind) parts.push(`Grind ${d.grind}`);
  const gear = [d.machine, d.grinder].filter(Boolean).join(' · ');
  const tags = formatTags(d.flavor_tags);
  return `
    <div class="dial-box">
      <div><strong>Dial-in:</strong> ${esc(parts.join(' · ') || d.method)}</div>
      ${tags ? `<div class="muted-sm" style="margin-top:3px">Notes: ${esc(tags)}</div>` : ''}
      ${gear ? `<div class="muted-sm">${esc(gear)}</div>` : ''}
    </div>
  `;
}

function renderPinGate(title = 'Enter Guest PIN', subtitle = 'Ask Tavish for the Coffee Bar PIN to view or place orders.') {
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="guest-wrap">
      <section class="panel">
        <h2>${esc(title)}</h2>
        <p class="muted-sm" style="margin-bottom:12px">${esc(subtitle)}</p>
        <div id="pin-err"></div>
        <form id="pin-form" style="display:flex;gap:8px">
          <input id="pin-input" type="password" inputmode="numeric" placeholder="Guest PIN..." required autofocus>
          <button type="submit" class="btn-primary">Unlock</button>
        </form>
      </section>
    </div>
  `;
  document.getElementById('pin-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/guest/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: document.getElementById('pin-input').value }),
      });
      state = res.state;
      render();
    } catch (err) {
      document.getElementById('pin-err').innerHTML = `<div class="err-box" style="margin-bottom:10px">${esc(err.message)}</div>`;
    }
  };
}

function renderBoard() {
  if (state.locked) return renderPinGate('Bar Board Locked', 'Enter the Guest PIN to view the Coffee Bar Board.');
  const app = document.getElementById('app');
  const guestUrl = `${location.protocol}//${HOST}/guest`;

  const beansHtml = (state.beans || []).length
    ? state.beans.map((b) => `
      <div class="bean-card">
        <div class="bean-head">
          <div>
            <div class="bean-name">${esc(b.name)}</div>
            <div class="muted-sm">${esc([b.roaster, b.origin, b.process].filter(Boolean).join(' · '))}</div>
          </div>
          ${b.remaining_g !== null ? `<span class="chip">${b.remaining_g}g left</span>` : `<span class="chip">${b.shot_count} shots</span>`}
        </div>
        ${b.roast_level || b.roast_date ? `<div class="muted-sm">${esc([b.roast_level, b.roast_date ? 'Roasted ' + b.roast_date : ''].filter(Boolean).join(' · '))}</div>` : ''}
        ${renderDialIn(b.dial_in)}
      </div>
    `).join('')
    : '<p class="muted">No active beans in Crema.</p>';

  const drinksHtml = state.drinks.map((d) => `
    <div class="drink-row">
      <div>
        <strong>${esc(d.name)}</strong>
        <div class="muted-sm">${esc(d.desc)}</div>
      </div>
      <span class="chip">${esc(d.tag)}</span>
    </div>
  `).join('');

  const ordersHtml = (state.orders || []).length
    ? state.orders.map((o) => `
      <div class="feed-item">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <div><strong>${esc(o.guest_name)}</strong> ordered <strong>${esc(o.drink_name)}</strong></div>
          <span class="chip">${esc(o.status)}</span>
        </div>
        <div class="muted-sm">${esc(o.bean_name)} · ${esc(o.milk)} · ${esc(o.sugar || 'No Sugar')}</div>
        ${state.isAdmin ? `
        <div style="display:flex;gap:6px;margin-top:6px">
          <button class="btn-sm" onclick="setOrderStatus(${o.id},'pulled')">Mark Pulled</button>
          <button class="btn-sm" onclick="setOrderStatus(${o.id},'served')">Served</button>
        </div>` : ''}
      </div>
    `).join('')
    : '<p class="muted-sm">No guest orders yet.</p>';

  const ratingsHtml = (state.ratings || []).length
    ? state.ratings.map((r) => `
      <div class="feed-item">
        <div style="display:flex;justify-content:space-between;gap:8px">
          <strong>${esc(r.guest_name)} · ${esc(r.drink_name)}</strong>
          <span class="stars">${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}</span>
        </div>
        <div class="muted-sm">${esc(r.bean_name)}${r.tags ? ' · ' + esc(r.tags) : ''}</div>
        ${r.comment ? `<div style="margin-top:4px">"${esc(r.comment)}"</div>` : ''}
      </div>
    `).join('')
    : '<p class="muted-sm">No guest ratings yet.</p>';

  const lbHtml = (state.leaderboard || []).length
    ? state.leaderboard.map((l) => `
      <div class="drink-row">
        <strong>${esc(l.bean_name)}</strong>
        <span class="stars">${l.avg_stars} ★ <span class="muted-sm">(${l.count})</span></span>
      </div>
    `).join('')
    : '<p class="muted-sm">Leaderboard populates after the first guest rating.</p>';

  app.innerHTML = `
    <div class="board-grid">
      <div style="display:flex;flex-direction:column;gap:18px">
        <section class="panel">
          <h2>On Bar Now (Live from Crema)</h2>
          <div class="bean-grid">${beansHtml}</div>
        </section>
        <section class="panel">
          <h2>House Drink Menu</h2>
          <div class="drink-list">${drinksHtml}</div>
        </section>
      </div>

      <div style="display:flex;flex-direction:column;gap:18px">
        <section class="panel">
          <h2>Guest Link${state.pinEnabled ? ' (PIN Protected)' : ''}</h2>
          <div class="muted-sm" style="margin-bottom:8px">Guests open this to order &amp; rate their cup:</div>
          <div style="display:flex;gap:8px;align-items:center">
            <input type="text" readonly value="${esc(guestUrl)}" onclick="this.select()">
            <button class="btn-sm" onclick="navigator.clipboard?.writeText('${esc(guestUrl)}');this.textContent='Copied'">Copy</button>
          </div>
        </section>
        <section class="panel">
          <h2>Bar Queue</h2>
          <div class="feed-list">${ordersHtml}</div>
        </section>
        <section class="panel">
          <h2>Guest Bean Leaderboard</h2>
          <div class="drink-list">${lbHtml}</div>
        </section>
        <section class="panel">
          <h2>Latest Guest Ratings</h2>
          <div class="feed-list">${ratingsHtml}</div>
        </section>
      </div>
    </div>
  `;
}

function renderGuest() {
  if (state.locked || (state.pinEnabled && !state.guestUnlocked)) {
    return renderPinGate('Guest Access PIN', 'Enter the Coffee Bar Guest PIN to order a drink or rate a shot.');
  }

  const app = document.getElementById('app');
  if (!guestForm.beanId && state.beans.length) {
    guestForm.beanId = state.beans[0].id;
    guestForm.beanName = state.beans[0].name;
  }
  if (state.drinks.length && !state.drinks.some((d) => d.name === guestForm.drinkName)) {
    guestForm.drinkName = state.drinks[0].name;
  }

  const beanBtns = (state.beans || []).map((b) => `
    <button type="button" class="pick-btn ${guestForm.beanId === b.id ? 'active' : ''}" data-bean-id="${b.id}" data-bean-name="${esc(b.name)}">
      <div>${esc(b.name)}</div>
      <div class="muted-sm">${esc(b.roaster || b.origin)}${b.remaining_g !== null ? ` · ${b.remaining_g}g` : ''}</div>
    </button>
  `).join('');

  const drinkBtns = state.drinks.map((d) => `
    <button type="button" class="pick-btn ${guestForm.drinkName === d.name ? 'active' : ''}" data-drink="${esc(d.name)}">${esc(d.name)}</button>
  `).join('');

  const milkBtns = state.milks.map((m) => `
    <button type="button" class="pick-btn ${guestForm.milk === m ? 'active' : ''}" data-milk="${esc(m)}">${esc(m)}</button>
  `).join('');

  const sugarBtns = ['No Sugar', 'Sugar'].map((sg) => `
    <button type="button" class="pick-btn ${guestForm.sugar === sg ? 'active' : ''}" data-sugar="${esc(sg)}">${esc(sg)}</button>
  `).join('');

  const starBtns = [1, 2, 3, 4, 5].map((n) => `
    <button type="button" class="pick-btn ${guestForm.stars === n ? 'active' : ''}" data-star="${n}">${'★'.repeat(n)}</button>
  `).join('');

  const tagBtns = state.tastingTags.map((t) => `
    <button type="button" class="pick-btn ${guestForm.tags.has(t) ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}</button>
  `).join('');

  app.innerHTML = `
    <div class="guest-wrap">
      <div id="guest-msg"></div>
      <section class="panel">
        <h2>1. Pick Your Bean</h2>
        <div class="pick-grid" id="pick-beans">${beanBtns}</div>
      </section>

      <section class="panel">
        <h2>2. Order a Cup</h2>
        <div class="muted-sm" style="margin-bottom:6px">Drink</div>
        <div class="pick-grid" id="pick-drinks" style="margin-bottom:10px">${drinkBtns}</div>
        <div class="muted-sm" style="margin-bottom:6px">Milk</div>
        <div class="pick-grid" id="pick-milks" style="margin-bottom:10px">${milkBtns}</div>
        <div class="muted-sm" style="margin-bottom:6px">Sugar</div>
        <div class="pick-grid" id="pick-sugar" style="margin-bottom:12px">${sugarBtns}</div>
        <div style="display:flex;gap:8px">
          <input id="g-name" type="text" placeholder="Your name (e.g. Aarav)" value="${esc(localStorage.getItem('bar_guest_name') || '')}">
          <button class="btn-primary" id="btn-order" style="white-space:nowrap">Send Order</button>
        </div>
      </section>

      <section class="panel">
        <h2>3. Rate Your Cup</h2>
        <div class="pick-grid" id="pick-stars" style="margin-bottom:10px">${starBtns}</div>
        <div class="pick-grid" id="pick-tags" style="margin-bottom:10px">${tagBtns}</div>
        <textarea id="g-comment" rows="2" placeholder="How was the shot? (optional)" style="margin-bottom:10px"></textarea>
        <button class="btn-primary" id="btn-rate" style="width:100%">Submit Rating</button>
      </section>
    </div>
  `;

  document.querySelectorAll('#pick-beans .pick-btn').forEach((b) => {
    b.onclick = () => { guestForm.beanId = Number(b.dataset.beanId); guestForm.beanName = b.dataset.beanName; renderGuest(); };
  });
  document.querySelectorAll('#pick-drinks .pick-btn').forEach((b) => {
    b.onclick = () => { guestForm.drinkName = b.dataset.drink; renderGuest(); };
  });
  document.querySelectorAll('#pick-milks .pick-btn').forEach((b) => {
    b.onclick = () => { guestForm.milk = b.dataset.milk; renderGuest(); };
  });
  document.querySelectorAll('#pick-sugar .pick-btn').forEach((b) => {
    b.onclick = () => { guestForm.sugar = b.dataset.sugar; renderGuest(); };
  });
  document.querySelectorAll('#pick-stars .pick-btn').forEach((b) => {
    b.onclick = () => { guestForm.stars = Number(b.dataset.star); renderGuest(); };
  });
  document.querySelectorAll('#pick-tags .pick-btn').forEach((b) => {
    b.onclick = () => {
      const t = b.dataset.tag;
      if (guestForm.tags.has(t)) guestForm.tags.delete(t); else guestForm.tags.add(t);
      renderGuest();
    };
  });

  document.getElementById('btn-order').onclick = async () => {
    const gname = document.getElementById('g-name').value.trim() || 'Guest';
    localStorage.setItem('bar_guest_name', gname);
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
    document.getElementById('guest-msg').innerHTML = `<div class="notice">Order sent for ${esc(guestForm.drinkName)} (${esc(guestForm.beanName)})!</div>`;
  };

  document.getElementById('btn-rate').onclick = async () => {
    const gname = document.getElementById('g-name').value.trim() || 'Guest';
    localStorage.setItem('bar_guest_name', gname);
    const comment = document.getElementById('g-comment').value.trim();
    const res = await api('/api/ratings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        guest_name: gname,
        bean_id: guestForm.beanId,
        bean_name: guestForm.beanName,
        drink_name: guestForm.drinkName,
        stars: guestForm.stars,
        tags: [...guestForm.tags],
        comment,
      }),
    });
    state = res.state;
    document.getElementById('g-comment').value = '';
    document.getElementById('guest-msg').innerHTML = `<div class="notice">Thanks ${esc(gname)}! Rated ${guestForm.stars}/5 ★ on the Bar Board.</div>`;
  };
}

function renderAdmin() {
  const app = document.getElementById('app');
  if (!state.isAdmin) {
    app.innerHTML = `
      <div class="guest-wrap">
        <section class="panel">
          <h2>Crema Admin Sign-In</h2>
          <p class="muted-sm" style="margin-bottom:12px">Sign in with your Crema password (<code>tavish.jain2807@icloud.com</code>) or your custom Admin PIN to manage Coffee Bar settings.</p>
          <div id="adm-err"></div>
          <form id="adm-login" style="display:flex;gap:8px">
            <input id="adm-pw" type="password" placeholder="Crema password or Admin PIN..." required autofocus>
            <button type="submit" class="btn-primary">Sign in</button>
          </form>
        </section>
      </div>
    `;
    document.getElementById('adm-login').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: document.getElementById('adm-pw').value }),
        });
        state = res.state;
        render();
      } catch (err) {
        document.getElementById('adm-err').innerHTML = `<div class="err-box" style="margin-bottom:10px">${esc(err.message)}</div>`;
      }
    };
    return;
  }

  const s = state.adminSettings;
  const drinkChecks = (s.allDrinks || []).map((d, idx) => `
    <label class="check-line">
      <input type="checkbox" class="adm-drink" data-idx="${idx}" ${d.enabled !== false ? 'checked' : ''}>
      <span><strong>${esc(d.name)}</strong> <span class="muted-sm">(${esc(d.tag)})</span></span>
    </label>
  `).join('');

  const ordersHtml = (state.orders || []).map((o) => `
    <div class="feed-item">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <div><strong>${esc(o.guest_name)}</strong> · ${esc(o.drink_name)} (${esc(o.bean_name)})</div>
        <span class="chip">${esc(o.status)}</span>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px">
        <button class="btn-sm" onclick="setOrderStatus(${o.id},'pulled')">Mark Pulled</button>
        <button class="btn-sm" onclick="setOrderStatus(${o.id},'served')">Served</button>
      </div>
    </div>
  `).join('') || '<p class="muted-sm">No orders in queue.</p>';

  const ratingsHtml = (state.ratings || []).map((r) => `
    <div class="feed-item" style="display:flex;justify-content:space-between;align-items:center;gap:10px">
      <div>
        <strong>${esc(r.guest_name)} · ${r.stars}★</strong> <span class="muted-sm">${esc(r.bean_name)} (${esc(r.drink_name)})</span>
        ${r.comment ? `<div class="muted-sm">"${esc(r.comment)}"</div>` : ''}
      </div>
      <button class="btn-sm" onclick="deleteRating(${r.id})">Delete</button>
    </div>
  `).join('') || '<p class="muted-sm">No guest ratings yet.</p>';

  app.innerHTML = `
    <div class="board-grid">
      <div style="display:flex;flex-direction:column;gap:18px">
        <section class="panel">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h2 style="margin:0">Coffee Bar Settings</h2>
            <button class="btn-sm" id="adm-logout">Sign out</button>
          </div>
          <div id="adm-msg"></div>
          <form id="adm-settings-form" style="display:flex;flex-direction:column;gap:12px">
            <div>
              <div class="muted-sm" style="margin-bottom:4px">Bar Title</div>
              <input id="adm-title" type="text" value="${esc(s.barTitle)}" required>
            </div>
            <div>
              <div class="muted-sm" style="margin-bottom:4px">Bar Subtitle</div>
              <input id="adm-sub" type="text" value="${esc(s.barSubtitle)}">
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
              <div>
                <div class="muted-sm" style="margin-bottom:4px">Guest PIN (4-16 chars)</div>
                <input id="adm-gpin" type="text" value="${esc(s.guestPin)}" minlength="4" maxlength="16" required>
              </div>
              <div>
                <div class="muted-sm" style="margin-bottom:4px">Optional Custom Admin PIN</div>
                <input id="adm-apin" type="password" placeholder="${s.hasCustomAdminPin ? 'Leave blank to keep' : 'Optional (else use Crema pw)'}">
              </div>
            </div>
            <label class="check-line"><input type="checkbox" id="adm-pin-en" ${s.pinEnabled ? 'checked' : ''}><span>Require Guest PIN to order &amp; rate on <code>/guest</code></span></label>
            <label class="check-line"><input type="checkbox" id="adm-board-lock" ${s.boardLocked ? 'checked' : ''}><span>Also lock public Bar Board (<code>/</code>) behind Guest PIN</span></label>
            <label class="check-line"><input type="checkbox" id="adm-dial" ${s.showDialIn ? 'checked' : ''}><span>Show Crema Dial-in recipe on Bar Board</span></label>
            <label class="check-line"><input type="checkbox" id="adm-rem" ${s.showRemaining ? 'checked' : ''}><span>Show remaining bag grams on Bar Board</span></label>
            <div>
              <div class="muted-sm" style="margin-bottom:4px">Active House Drinks</div>
              ${drinkChecks}
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              <button type="submit" class="btn-primary">Save Settings</button>
              <button type="button" class="pill" id="adm-rotate">Reset Guest Sessions</button>
            </div>
          </form>
        </section>
      </div>

      <div style="display:flex;flex-direction:column;gap:18px">
        <section class="panel">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h2 style="margin:0">Manage Queue</h2>
            <button class="btn-sm" id="adm-clear-served">Clear Served</button>
          </div>
          <div class="feed-list">${ordersHtml}</div>
        </section>
        <section class="panel">
          <h2>Moderate Guest Ratings</h2>
          <div class="feed-list">${ratingsHtml}</div>
        </section>
      </div>
    </div>
  `;

  document.getElementById('adm-logout').onclick = async () => {
    const res = await api('/api/admin/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    state = res.state;
    render();
  };

  document.getElementById('adm-rotate').onclick = async () => {
    const res = await api('/api/admin/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rotateGuestSessions: true }),
    });
    state = res.state;
    document.getElementById('adm-msg').innerHTML = '<div class="notice" style="margin-bottom:10px">Guest sessions reset!</div>';
  };

  document.getElementById('adm-clear-served').onclick = async () => {
    const res = await api('/api/orders/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    state = res.state;
    render();
  };

  document.getElementById('adm-settings-form').onsubmit = async (e) => {
    e.preventDefault();
    const nextDrinks = (s.allDrinks || []).map((d, idx) => {
      const cb = document.querySelector(`.adm-drink[data-idx="${idx}"]`);
      return { ...d, enabled: cb ? cb.checked : true };
    });
    const payload = {
      barTitle: document.getElementById('adm-title').value,
      barSubtitle: document.getElementById('adm-sub').value,
      guestPin: document.getElementById('adm-gpin').value,
      pinEnabled: document.getElementById('adm-pin-en').checked,
      boardLocked: document.getElementById('adm-board-lock').checked,
      showDialIn: document.getElementById('adm-dial').checked,
      showRemaining: document.getElementById('adm-rem').checked,
      allDrinks: nextDrinks,
    };
    const apin = document.getElementById('adm-apin').value.trim();
    if (apin) payload.adminPin = apin;
    try {
      const res = await api('/api/admin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      state = res.state;
      render();
      document.getElementById('adm-msg').innerHTML = '<div class="notice" style="margin-bottom:10px">Settings saved!</div>';
    } catch (err) {
      document.getElementById('adm-msg').innerHTML = `<div class="err-box" style="margin-bottom:10px">${esc(err.message)}</div>`;
    }
  };
}

window.setOrderStatus = async (id, status) => {
  const res = await api('/api/orders/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, status }),
  });
  state = res.state;
  render();
};

window.deleteRating = async (id) => {
  const res = await api('/api/ratings/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  state = res.state;
  render();
};

function render() {
  if (!state) return;
  document.getElementById('top-title').textContent = state.barTitle || "Tavish's Coffee Bar";
  const sub = state.locked
    ? 'PIN protected'
    : `${state.barSubtitle || 'Live from Crema'} · ${state.stats.active_beans} active bean · ${state.stats.total_shots} shots`;
  document.getElementById('top-sub').textContent = sub;

  if (MODE === 'guest') renderGuest();
  else renderBoard();
}

async function refreshState() {
  state = await api('/api/state');
  render();
}

async function init() {
  await refreshState();
  const es = new EventSource('/api/events');
  es.addEventListener('refresh', () => { refreshState().catch(() => {}); });
}

init();
