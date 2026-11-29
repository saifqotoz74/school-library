'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const SCHEMA = require('./schema');
const pbkdf2 = promisify(crypto.pbkdf2);

const ITER = 120000;
const SESSION_HOURS = 12;
const ROLES = ['admin', 'staff', 'viewer'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

async function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = await pbkdf2(pw, salt, ITER, 32, 'sha256');
  return ['pbkdf2', ITER, salt.toString('base64'), h.toString('base64')].join('$');
}
async function checkPw(pw, stored) {
  const [kind, it, salt, hash] = String(stored).split('$');
  if (kind !== 'pbkdf2') return false;
  const h = await pbkdf2(pw, Buffer.from(salt, 'base64'), Number(it), 32, 'sha256');
  const a = Buffer.from(hash, 'base64');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}
function sign(secret, payload) {
  const body = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(secret, token) {
  if (typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function str(v, name, { max = 200, required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(name + ' must be text');
  v = v.trim();
  if (required && !v) throw bad(name + ' is required');
  if (v.length > max) throw bad(name + ' is too long');
  return v;
}
function int(v, name, { min = 0, max = 1e9, required = true } = {}) {
  if (v === undefined || v === null || v === '') { if (required) throw bad(name + ' is required'); return null; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(name + ' is invalid');
  return n;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function date(v, name, required = true) {
  if (!v && !required) return '';
  if (typeof v !== 'string' || !DATE_RE.test(v) || isNaN(Date.parse(v + 'T00:00:00Z'))) throw bad(name + ' must be YYYY-MM-DD');
  return v;
}
function addMinutes(local, minutes) {
  const d = new Date(local + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(cols, rows) {
  return '\ufeff' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}
const money = (c) => (c / 100).toFixed(2);

function need(user, roles) {
  if (!user) throw new HttpError(401, 'Sign in required');
  if (!roles.includes(user.role)) throw new HttpError(403, 'Your role cannot do this');
}

// ---------- app ----------
function createApp(db, { secret, setupKey = '' }) {
  if (!secret || secret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
  let ready = null;
  const init = () => (ready ||= (async () => { for (const s of SCHEMA) await db.query(s); })().catch((e) => { ready = null; throw e; }));

  async function audit(user, action, entity, entityId, detail = '') {
    try { await db.query('INSERT INTO audit(ts,user_id,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)', [nowIso(), user ? user.id : null, action, entity, entityId, detail]); } catch { /* audit must not break the request */ }
  }
  const one = async (sql, args) => (await db.query(sql, args)).rows[0] || null;

  async function authenticate(headers) {
    const h = headers.authorization || headers.Authorization || '';
    const m = /^Bearer (.+)$/.exec(h);
    if (!m) return null;
    const p = verify(secret, m[1]);
    if (!p) return null;
    const u = await one('SELECT id, username, name, role, active FROM users WHERE id = ?', [p.uid]);
    if (!u || !u.active) return null;
    return u;
  }
  const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active });
  const sessionFor = (u) => ({ token: sign(secret, { uid: u.id, exp: Date.now() + SESSION_HOURS * 3600e3 }), user: publicUser(u) });

  function validatePassword(pw) {
    if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters');
    if (pw.length > 200) throw bad('Password is too long');
  }
  function validateUsername(u) {
    u = str(u, 'username', { required: true, max: 40 }).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw bad('Username: 3 to 40 letters, numbers, dot, dash or underscore');
    return u;
  }

  const routes = [];
  const route = (method, pattern, roles, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), roles, fn });

  // ----- public -----
  route('GET', '/health', null, async () => ({ ok: true }));
  route('GET', '/setup-status', null, async () => {
    const r = await one('SELECT COUNT(*) AS n FROM users');
    return { needs_setup: r.n === 0, needs_key: !!setupKey };
  });
  route('POST', '/setup', null, async ({ body }) => {
    if (setupKey) {
      const a = Buffer.from(String(body.setup_key || '')), b = Buffer.from(setupKey);
      if (a.length !== b.length || !require('node:crypto').timingSafeEqual(a, b)) throw new HttpError(403, 'Setup key is wrong');
    }
    const name = str(body.name, 'name', { required: true, max: 80 });
    const username = validateUsername(body.username);
    validatePassword(body.password);
    const pw = await hashPw(body.password);
    const r = await db.query(
      "INSERT INTO users(username,name,role,pw,active,created_at) SELECT ?,?,'admin',?,1,? WHERE NOT EXISTS (SELECT 1 FROM users)",
      [username, name, pw, nowIso()]);
    if (!r.changes) throw new HttpError(409, 'Setup is already done');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    await audit(u, 'setup', 'user', u.id);
    return sessionFor(u);
  });
  route('POST', '/login', null, async ({ body }) => {
    const username = str(body.username, 'username', { required: true, max: 40 }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const att = await one('SELECT * FROM login_attempts WHERE username = ?', [username]);
    if (att && att.locked_until && att.locked_until > nowIso()) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    // run the hash even for unknown users so timing does not reveal them
    const ok = u ? await checkPw(password, u.pw) : (await checkPw(password, 'pbkdf2$1000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!ok || !u.active) {
      const fails = (att ? att.fails : 0) + 1;
      const lock = fails >= 5 ? new Date(Date.now() + 10 * 60e3).toISOString() : '';
      await db.query('INSERT INTO login_attempts(username,fails,locked_until) VALUES (?,?,?) ON CONFLICT(username) DO UPDATE SET fails=excluded.fails, locked_until=excluded.locked_until', [username, lock ? 0 : fails, lock]);
      throw new HttpError(401, 'Wrong username or password');
    }
    await db.query('DELETE FROM login_attempts WHERE username = ?', [username]);
    await audit(u, 'login', 'user', u.id);
    return sessionFor(u);
  });

  // ----- any signed in user -----
  const ALL = ROLES;
  route('GET', '/me', ALL, async ({ user }) => publicUser(user));
  route('POST', '/password', ALL, async ({ user, body }) => {
    validatePassword(body.new_password);
    const u = await one('SELECT * FROM users WHERE id = ?', [user.id]);
    if (!(await checkPw(String(body.current_password || ''), u.pw))) throw new HttpError(403, 'Current password is wrong');
    await db.query('UPDATE users SET pw = ? WHERE id = ?', [await hashPw(body.new_password), user.id]);
    await audit(user, 'password_change', 'user', user.id);
    return { ok: true };
  });

  // ----- users (admin) -----
  route('GET', '/users', ['admin'], async () => ({ users: (await db.query('SELECT id, username, name, role, active, created_at FROM users ORDER BY name')).rows }));
  route('POST', '/users', ['admin'], async ({ user, body }) => {
    const username = validateUsername(body.username);
    const name = str(body.name, 'name', { required: true, max: 80 });
    if (!ROLES.includes(body.role)) throw bad('role is invalid');
    validatePassword(body.password);
    try {
      const r = await db.query('INSERT INTO users(username,name,role,pw,active,created_at) VALUES (?,?,?,?,1,?)', [username, name, body.role, await hashPw(body.password), nowIso()]);
      await audit(user, 'create', 'user', r.lastId, username + ' as ' + body.role);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'That username is taken'); throw e; }
  });
  route('PATCH', '/users/:id', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const target = await one('SELECT * FROM users WHERE id = ?', [id]);
    if (!target) throw new HttpError(404, 'User not found');
    const sets = [], args = [];
    if (body.name !== undefined) { sets.push('name = ?'); args.push(str(body.name, 'name', { required: true, max: 80 })); }
    if (body.role !== undefined) { if (!ROLES.includes(body.role)) throw bad('role is invalid'); sets.push('role = ?'); args.push(body.role); }
    if (body.active !== undefined) { sets.push('active = ?'); args.push(body.active ? 1 : 0); }
    if (body.password !== undefined) { validatePassword(body.password); sets.push('pw = ?'); args.push(await hashPw(body.password)); }
    if (!sets.length) throw bad('Nothing to change');
    // never lock the library out: keep at least one active admin
    const demotes = (body.role !== undefined && body.role !== 'admin') || body.active === false || body.active === 0;
    if (target.role === 'admin' && target.active && demotes) {
      const r = await one("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND active=1 AND id <> ?", [id]);
      if (r.n === 0) throw new HttpError(409, 'There must be at least one active admin');
    }
    await db.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', [...args, id]);
    await audit(user, 'update', 'user', id, Object.keys(body).filter((k) => k !== 'password').join(',') + (body.password ? ',password' : ''));
    return { ok: true };
  });


  // ----- library rules -----
  const todayUtc = () => new Date().toISOString().slice(0, 10);
  const FINE_PER_DAY = 100;          // cents per day late
  const LOAN_DAYS = 14, RENEW_DAYS = 14, MAX_RENEWALS = 2;
  const LIMITS = { student: 3, teacher: 8, staff: 5 };
  const KINDS = Object.keys(LIMITS);
  const dayNum = (d) => Date.parse(d + 'T00:00:00Z') / 86400e3;
  const addDays = (d, n) => new Date((dayNum(d) + n) * 86400e3).toISOString().slice(0, 10);
  const like = (q) => '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const optDate = (v, name, lo, hi) => {
    if (v === undefined || v === null || v === '') return null;
    const d = date(v, name);
    if (d < lo || d > hi) throw bad(name + ' must be between ' + lo + ' and ' + hi);
    return d;
  };
  function isbn(v) {
    v = str(v, 'isbn', { max: 20 }).replace(/[-\s]/g, '').toUpperCase();
    if (v && !/^(\d{9}[\dX]|\d{13})$/.test(v)) throw bad('ISBN must have 10 or 13 digits');
    return v;
  }
  const barcode = (bookId, n) => 'B' + String(bookId).padStart(4, '0') + '-' + String(n).padStart(2, '0');
  async function addCopies(bookId, count) {
    const have = (await one('SELECT COUNT(*) AS n FROM copies WHERE book_id = ?', [bookId])).n;
    const ids = [];
    for (let i = 1; i <= count; i++) {
      try { ids.push((await db.query("INSERT INTO copies(book_id,barcode,status,created_at) VALUES (?,?,'available',?)", [bookId, barcode(bookId, have + i), nowIso()])).lastId); }
      catch (e) { if (e.unique) throw new HttpError(409, 'Another librarian added copies at the same time. Try again.'); throw e; }
    }
    return ids;
  }

  // ----- books and copies -----
  const B_SQL = `SELECT b.*,
    (SELECT COUNT(*) FROM copies c WHERE c.book_id = b.id AND c.status <> 'retired') AS copies_total,
    (SELECT COUNT(*) FROM copies c WHERE c.book_id = b.id AND c.status = 'available') AS copies_available FROM books b`;
  route('GET', '/books', ALL, async ({ query }) => {
    const where = [], args = [];
    const q = str(query.q, 'q', { max: 100 });
    if (q) { where.push("(b.title LIKE ? ESCAPE '\\' OR b.author LIKE ? ESCAPE '\\' OR b.isbn LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM copies c WHERE c.book_id = b.id AND c.barcode LIKE ? ESCAPE '\\'))"); args.push(like(q), like(q), like(q), like(q)); }
    if (query.category) { where.push('b.category = ?'); args.push(str(query.category, 'category', { max: 60 })); }
    let sql = B_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY b.title LIMIT 300';
    if (query.available === '1') sql = 'SELECT * FROM (' + B_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ') WHERE copies_available > 0 ORDER BY title LIMIT 300';
    return { books: (await db.query(sql, args)).rows };
  });
  route('GET', '/categories', ALL, async () => ({ categories: (await db.query("SELECT DISTINCT category FROM books WHERE category <> '' ORDER BY category")).rows.map((r) => r.category) }));
  const bookFields = (body) => ({
    title: str(body.title, 'title', { required: true, max: 160 }), author: str(body.author, 'author', { required: true, max: 120 }),
    isbn: isbn(body.isbn), category: str(body.category, 'category', { max: 60 }), shelf: str(body.shelf, 'shelf', { max: 40 })
  });
  const dupIsbn = (e) => { if (e.unique) throw new HttpError(409, 'A book with that ISBN already exists'); throw e; };
  route('POST', '/books', ['admin', 'staff'], async ({ user, body }) => {
    const f = bookFields(body);
    const copies = body.copies === undefined || body.copies === '' ? 1 : int(body.copies, 'copies', { min: 0, max: 50 });
    let id;
    try { id = (await db.query('INSERT INTO books(title,author,isbn,category,shelf,created_at) VALUES (?,?,?,?,?,?)', [f.title, f.author, f.isbn, f.category, f.shelf, nowIso()])).lastId; } catch (e) { dupIsbn(e); }
    await addCopies(id, copies);
    await audit(user, 'create', 'book', id, f.title + ' x' + copies);
    return { id };
  });
  route('GET', '/books/:id', ALL, async ({ params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const book = await one(B_SQL + ' WHERE b.id = ?', [id]);
    if (!book) throw new HttpError(404, 'Book not found');
    const copies = (await db.query(`SELECT c.*, l.id AS loan_id, l.due_on, m.name AS member_name FROM copies c
      LEFT JOIN loans l ON l.copy_id = c.id AND l.returned_on = '' LEFT JOIN members m ON m.id = l.member_id WHERE c.book_id = ? ORDER BY c.id`, [id])).rows;
    const history = (await db.query(`SELECT l.id, l.loaned_on, l.due_on, l.returned_on, c.barcode, m.name AS member_name FROM loans l JOIN copies c ON c.id = l.copy_id
      JOIN members m ON m.id = l.member_id WHERE c.book_id = ? ORDER BY l.id DESC LIMIT 30`, [id])).rows;
    return { book, copies, history };
  });
  route('PATCH', '/books/:id', ['admin', 'staff'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    if (!(await one('SELECT id FROM books WHERE id = ?', [id]))) throw new HttpError(404, 'Book not found');
    const f = bookFields(body);
    try { await db.query('UPDATE books SET title=?, author=?, isbn=?, category=?, shelf=? WHERE id=?', [f.title, f.author, f.isbn, f.category, f.shelf, id]); } catch (e) { dupIsbn(e); }
    await audit(user, 'update', 'book', id, f.title);
    return { ok: true };
  });
  route('POST', '/books/:id/copies', ['admin', 'staff'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    if (!(await one('SELECT id FROM books WHERE id = ?', [id]))) throw new HttpError(404, 'Book not found');
    const count = int(body.count, 'count', { min: 1, max: 50 });
    const ids = await addCopies(id, count);
    await audit(user, 'add_copies', 'book', id, String(count));
    return { ids };
  });
  const COPY_MOVES = { available: ['lost', 'retired'], lost: ['available', 'retired'] };
  route('PATCH', '/copies/:id', ['admin', 'staff'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const c = await one('SELECT * FROM copies WHERE id = ?', [id]);
    if (!c) throw new HttpError(404, 'Copy not found');
    if (c.status === 'loaned') throw new HttpError(409, 'This copy is on loan. Return it first.');
    if (!(COPY_MOVES[c.status] || []).includes(body.status)) throw bad('A ' + c.status + ' copy cannot become ' + body.status);
    const r = await db.query('UPDATE copies SET status = ? WHERE id = ? AND status = ?', [body.status, id, c.status]);
    if (!r.changes) throw new HttpError(409, 'Someone else changed this copy. Reload.');
    await audit(user, 'copy_' + body.status, 'copy', id, c.barcode);
    return { ok: true };
  });

  // ----- members -----
  const M_SQL = `SELECT m.*,
    (SELECT COUNT(*) FROM loans l WHERE l.member_id = m.id AND l.returned_on = '') AS open_loans,
    (SELECT COALESCE(SUM(l.fine_cents - l.fine_paid_cents), 0) FROM loans l WHERE l.member_id = m.id) AS fines_due FROM members m`;
  const memberFields = (body) => {
    const kind = body.kind === undefined ? 'student' : body.kind;
    if (!KINDS.includes(kind)) throw bad('kind is invalid');
    return { member_no: str(body.member_no, 'member number', { required: true, max: 30 }), name: str(body.name, 'name', { required: true, max: 100 }), kind, class_name: str(body.class_name, 'class', { max: 40 }), phone: str(body.phone, 'phone', { max: 30 }) };
  };
  route('GET', '/members', ALL, async ({ query }) => {
    const q = str(query.q, 'q', { max: 100 });
    const where = [], args = [];
    if (q) { where.push("(m.name LIKE ? ESCAPE '\\' OR m.member_no LIKE ? ESCAPE '\\' OR m.class_name LIKE ? ESCAPE '\\')"); args.push(like(q), like(q), like(q)); }
    if (query.active === '1') where.push('m.active = 1');
    return { members: (await db.query(M_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY m.name LIMIT 300', args)).rows };
  });
  route('POST', '/members', ['admin', 'staff'], async ({ user, body }) => {
    const f = memberFields(body);
    try {
      const r = await db.query('INSERT INTO members(member_no,name,kind,class_name,phone,active,created_at) VALUES (?,?,?,?,?,1,?)', [f.member_no, f.name, f.kind, f.class_name, f.phone, nowIso()]);
      await audit(user, 'create', 'member', r.lastId, f.member_no);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'That member number is already used'); throw e; }
  });
  route('GET', '/members/:id', ALL, async ({ params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const member = await one(M_SQL + ' WHERE m.id = ?', [id]);
    if (!member) throw new HttpError(404, 'Member not found');
    const loans = withLate((await db.query(L_SQL + ' WHERE l.member_id = ? ORDER BY l.id DESC LIMIT 100', [id])).rows, todayUtc());
    return { member: Object.assign(member, { limit: LIMITS[member.kind] }), loans };
  });
  route('PATCH', '/members/:id', ['admin', 'staff'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const m = await one(M_SQL + ' WHERE m.id = ?', [id]);
    if (!m) throw new HttpError(404, 'Member not found');
    const f = memberFields(body);
    const active = body.active === undefined ? m.active : body.active ? 1 : 0;
    if (!active && m.open_loans > 0) throw new HttpError(409, 'This member still has books out');
    try { await db.query('UPDATE members SET member_no=?, name=?, kind=?, class_name=?, phone=?, active=? WHERE id=?', [f.member_no, f.name, f.kind, f.class_name, f.phone, active, id]); }
    catch (e) { if (e.unique) throw new HttpError(409, 'That member number is already used'); throw e; }
    await audit(user, 'update', 'member', id, f.member_no);
    return { ok: true };
  });

  // ----- loans, returns, renewals, fines -----
  const L_SQL = `SELECT l.*, c.barcode, b.id AS book_id, b.title, b.author, m.name AS member_name, m.member_no, m.class_name
    FROM loans l JOIN copies c ON c.id = l.copy_id JOIN books b ON b.id = c.book_id JOIN members m ON m.id = l.member_id`;
  const withLate = (rows, today) => rows.map((l) => {
    if (l.returned_on) return l;
    const late = Math.max(0, dayNum(today) - dayNum(l.due_on));
    return Object.assign(l, { days_late: late, fine_so_far: late * FINE_PER_DAY });
  });
  route('GET', '/loans', ALL, async ({ query }) => {
    const today = date(query.today || todayUtc(), 'today');
    const where = [], args = [];
    const st = query.status || 'open';
    if (st === 'open') where.push("l.returned_on = ''");
    else if (st === 'overdue') { where.push("l.returned_on = '' AND l.due_on < ?"); args.push(today); }
    else if (st === 'returned') where.push("l.returned_on <> ''");
    else if (st === 'fines') where.push('l.fine_cents > l.fine_paid_cents');
    else if (st !== 'all') throw bad('status is invalid');
    if (query.member_id) { where.push('l.member_id = ?'); args.push(int(query.member_id, 'member_id', { min: 1 })); }
    const q = str(query.q, 'q', { max: 100 });
    if (q) { where.push("(b.title LIKE ? ESCAPE '\\' OR m.name LIKE ? ESCAPE '\\' OR c.barcode LIKE ? ESCAPE '\\' OR m.member_no LIKE ? ESCAPE '\\')"); args.push(like(q), like(q), like(q), like(q)); }
    const order = st === 'open' || st === 'overdue' ? 'l.due_on, l.id' : 'l.id DESC';
    return { loans: withLate((await db.query(L_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY ' + order + ' LIMIT 300', args)).rows, today) };
  });
  route('POST', '/loans', ['admin', 'staff'], async ({ user, body }) => {
    const today = todayUtc();
    const member_id = int(body.member_id, 'member', { min: 1 });
    const code = str(body.barcode, 'barcode', { required: true, max: 40 });
    const days = body.days === undefined || body.days === '' ? LOAN_DAYS : int(body.days, 'days', { min: 1, max: 30 });
    const loaned_on = optDate(body.loaned_on, 'loan date', addDays(today, -60), today) || today;
    const m = await one(M_SQL + ' WHERE m.id = ?', [member_id]);
    if (!m) throw new HttpError(404, 'Member not found');
    if (!m.active) throw new HttpError(409, 'This member is disabled');
    const copy = await one('SELECT c.*, b.title FROM copies c JOIN books b ON b.id = c.book_id WHERE c.barcode = ? COLLATE NOCASE', [code]);
    if (!copy) throw new HttpError(404, 'No copy has that barcode');
    if (copy.status !== 'available') throw new HttpError(409, copy.status === 'loaned' ? 'That copy is already on loan' : 'That copy is ' + copy.status + ' and cannot be loaned');
    if (m.fines_due > 0) throw new HttpError(409, 'Unpaid fines of ' + money(m.fines_due) + '. Collect them first.');
    const late = await one("SELECT COUNT(*) AS n FROM loans WHERE member_id = ? AND returned_on = '' AND due_on < ?", [member_id, today]);
    if (late.n > 0) throw new HttpError(409, 'This member has overdue books. Return them first.');
    if (m.open_loans >= LIMITS[m.kind]) throw new HttpError(409, 'Limit reached: a ' + m.kind + ' can borrow ' + LIMITS[m.kind] + ' books at a time');
    const claim = await db.query("UPDATE copies SET status = 'loaned' WHERE id = ? AND status = 'available'", [copy.id]);
    if (!claim.changes) throw new HttpError(409, 'That copy was just loaned to someone else');
    try {
      const r = await db.query('INSERT INTO loans(copy_id,member_id,loaned_on,due_on,issued_by,created_at) VALUES (?,?,?,?,?,?)', [copy.id, member_id, loaned_on, addDays(loaned_on, days), user.id, nowIso()]);
      await audit(user, 'loan', 'loan', r.lastId, copy.barcode + ' to ' + m.member_no);
      return { id: r.lastId, due_on: addDays(loaned_on, days) };
    } catch (e) {
      await db.query("UPDATE copies SET status = 'available' WHERE id = ? AND status = 'loaned'", [copy.id]);
      if (e.unique) throw new HttpError(409, 'That copy is already on loan');
      throw e;
    }
  });
  route('POST', '/loans/:id/return', ['admin', 'staff'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const l = await one('SELECT * FROM loans WHERE id = ?', [id]);
    if (!l) throw new HttpError(404, 'Loan not found');
    if (l.returned_on) throw new HttpError(409, 'Already returned');
    const today = todayUtc();
    const on = optDate(body.on, 'return date', l.loaned_on, today) || (today < l.loaned_on ? l.loaned_on : today);
    const fine = Math.max(0, dayNum(on) - dayNum(l.due_on)) * FINE_PER_DAY;
    const r = await db.query("UPDATE loans SET returned_on = ?, fine_cents = ? WHERE id = ? AND returned_on = ''", [on, fine, id]);
    if (!r.changes) throw new HttpError(409, 'Already returned');
    const lost = body.lost === true || body.lost === 'true';
    await db.query('UPDATE copies SET status = ? WHERE id = ?', [lost ? 'lost' : 'available', l.copy_id]);
    await audit(user, lost ? 'return_lost' : 'return', 'loan', id, fine ? 'fine ' + money(fine) : '');
    return { fine_cents: fine, lost };
  });
  route('POST', '/loans/:id/renew', ['admin', 'staff'], async ({ user, params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const l = await one('SELECT * FROM loans WHERE id = ?', [id]);
    if (!l) throw new HttpError(404, 'Loan not found');
    if (l.returned_on) throw new HttpError(409, 'Already returned');
    if (l.due_on < todayUtc()) throw new HttpError(409, 'Overdue books cannot be renewed. Return it first.');
    if (l.renewals >= MAX_RENEWALS) throw new HttpError(409, 'Renewed ' + MAX_RENEWALS + ' times already');
    const due = addDays(l.due_on, RENEW_DAYS);
    const r = await db.query("UPDATE loans SET due_on = ?, renewals = renewals + 1 WHERE id = ? AND returned_on = '' AND renewals = ?", [due, id, l.renewals]);
    if (!r.changes) throw new HttpError(409, 'Someone else changed this loan. Reload.');
    await audit(user, 'renew', 'loan', id, 'due ' + due);
    return { due_on: due };
  });
  route('POST', '/loans/:id/pay', ['admin', 'staff'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const amount = int(body.amount_cents, 'amount', { min: 1, max: 1e8 });
    const l = await one('SELECT * FROM loans WHERE id = ?', [id]);
    if (!l) throw new HttpError(404, 'Loan not found');
    const r = await db.query('UPDATE loans SET fine_paid_cents = fine_paid_cents + ? WHERE id = ? AND fine_paid_cents + ? <= fine_cents', [amount, id, amount]);
    if (!r.changes) throw bad('That is more than is owed (' + money(l.fine_cents - l.fine_paid_cents) + ')');
    await db.query('INSERT INTO payments(loan_id,amount_cents,paid_on,user_id,created_at) VALUES (?,?,?,?,?)', [id, amount, todayUtc(), user.id, nowIso()]);
    await audit(user, 'fine_payment', 'loan', id, money(amount));
    return { ok: true };
  });

  // ----- dashboard, audit, export -----
  route('GET', '/dashboard', ALL, async ({ query }) => {
    const today = date(query.today || todayUtc(), 'today');
    const n = async (sql, args = []) => (await one(sql, args)).n || 0;
    return {
      titles: await n('SELECT COUNT(*) AS n FROM books'),
      copies: await n("SELECT COUNT(*) AS n FROM copies WHERE status <> 'retired'"),
      available: await n("SELECT COUNT(*) AS n FROM copies WHERE status = 'available'"),
      on_loan: await n("SELECT COUNT(*) AS n FROM loans WHERE returned_on = ''"),
      due_today: await n("SELECT COUNT(*) AS n FROM loans WHERE returned_on = '' AND due_on = ?", [today]),
      overdue: await n("SELECT COUNT(*) AS n FROM loans WHERE returned_on = '' AND due_on < ?", [today]),
      lost: await n("SELECT COUNT(*) AS n FROM copies WHERE status = 'lost'"),
      fines_due: await n('SELECT COALESCE(SUM(fine_cents - fine_paid_cents), 0) AS n FROM loans'),
      loans_month: await n('SELECT COUNT(*) AS n FROM loans WHERE substr(loaned_on,1,7) = ?', [today.slice(0, 7)]),
      members: await n('SELECT COUNT(*) AS n FROM members WHERE active = 1'),
      top: (await db.query('SELECT b.id, b.title, b.author, COUNT(*) AS loans FROM loans l JOIN copies c ON c.id = l.copy_id JOIN books b ON b.id = c.book_id GROUP BY b.id ORDER BY loans DESC, b.title LIMIT 5')).rows
    };
  });
  route('GET', '/audit', ['admin'], async () => ({ audit: (await db.query('SELECT a.*, u.username FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200')).rows }));
  const EXPORTS = {
    books: { cols: ['id', 'title', 'author', 'isbn', 'category', 'shelf', 'copies_total', 'copies_available'], sql: B_SQL + ' ORDER BY b.title' },
    members: { cols: ['member_no', 'name', 'kind', 'class_name', 'phone', 'active', 'open_loans', 'fines_due'], sql: M_SQL + ' ORDER BY m.name' },
    loans: { cols: ['id', 'barcode', 'title', 'member_no', 'member_name', 'loaned_on', 'due_on', 'returned_on', 'renewals', 'fine_cents', 'fine_paid_cents'], sql: L_SQL + ' ORDER BY l.id' },
    payments: { cols: ['paid_on', 'amount_cents', 'loan_id', 'member_name', 'title', 'by_name'], sql: 'SELECT p.paid_on, p.amount_cents, p.loan_id, m.name AS member_name, b.title, u.name AS by_name FROM payments p JOIN loans l ON l.id = p.loan_id JOIN members m ON m.id = l.member_id JOIN copies c ON c.id = l.copy_id JOIN books b ON b.id = c.book_id LEFT JOIN users u ON u.id = p.user_id ORDER BY p.id' }
  };
  route('GET', '/export/:kind', ALL, async ({ user, params }) => {
    const e = EXPORTS[params.kind];
    if (!e) throw new HttpError(404, 'Unknown export');
    const rows = (await db.query(e.sql)).rows;
    await audit(user, 'export', params.kind, null, rows.length + ' rows');
    return { csv: toCsv(e.cols, rows), filename: 'library-' + params.kind + '-' + todayUtc() + '.csv' };
  });


  // ----- dispatcher -----
  async function handle({ method, path, query = {}, headers = {}, body }) {
    try {
      await init();
      path = path.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(path);
        if (!m) continue;
        let user = null;
        if (r.roles) { user = await authenticate(headers); need(user, r.roles); }
        if (method !== 'GET' && (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body))) body = {};
        const out = await r.fn({ user, params: m.groups || {}, query, body: body || {} });
        if (out && out.csv !== undefined) return { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="' + out.filename + '"' }, text: out.csv };
        return { status: 200, json: out };
      }
      return { status: 404, json: { error: 'Not found' } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
      console.error('server error', e && e.message);
      return { status: 500, json: { error: 'Server error' } };
    }
  }
  return { handle };
}

module.exports = { createApp, hashPw, checkPw, addMinutes, toCsv };
