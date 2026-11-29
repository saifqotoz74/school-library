'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../lib/app');
const { createSqlite } = require('../lib/db-sqlite');

async function setup() {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret', setupKey: 'key-123' });
  const call = async (method, path, body, token, query) => {
    const r = await app.handle({ method, path, body, query: query || {}, headers: token ? { authorization: 'Bearer ' + token } : {} });
    return { status: r.status, body: r.json, text: r.text, headers: r.headers };
  };
  const admin = (await call('POST', '/api/setup', { name: 'Admin', username: 'admin', password: 'admin-pass-1', setup_key: 'key-123' })).body.token;
  const mk = async (username, role) => {
    const r = await call('POST', '/api/users', { username, name: username, role, password: 'password-' + username }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { id: r.body.id, token: (await call('POST', '/api/login', { username, password: 'password-' + username })).body.token };
  };
  return { call, admin, s: await mk('mona', 'staff'), v: await mk('viewer1', 'viewer') };
}
const day = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
const book = async (c, o, tok) => { const r = await c.call('POST', '/api/books', Object.assign({ title: 'Dune', author: 'Frank Herbert', category: 'Fiction', copies: 2 }, o), tok || c.s.token); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
const member = async (c, o) => { const r = await c.call('POST', '/api/members', Object.assign({ member_no: 'S-100', name: 'Salma Adel', kind: 'student', class_name: '5A' }, o), c.s.token); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
const loan = (c, member_id, barcode, o) => c.call('POST', '/api/loans', Object.assign({ member_id, barcode }, o), c.s.token);

test('setup needs the key; lockout; auth required; viewer is read only', async () => {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret', setupKey: 'key-123' });
  const call = (m, p, b) => app.handle({ method: m, path: p, body: b, query: {}, headers: {} });
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'evil', password: 'password-1' })).status, 403);
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'owner', password: 'password-1', setup_key: 'key-123' })).status, 200);
  assert.equal((await call('POST', '/api/setup', { name: 'Y', username: 'other', password: 'password-1', setup_key: 'key-123' })).status, 409);
  const c = await setup();
  assert.equal((await c.call('GET', '/api/books')).status, 401);
  assert.equal((await c.call('POST', '/api/books', { title: 'A', author: 'B' }, c.v.token)).status, 403);
  assert.equal((await c.call('GET', '/api/audit', undefined, c.s.token)).status, 403);
  for (let i = 0; i < 5; i++) assert.equal((await c.call('POST', '/api/login', { username: 'admin', password: 'bad' + i })).status, 401);
  assert.equal((await c.call('POST', '/api/login', { username: 'admin', password: 'admin-pass-1' })).status, 429);
});

