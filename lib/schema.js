'use strict';
module.exports = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','staff','viewer')), pw TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL COLLATE NOCASE, author TEXT NOT NULL COLLATE NOCASE,
    isbn TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', shelf TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS book_isbn ON books(isbn) WHERE isbn <> ''`,
  `CREATE INDEX IF NOT EXISTS book_title ON books(title)`,
  `CREATE INDEX IF NOT EXISTS book_category ON books(category)`,
  `CREATE TABLE IF NOT EXISTS copies (
    id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER NOT NULL REFERENCES books(id),
    barcode TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','loaned','lost','retired')),
    created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS copy_book ON copies(book_id, status)`,
  `CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT, member_no TEXT NOT NULL UNIQUE, name TEXT NOT NULL COLLATE NOCASE,
    kind TEXT NOT NULL DEFAULT 'student' CHECK (kind IN ('student','teacher','staff')),
    class_name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)), created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS member_name ON members(name)`,
  `CREATE TABLE IF NOT EXISTS loans (
    id INTEGER PRIMARY KEY AUTOINCREMENT, copy_id INTEGER NOT NULL REFERENCES copies(id),
    member_id INTEGER NOT NULL REFERENCES members(id),
    loaned_on TEXT NOT NULL, due_on TEXT NOT NULL, returned_on TEXT NOT NULL DEFAULT '',
    renewals INTEGER NOT NULL DEFAULT 0 CHECK (renewals BETWEEN 0 AND 2),
    fine_cents INTEGER NOT NULL DEFAULT 0 CHECK (fine_cents >= 0),
    fine_paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (fine_paid_cents >= 0 AND fine_paid_cents <= fine_cents),
    issued_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL,
    CHECK (due_on >= loaned_on), CHECK (returned_on = '' OR returned_on >= loaned_on))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS loan_open_copy ON loans(copy_id) WHERE returned_on = ''`,
  `CREATE INDEX IF NOT EXISTS loan_member ON loans(member_id, returned_on)`,
  `CREATE INDEX IF NOT EXISTS loan_due ON loans(due_on) WHERE returned_on = ''`,
  `CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT, loan_id INTEGER NOT NULL REFERENCES loans(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), paid_on TEXT NOT NULL, user_id INTEGER, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS pay_loan ON payments(loan_id)`,
  `CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id INTEGER, action TEXT NOT NULL,
    entity TEXT NOT NULL, entity_id INTEGER, detail TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    username TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT NOT NULL DEFAULT '')`
];
