'use strict';
(function () {
  // ---------- tiny helpers ----------
  const $app = document.getElementById('app');
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) { if (kid === null || kid === undefined || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return el;
  }
  const money = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date().toLocaleDateString('en-CA');
  
  let session = null;
  try { session = JSON.parse(sessionStorage.getItem('school-library-session') || 'null'); } catch { session = null; }
  const save = (s) => { session = s; if (s) sessionStorage.setItem('school-library-session', JSON.stringify(s)); else sessionStorage.removeItem('school-library-session'); };

  async function api(method, path, body, raw) {
    const res = await fetch('/api' + path, {
      method, headers: Object.assign({ 'content-type': 'application/json' }, session ? { authorization: 'Bearer ' + session.token } : {}),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (raw && res.ok) return res;
    let j = {};
    try { j = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && session) { save(null); render(); throw new Error('Session ended. Please sign in again.'); }
    if (!res.ok) throw new Error(j.error || 'Request failed (' + res.status + ')');
    return j;
  }
  function toast(msg) { const t = h('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(() => t.remove(), 2600); }

  function modal(title, body) {
    const dlg = h('dialog', {}, h('h1', {}, title), body);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
    return dlg;
  }
  function errBox() { return h('div', { class: 'err', role: 'alert', hidden: true }); }
  function showErr(box, e) { box.textContent = e.message || String(e); box.hidden = false; }
  // wrap a submit handler: disables the button, shows errors
  function form(fields, onSubmit, label, extra) {
    const err = errBox();
    const btn = h('button', { class: 'btn', type: 'submit' }, label);
    const f = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.hidden = true; btn.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(f).entries())); } catch (x) { showErr(err, x); } finally { btn.disabled = false; }
    } }, err, fields, h('div', { class: 'row' }, btn, extra));
    return f;
  }
  const field = (label, name, opts = {}) => {
    const id = 'f-' + name + Math.random().toString(36).slice(2, 6);
    let input;
    if (opts.options) input = h('select', { id, name }, opts.options.map(([v, t]) => h('option', { value: v, selected: String(opts.value) === String(v) }, t)));
    else if (opts.area) input = h('textarea', { id, name, maxlength: opts.max }, opts.value || '');
    else input = h('input', { id, name, type: opts.type || 'text', value: opts.value, autocomplete: opts.auto || 'off', inputmode: opts.mode, min: opts.min, step: opts.step, maxlength: opts.max, required: opts.required });
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  };

  // ---------- auth screens ----------
  async function authScreen() {
    let needs = false, needsKey = false;
    try { const st = await api('GET', '/setup-status'); needs = st.needs_setup; needsKey = st.needs_key; } catch (e) { $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'err' }, e.message))); return; }
    const f = needs
      ? form([field('Your name', 'name', { required: true, auto: 'name' }), field('Username', 'username', { required: true, auto: 'username' }), field('Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' }), needsKey ? field('Setup key', 'setup_key', { type: 'password', required: true }) : null],
        async (v) => { save(await api('POST', '/setup', v)); render(); }, 'Create admin account')
      : form([field('Username', 'username', { required: true, auto: 'username' }), field('Password', 'password', { type: 'password', auto: 'current-password' })],
        async (v) => { save(await api('POST', '/login', v)); location.hash = '#/dashboard'; render(); }, 'Sign in');
    $app.replaceChildren(h('div', { class: 'auth' }, h('h1', {}, 'School Library'),
      h('div', { class: 'card' }, needs ? h('p', { class: 'note' }, 'First run. This account becomes the admin and can add librarians and viewers.') : null, f)));
  }


  // ---------- shell ----------
  const NAV = [
    ['dashboard', 'Desk', ['admin', 'staff', 'viewer']],
    ['books', 'Books', ['admin', 'staff', 'viewer']],
    ['members', 'Members', ['admin', 'staff', 'viewer']],
    ['loans', 'Loans', ['admin', 'staff', 'viewer']],
    ['team', 'Team', ['admin']],
    ['account', 'Account', ['admin', 'staff', 'viewer']]
  ];
  function shell(active, content) {
    const u = session.user;
    const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, h('div', { class: 'brand' }, 'School Library'),
      NAV.filter((n) => n[2].includes(u.role)).map((n) => h('a', { href: '#/' + n[0], class: active === n[0] ? 'on' : '', 'aria-current': active === n[0] ? 'page' : false }, n[1])),
      h('div', { class: 'who' }, u.name, h('br'), u.role));
    $app.replaceChildren(h('div', { class: 'shell' }, nav, h('main', {}, content)));
  }
  const canWrite = () => session.user.role !== 'viewer';
  const stat = (n, label, cls) => h('div', { class: 'stat' }, h('b', { class: cls || '' }, n), h('span', {}, label));
  const todayStr = () => new Date().toLocaleDateString('en-CA');
  const KIND = { student: 'Student', teacher: 'Teacher', staff: 'Staff' };
  const cancelBtn = (dlg) => h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close');
  const availBadge = (b) => b.copies_total === 0 ? h('span', { class: 'badge' }, 'No copies') : b.copies_available > 0 ? h('span', { class: 'badge ok' }, b.copies_available + ' of ' + b.copies_total + ' in') : h('span', { class: 'badge warn' }, 'All out');
  const dueBadge = (l) => l.returned_on ? h('span', { class: 'badge' }, 'Back ' + l.returned_on.slice(5)) : l.due_on < todayStr() ? h('span', { class: 'badge bad' }, l.days_late + 'd late') : l.due_on === todayStr() ? h('span', { class: 'badge warn' }, 'Due today') : h('span', { class: 'badge' }, 'Due ' + l.due_on.slice(5));
  const owed = (l) => l.fine_cents - l.fine_paid_cents;

  async function act(fn, msg) { try { const r = await fn(); if (msg) toast(typeof msg === 'function' ? msg(r) : msg); render(); } catch (e) { toast(e.message); } }
  function payDialog(l) {
    let dlg;
    const f = form([h('p', {}, l.member_name + ' owes ' + money(owed(l)) + ' for "' + l.title + '".'), field('Amount received', 'amount', { type: 'number', mode: 'decimal', step: '0.01', min: '0.01', value: (owed(l) / 100).toFixed(2), required: true })],
      async (v) => { await api('POST', '/loans/' + l.id + '/pay', { amount_cents: Math.round(Number(v.amount) * 100) }); dlg.close(); toast('Payment saved'); render(); }, 'Save payment', cancelBtn({ close: () => dlg.close() }));
    dlg = modal('Collect fine', f);
  }
  function loanRow(l, opts = {}) {
    const open = !l.returned_on;
    const lost = (ev) => { if (confirm('Mark this copy as lost? The loan closes and the copy leaves the shelf.')) act(() => api('POST', '/loans/' + l.id + '/return', { lost: true }), 'Marked lost'); };
    return h('div', { class: 'item' },
      h('div', { class: 'main' }, h('a', { class: 't', href: '#/book/' + l.book_id }, l.title),
        h('div', { class: 'muted small' }, (opts.noMember ? '' : l.member_name + ' (' + l.member_no + ') · ') + l.barcode + ' · out ' + l.loaned_on.slice(5) + (l.renewals ? ' · renewed ' + l.renewals + 'x' : '')),
        canWrite() && open ? h('div', { class: 'actions', style: 'margin-top:8px' },
          h('button', { class: 'btn sm', onclick: () => act(() => api('POST', '/loans/' + l.id + '/return', {}), (r) => r.fine_cents ? 'Returned. Fine ' + money(r.fine_cents) : 'Returned') }, 'Return'),
          h('button', { class: 'btn sm alt', onclick: () => act(() => api('POST', '/loans/' + l.id + '/renew', {}), (r) => 'Renewed to ' + r.due_on) }, 'Renew'),
          h('button', { class: 'btn sm danger', onclick: lost }, 'Lost')) : null,
        canWrite() && owed(l) > 0 ? h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn sm', onclick: () => payDialog(l) }, 'Collect ' + money(owed(l)))) : null),
      h('div', { class: 'actions', style: 'flex-direction:column;align-items:flex-end' }, dueBadge(l), owed(l) > 0 ? h('span', { class: 'badge bad' }, 'Owes ' + money(owed(l))) : null));
  }

  function checkoutDialog(pre) {
    let dlg;
    const f = form([field('Member number', 'member_no', { value: pre && pre.member_no, required: true, max: 30 }), field('Book barcode', 'barcode', { value: pre && pre.barcode, required: true, max: 40 }),
      field('Days', 'days', { type: 'number', mode: 'numeric', min: 1, step: 1, value: '14' })],
    async (v) => {
      const r = await api('GET', '/members?active=1&q=' + encodeURIComponent(v.member_no.trim()));
      const m = r.members.find((x) => x.member_no.toLowerCase() === v.member_no.trim().toLowerCase());
      if (!m) throw new Error('No active member has number ' + v.member_no.trim());
      const out = await api('POST', '/loans', { member_id: m.id, barcode: v.barcode.trim(), days: Number(v.days) || 14 });
      dlg.close(); toast('Loaned to ' + m.name + ', due ' + out.due_on); render();
    }, 'Check out', cancelBtn({ close: () => dlg.close() }));
    dlg = modal('Check out a book', f);
  }

  async function viewDashboard() {
    const [d, o] = await Promise.all([api('GET', '/dashboard?today=' + todayStr()), api('GET', '/loans?status=overdue&today=' + todayStr())]);
    const stats = h('div', { class: 'stats' }, stat(d.on_loan, 'Books out'), stat(d.overdue, 'Overdue', d.overdue ? 'neg' : ''), stat(d.due_today, 'Due today'), stat(money(d.fines_due), 'Fines owed', d.fines_due ? 'neg' : ''), stat(d.available + ' / ' + d.copies, 'Copies on shelf'), stat(d.loans_month, 'Loans this month'));
    const late = h('div', { class: 'card' }, h('h2', {}, 'Overdue'), o.loans.length ? o.loans.slice(0, 10).map((l) => loanRow(l)) : h('p', { class: 'muted' }, 'Nothing is overdue.'));
    const top = h('div', { class: 'card' }, h('h2', {}, 'Most borrowed'), d.top.length ? d.top.map((b) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/book/' + b.id }, b.title), h('div', { class: 'muted small' }, b.author)), h('span', { class: 'badge' }, b.loans + (b.loans === 1 ? ' loan' : ' loans')))) : h('p', { class: 'muted' }, 'No loans yet.'));
    shell('dashboard', [h('div', { class: 'row sp' }, h('h1', {}, 'Desk'), canWrite() ? h('button', { class: 'btn', onclick: () => checkoutDialog() }, 'Check out') : null), stats, late, top]);
  }

  function bookDialog(x) {
    let dlg;
    const f = form([field('Title', 'title', { value: x && x.title, required: true, max: 160 }), field('Author', 'author', { value: x && x.author, required: true, max: 120 }), field('ISBN (optional)', 'isbn', { value: x && x.isbn, max: 20 }),
      field('Category', 'category', { value: x && x.category, max: 60 }), field('Shelf', 'shelf', { value: x && x.shelf, max: 40 }), x ? null : field('Copies', 'copies', { type: 'number', mode: 'numeric', min: 0, step: 1, value: '1' })],
    async (v) => {
      if (x) await api('PATCH', '/books/' + x.id, v); else { const r = await api('POST', '/books', Object.assign({}, v, { copies: Number(v.copies) })); location.hash = '#/book/' + r.id; }
      dlg.close(); toast('Saved'); render();
    }, 'Save', cancelBtn({ close: () => dlg.close() }));
    dlg = modal(x ? 'Edit book' : 'New book', f);
  }

  async function viewBooks() {
    const q = h('input', { type: 'search', placeholder: 'Title, author, ISBN or barcode', 'aria-label': 'Search books', class: 'grow' });
    const av = h('select', { 'aria-label': 'Availability' }, [['', 'All books'], ['1', 'In now']].map(([v, t]) => h('option', { value: v }, t)));
    const list = h('div', { class: 'card' });
    async function load() {
      const p = new URLSearchParams(); if (q.value.trim()) p.set('q', q.value.trim()); if (av.value) p.set('available', '1');
      const r = await api('GET', '/books?' + p);
      list.replaceChildren(...(r.books.length ? r.books.map((b) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/book/' + b.id }, b.title), h('div', { class: 'muted small' }, [b.author, b.category, b.shelf && 'Shelf ' + b.shelf].filter(Boolean).join(' · '))), availBadge(b))) : [h('p', { class: 'muted' }, 'No books match.')]));
    }
    let t; const go = () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message)), 200); };
    q.addEventListener('input', go); av.addEventListener('change', go);
    shell('books', [h('div', { class: 'row sp' }, h('h1', {}, 'Books'), canWrite() ? h('button', { class: 'btn', onclick: () => bookDialog() }, 'New book') : null), h('div', { class: 'row', style: 'margin-bottom:12px' }, q, av), list]);
    await load();
  }

  async function viewBook(id) {
    const r = await api('GET', '/books/' + id);
    const b = r.book;
    const move = (c, status) => act(() => api('PATCH', '/copies/' + c.id, { status }), 'Saved');
    const info = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('div', {}, h('h1', { style: 'margin-bottom:4px' }, b.title), h('div', { class: 'muted' }, b.author)), availBadge(b)),
      h('div', { class: 'muted small' }, [b.isbn && 'ISBN ' + b.isbn, b.category, b.shelf && 'Shelf ' + b.shelf].filter(Boolean).join(' · ')),
      canWrite() ? h('div', { class: 'actions', style: 'margin-top:10px' }, h('button', { class: 'btn sm alt', onclick: () => bookDialog(b) }, 'Edit'),
        h('button', { class: 'btn sm alt', onclick: () => act(() => api('POST', '/books/' + id + '/copies', { count: 1 }), 'Copy added') }, 'Add a copy')) : null);
    const STAT = { available: ['On shelf', 'ok'], loaned: ['Out', 'warn'], lost: ['Lost', 'bad'], retired: ['Retired', ''] };
    const copies = h('div', { class: 'card' }, h('h2', {}, 'Copies'), r.copies.map((c) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, c.barcode), c.status === 'loaned' ? h('div', { class: 'muted small' }, c.member_name + ' · due ' + c.due_on) : null),
      h('span', { class: 'badge ' + STAT[c.status][1] }, STAT[c.status][0]),
      canWrite() && c.status === 'available' ? h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => move(c, 'lost') }, 'Lost'), h('button', { class: 'btn sm alt', onclick: () => { if (confirm('Retire ' + c.barcode + '? It leaves the collection.')) move(c, 'retired'); } }, 'Retire')) : null,
      canWrite() && c.status === 'lost' ? h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => move(c, 'available') }, 'Found')) : null)));
    const hist = h('div', { class: 'card' }, h('h2', {}, 'Loan history'), r.history.length ? r.history.map((x) => h('div', { class: 'item small' }, h('div', { class: 'main' }, x.member_name, h('div', { class: 'muted' }, x.barcode + ' · ' + x.loaned_on + (x.returned_on ? ' to ' + x.returned_on : ' (out)'))))) : h('p', { class: 'muted' }, 'Never borrowed.'));
    shell('books', [h('p', {}, h('a', { href: '#/books' }, 'All books')), info, copies, hist]);
  }

  function memberDialog(x) {
    let dlg;
    const f = form([field('Member number', 'member_no', { value: x && x.member_no, required: true, max: 30 }), field('Name', 'name', { value: x && x.name, required: true, max: 100 }),
      field('Type', 'kind', { options: Object.keys(KIND).map((k) => [k, KIND[k]]), value: x ? x.kind : 'student' }), field('Class', 'class_name', { value: x && x.class_name, max: 40 }),
      field('Phone', 'phone', { type: 'tel', mode: 'tel', value: x && x.phone, max: 30 }), x ? field('Status', 'active', { options: [['1', 'Active'], ['0', 'Disabled']], value: x.active ? '1' : '0' }) : null],
    async (v) => {
      if (x) await api('PATCH', '/members/' + x.id, Object.assign({}, v, { active: v.active === '1' })); else { const r = await api('POST', '/members', v); location.hash = '#/member/' + r.id; }
      dlg.close(); toast('Saved'); render();
    }, 'Save', cancelBtn({ close: () => dlg.close() }));
    dlg = modal(x ? 'Edit member' : 'New member', f);
  }

  async function viewMembers() {
    const q = h('input', { type: 'search', placeholder: 'Name, number or class', 'aria-label': 'Search members', class: 'grow' });
    const list = h('div', { class: 'card' });
    async function load() {
      const r = await api('GET', '/members?q=' + encodeURIComponent(q.value.trim()));
      list.replaceChildren(...(r.members.length ? r.members.map((m) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/member/' + m.id }, m.name), h('div', { class: 'muted small' }, [m.member_no, KIND[m.kind], m.class_name].filter(Boolean).join(' · '))),
        h('div', { class: 'actions' }, m.fines_due > 0 ? h('span', { class: 'badge bad' }, 'Owes ' + money(m.fines_due)) : null, m.active ? h('span', { class: 'badge' }, m.open_loans + ' out') : h('span', { class: 'badge bad' }, 'Disabled')))) : [h('p', { class: 'muted' }, 'No members match.')]));
    }
    let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message)), 200); });
    shell('members', [h('div', { class: 'row sp' }, h('h1', {}, 'Members'), canWrite() ? h('button', { class: 'btn', onclick: () => memberDialog() }, 'New member') : null), h('div', { class: 'row', style: 'margin-bottom:12px' }, q), list]);
    await load();
  }

  async function viewMember(id) {
    const r = await api('GET', '/members/' + id);
    const m = r.member;
    const open = r.loans.filter((l) => !l.returned_on), past = r.loans.filter((l) => l.returned_on);
    const info = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('div', {}, h('h1', { style: 'margin-bottom:4px' }, m.name), h('div', { class: 'muted' }, [m.member_no, KIND[m.kind], m.class_name].filter(Boolean).join(' · '))), m.active ? null : h('span', { class: 'badge bad' }, 'Disabled')),
      m.phone ? h('p', {}, h('a', { href: 'tel:' + m.phone }, m.phone)) : null,
      h('div', { class: 'muted small' }, m.open_loans + ' of ' + m.limit + ' books out' + (m.fines_due ? ' · owes ' + money(m.fines_due) : '')),
      canWrite() ? h('div', { class: 'actions', style: 'margin-top:10px' }, m.active ? h('button', { class: 'btn sm', onclick: () => checkoutDialog({ member_no: m.member_no }) }, 'Check out') : null, h('button', { class: 'btn sm alt', onclick: () => memberDialog(m) }, 'Edit')) : null);
    const cur = h('div', { class: 'card' }, h('h2', {}, 'Books out'), open.length ? open.map((l) => loanRow(l, { noMember: true })) : h('p', { class: 'muted' }, 'No books out.'));
    const fines = past.filter((l) => owed(l) > 0);
    const fcard = fines.length ? h('div', { class: 'card' }, h('h2', {}, 'Fines'), fines.map((l) => loanRow(l, { noMember: true }))) : null;
    const hist = h('div', { class: 'card' }, h('h2', {}, 'History'), past.length ? past.slice(0, 30).map((l) => h('div', { class: 'item small' }, h('div', { class: 'main' }, h('a', { href: '#/book/' + l.book_id }, l.title), h('div', { class: 'muted' }, l.loaned_on + ' to ' + l.returned_on)), l.fine_cents ? h('span', { class: 'badge ' + (owed(l) ? 'bad' : '') }, 'Fine ' + money(l.fine_cents)) : null)) : h('p', { class: 'muted' }, 'Nothing returned yet.'));
    shell('members', [h('p', {}, h('a', { href: '#/members' }, 'All members')), info, cur, fcard, hist]);
  }

  async function viewLoans(status) {
    status = status || 'open';
    const TABS = [['open', 'Out'], ['overdue', 'Overdue'], ['fines', 'Fines'], ['returned', 'Returned']];
    const q = h('input', { type: 'search', placeholder: 'Book, member or barcode', 'aria-label': 'Search loans', class: 'grow' });
    const list = h('div', { class: 'card' });
    async function load() {
      const p = new URLSearchParams({ status, today: todayStr() }); if (q.value.trim()) p.set('q', q.value.trim());
      const r = await api('GET', '/loans?' + p);
      list.replaceChildren(...(r.loans.length ? r.loans.map((l) => loanRow(l)) : [h('p', { class: 'muted' }, 'Nothing here.')]));
    }
    let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message)), 200); });
    shell('loans', [h('div', { class: 'row sp' }, h('h1', {}, 'Loans'), canWrite() ? h('button', { class: 'btn', onclick: () => checkoutDialog() }, 'Check out') : null),
      h('div', { class: 'tabs' }, TABS.map(([k, t2]) => h('a', { href: '#/loans/' + k, class: k === status ? 'on' : '' }, t2))), h('div', { class: 'row', style: 'margin-bottom:12px' }, q), list]);
    await load();
  }

  async function viewTeam() {
    const [u, a] = await Promise.all([api('GET', '/users'), api('GET', '/audit')]);
    const rows = u.users.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, x.name), h('div', { class: 'muted small' }, x.username + ' · ' + x.role)), x.active ? null : h('span', { class: 'badge bad' }, 'Disabled'), h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => userDialog(x) }, 'Edit'))));
    const log = h('div', { class: 'card' }, h('h2', {}, 'Recent activity'), a.audit.slice(0, 40).map((e) => h('div', { class: 'item small' }, h('div', { class: 'main' }, (e.username || 'system') + ' ' + e.action + ' ' + e.entity + (e.entity_id ? ' #' + e.entity_id : ''), e.detail ? h('span', { class: 'muted' }, ' · ' + e.detail) : null), h('div', { class: 'muted' }, e.ts.slice(0, 16).replace('T', ' ')))));
    shell('team', [h('div', { class: 'row sp' }, h('h1', {}, 'Team'), h('button', { class: 'btn', onclick: () => userDialog() }, 'Add user')), h('div', { class: 'card' }, rows), log]);
  }
  function userDialog(x) {
    let dlg;
    const f = form([field('Name', 'name', { value: x && x.name, required: true, max: 80 }), x ? null : field('Username', 'username', { required: true, max: 40 }),
      field('Role', 'role', { options: [['staff', 'Librarian'], ['viewer', 'Viewer (read only)'], ['admin', 'Admin']], value: x ? x.role : 'staff' }),
      x ? field('Status', 'active', { options: [['1', 'Active'], ['0', 'Disabled']], value: x.active ? '1' : '0' }) : null,
      field(x ? 'New password (leave empty to keep)' : 'Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' })],
    async (v) => {
      if (x) { const body = { name: v.name, role: v.role, active: v.active === '1' }; if (v.password) body.password = v.password; await api('PATCH', '/users/' + x.id, body); } else await api('POST', '/users', v);
      dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(x ? 'Edit user' : 'Add user', f);
  }

  function viewAccount() {
    const u = session.user;
    const pw = form([field('Current password', 'current_password', { type: 'password', auto: 'current-password' }), field('New password (8+ characters)', 'new_password', { type: 'password', auto: 'new-password' })],
      async (v) => { await api('POST', '/password', v); toast('Password changed'); pw.reset(); }, 'Change password');
    const dl = (kind) => h('button', { class: 'btn alt', onclick: async () => {
      try { const res = await api('GET', '/export/' + kind, undefined, true); const blob = await res.blob(); const a = h('a', { href: URL.createObjectURL(blob), download: 'library-' + kind + '.csv' }); document.body.append(a); a.click(); a.remove(); } catch (e) { toast(e.message); }
    } }, kind[0].toUpperCase() + kind.slice(1));
    shell('account', [h('h1', {}, 'Account'), h('div', { class: 'card' }, h('p', {}, u.name + ' · ' + u.role + ' · ' + u.username)), h('div', { class: 'card' }, h('h2', {}, 'Change password'), pw),
      h('div', { class: 'card' }, h('h2', {}, 'Export CSV'), h('div', { class: 'row' }, dl('books'), dl('members'), dl('loans'), dl('payments'))),
      h('button', { class: 'btn danger', onclick: () => { save(null); render(); } }, 'Sign out')]);
  }

  // ---------- router ----------
  let busy = 0;
  async function render() {
    const n = ++busy;
    document.querySelectorAll('dialog').forEach((d) => d.close());
    if (!session) return authScreen();
    const parts = (location.hash.replace(/^#\//, '') || 'dashboard').split('/');
    try {
      switch (parts[0]) {
        case 'books': await viewBooks(); break;
        case 'book': await viewBook(parts[1]); break;
        case 'members': await viewMembers(); break;
        case 'member': await viewMember(parts[1]); break;
        case 'loans': await viewLoans(parts[1]); break;
        case 'team': if (session.user.role !== 'admin') throw new Error('Not available for your role'); await viewTeam(); break;
        case 'account': viewAccount(); break;
        default: await viewDashboard();
      }
    } catch (e) {
      if (n !== busy || !session) return;
      shell('dashboard', [h('div', { class: 'err' }, e.message), h('a', { href: '#/dashboard' }, 'Back to desk')]);
    }
  }
  window.addEventListener('hashchange', render);
  render();
})();