test('books: copies get barcodes, ISBN rules, search, copy status moves', async () => {
  const c = await setup();
  const id = await book(c, { isbn: '978-0-441-17271-9' });
  assert.equal((await c.call('POST', '/api/books', { title: 'Other', author: 'X', isbn: '9780441172719' }, c.s.token)).status, 409);
  assert.equal((await c.call('POST', '/api/books', { title: 'Bad', author: 'X', isbn: '123' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', '/api/books', { title: '', author: 'X' }, c.s.token)).status, 400);
  const d = (await c.call('GET', '/api/books/' + id, undefined, c.v.token)).body;
  assert.deepEqual(d.copies.map((x) => x.barcode), [`B${String(id).padStart(4, '0')}-01`, `B${String(id).padStart(4, '0')}-02`]);
  assert.equal(d.book.copies_available, 2);
  assert.equal((await c.call('POST', `/api/books/${id}/copies`, { count: 1 }, c.s.token)).status, 200);
  assert.equal((await c.call('GET', '/api/books', undefined, c.v.token, { q: 'herb' })).body.books[0].copies_total, 3);
  assert.equal((await c.call('GET', '/api/books', undefined, c.v.token, { q: 'zzz' })).body.books.length, 0);
  assert.equal((await c.call('GET', '/api/books', undefined, c.v.token, { q: '100%' })).body.books.length, 0);
  const cp = d.copies[0].id;
  assert.equal((await c.call('PATCH', '/api/copies/' + cp, { status: 'lost' }, c.s.token)).status, 200);
  assert.equal((await c.call('PATCH', '/api/copies/' + cp, { status: 'loaned' }, c.s.token)).status, 400);
  assert.equal((await c.call('PATCH', '/api/copies/' + cp, { status: 'available' }, c.s.token)).status, 200);
});

test('loan: one copy to one member, limits, due date, double loan refused', async () => {
  const c = await setup();
  const id = await book(c, { copies: 5 });
  const m = await member(c);
  const codes = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body.copies.map((x) => x.barcode);
  const r = await loan(c, m, codes[0]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.due_on, day(14));
  const m2 = await member(c, { member_no: 'S-101', name: 'Omar Said' });
  assert.equal((await loan(c, m2, codes[0])).status, 409);                 // already on loan
  assert.equal((await loan(c, m, 'NOPE')).status, 404);
  assert.equal((await loan(c, m, codes[1].toLowerCase())).status, 200);   // barcode is case-insensitive
  assert.equal((await loan(c, m, codes[2])).status, 200);
  const over = await loan(c, m, codes[3]);                                // student limit is 3
  assert.equal(over.status, 409); assert.match(over.body.error, /Limit reached/);
  const t = await member(c, { member_no: 'T-1', name: 'Mr Samir', kind: 'teacher' });
  assert.equal((await loan(c, t, codes[3])).status, 200);
  assert.equal((await c.call('GET', '/api/members/' + m, undefined, c.v.token)).body.member.open_loans, 3);
  const d = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body;
  assert.equal(d.book.copies_available, 1);
  assert.equal((await c.call('POST', '/api/loans', { member_id: m2, barcode: codes[4], days: 99 }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', '/api/loans', { member_id: m2, barcode: codes[4] }, c.v.token)).status, 403);
});

test('return: fine is 1.00 a day late, loan closes, copy is free again; double return refused', async () => {
  const c = await setup();
  const id = await book(c, { copies: 1 });
  const m = await member(c);
  const code = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body.copies[0].barcode;
  const l = await loan(c, m, code, { loaned_on: day(-20) });             // due 6 days ago
  assert.equal(l.status, 200); assert.equal(l.body.due_on, day(-6));
  const open = (await c.call('GET', '/api/loans', undefined, c.s.token, { status: 'overdue' })).body.loans;
  assert.equal(open.length, 1); assert.equal(open[0].days_late, 6); assert.equal(open[0].fine_so_far, 600);
  const r = await c.call('POST', `/api/loans/${l.body.id}/return`, {}, c.s.token);
  assert.equal(r.body.fine_cents, 600);
  assert.equal((await c.call('POST', `/api/loans/${l.body.id}/return`, {}, c.s.token)).status, 409);
  assert.equal((await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body.book.copies_available, 1);
  // return date cannot be before the loan or in the future
  const l2 = await loan(c, m, code, {}).catch(() => null);
  assert.equal(l2.status, 409, 'unpaid fine blocks the next loan');
  assert.match(l2.body.error, /Unpaid fines of 6\.00/);
});

test('fines: partial payments, never more than owed, then the member can borrow again', async () => {
  const c = await setup();
  const id = await book(c, { copies: 1 });
  const m = await member(c);
  const code = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body.copies[0].barcode;
  const l = (await loan(c, m, code, { loaned_on: day(-17) })).body;       // 3 days late
  await c.call('POST', `/api/loans/${l.id}/return`, {}, c.s.token);
  assert.equal((await c.call('GET', '/api/members/' + m, undefined, c.s.token)).body.member.fines_due, 300);
  assert.equal((await c.call('POST', `/api/loans/${l.id}/pay`, { amount_cents: 400 }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/loans/${l.id}/pay`, { amount_cents: 0 }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/loans/${l.id}/pay`, { amount_cents: 100 }, c.s.token)).status, 200);
  assert.equal((await c.call('GET', '/api/loans', undefined, c.s.token, { status: 'fines' })).body.loans.length, 1);
  assert.equal((await c.call('POST', `/api/loans/${l.id}/pay`, { amount_cents: 200 }, c.s.token)).status, 200);
  assert.equal((await c.call('POST', `/api/loans/${l.id}/pay`, { amount_cents: 1 }, c.s.token)).status, 400);
  assert.equal((await c.call('GET', '/api/loans', undefined, c.s.token, { status: 'fines' })).body.loans.length, 0);
  assert.equal((await loan(c, m, code)).status, 200);
  assert.equal((await c.call('GET', '/api/dashboard', undefined, c.v.token)).body.fines_due, 0);
  const pay = await c.call('GET', '/api/export/payments', undefined, c.s.token);
  assert.equal(pay.text.trim().split('\r\n').length, 3);
});

test('renew: twice at most, not when overdue; overdue member cannot borrow', async () => {
  const c = await setup();
  const id = await book(c, { copies: 3 });
  const m = await member(c);
  const codes = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body.copies.map((x) => x.barcode);
  const l = (await loan(c, m, codes[0])).body;
  assert.equal((await c.call('POST', `/api/loans/${l.id}/renew`, {}, c.s.token)).body.due_on, day(28));
  assert.equal((await c.call('POST', `/api/loans/${l.id}/renew`, {}, c.s.token)).body.due_on, day(42));
  const third = await c.call('POST', `/api/loans/${l.id}/renew`, {}, c.s.token);
  assert.equal(third.status, 409);
  const late = (await loan(c, m, codes[1], { loaned_on: day(-30) })).body;
  assert.equal((await c.call('POST', `/api/loans/${late.id}/renew`, {}, c.s.token)).status, 409);
  const blocked = await loan(c, m, codes[2]);
  assert.equal(blocked.status, 409); assert.match(blocked.body.error, /overdue/);
});

test('lost copy, disabled member, copies on loan cannot be retired', async () => {
  const c = await setup();
  const id = await book(c, { copies: 2 });
  const m = await member(c);
  const copies = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body.copies;
  const l = (await loan(c, m, copies[0].barcode)).body;
  assert.equal((await c.call('PATCH', '/api/copies/' + copies[0].id, { status: 'retired' }, c.s.token)).status, 409);
  const mm = (await c.call('GET', '/api/members/' + m, undefined, c.s.token)).body.member;
  assert.equal((await c.call('PATCH', '/api/members/' + m, Object.assign({}, mm, { active: false }), c.s.token)).status, 409);
  await c.call('POST', `/api/loans/${l.id}/return`, { lost: true }, c.s.token);
  const d = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body;
  assert.equal(d.copies[0].status, 'lost'); assert.equal(d.book.copies_available, 1);
  assert.equal((await c.call('PATCH', '/api/members/' + m, Object.assign({}, mm, { active: false }), c.s.token)).status, 200);
  assert.equal((await loan(c, m, copies[1].barcode)).status, 409);
  assert.equal((await c.call('POST', '/api/members', { member_no: 'S-100', name: 'Dup' }, c.s.token)).status, 409);
});

test('database refuses bad data even if the API is bypassed', async () => {
  const db = createSqlite(':memory:');
  createApp(db, { secret: 'test-secret-test-secret' });
  const app = createApp(db, { secret: 'test-secret-test-secret' });
  await app.handle({ method: 'GET', path: '/api/setup-status', headers: {}, query: {} });
  const now = new Date().toISOString();
  await db.query("INSERT INTO books(title,author,created_at) VALUES ('t','a',?)", [now]);
  await db.query("INSERT INTO copies(book_id,barcode,created_at) VALUES (1,'X1',?)", [now]);
  await db.query("INSERT INTO members(member_no,name,created_at) VALUES ('m','n',?)", [now]);
  await assert.rejects(db.query("INSERT INTO copies(book_id,barcode,created_at) VALUES (1,'X1',?)", [now]));
  await assert.rejects(db.query("INSERT INTO copies(book_id,barcode,status,created_at) VALUES (1,'X2','sold',?)", [now]));
  await assert.rejects(db.query("INSERT INTO copies(book_id,barcode,created_at) VALUES (99,'X3',?)", [now]));
  const ins = (cid, extra) => db.query(`INSERT INTO loans(copy_id,member_id,loaned_on,due_on,created_at${extra ? ',fine_cents,fine_paid_cents' : ''}) VALUES (?,1,'2026-01-01','2026-01-15',?${extra ? ',100,200' : ''})`, [cid, now]);
  await ins(1);
  await assert.rejects(ins(1), 'two open loans on one copy');
  await db.query("UPDATE loans SET returned_on='2026-01-02'");
  await ins(1);
  await db.query("UPDATE loans SET returned_on='2026-01-03' WHERE returned_on=''");
  await assert.rejects(db.query("INSERT INTO loans(copy_id,member_id,loaned_on,due_on,created_at,fine_cents,fine_paid_cents) VALUES (1,1,'2026-02-01','2026-02-10',?,100,200)", [now]), 'paid more than fine');
  await assert.rejects(db.query("INSERT INTO loans(copy_id,member_id,loaned_on,due_on,returned_on,created_at) VALUES (1,1,'2026-02-01','2026-01-10','2026-02-02',?)", [now]), 'due before loan');
});

test('dashboard, CSV export (formula safe), audit trail', async () => {
  const c = await setup();
  const id = await book(c, { title: '=cmd|calc', copies: 2 });
  await book(c, { title: 'Second', author: 'B', copies: 1 });
  const m = await member(c);
  const code = (await c.call('GET', '/api/books/' + id, undefined, c.s.token)).body.copies[0].barcode;
  await loan(c, m, code);
  const d = (await c.call('GET', '/api/dashboard', undefined, c.v.token)).body;
  assert.equal(d.titles, 2); assert.equal(d.copies, 3); assert.equal(d.available, 2); assert.equal(d.on_loan, 1); assert.equal(d.overdue, 0);
  assert.equal(d.top[0].loans, 1); assert.equal(d.members, 1);
  const csv = await c.call('GET', '/api/export/books', undefined, c.v.token);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.ok(csv.text.includes("'=cmd|calc"));
  assert.equal((await c.call('GET', '/api/export/nothing', undefined, c.v.token)).status, 404);
  const a = (await c.call('GET', '/api/audit', undefined, c.admin)).body.audit;
  assert.ok(a.some((x) => x.action === 'loan') && a.some((x) => x.action === 'export'));
});
