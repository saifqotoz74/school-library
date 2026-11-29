# Design note

## Shape
One Node API (`lib/app.js`, a route table with role checks) and a static single-page UI (`public/`). Two database drivers with one interface: Turso over HTTP (production) and SQLite (tests, local). `lib/schema.js` creates all tables on first run.

## Tables
| table | key columns | constraints |
|---|---|---|
| users | username, role, pw hash | username UNIQUE, role in (admin, staff, viewer) |
| books | title, author, isbn, category, shelf | UNIQUE index on isbn where isbn is not empty |
| copies | book_id, barcode, status | barcode UNIQUE, book_id FK, status in (available, loaned, lost, retired) |
| members | member_no, name, kind, class_name, phone, active | member_no UNIQUE, kind in (student, teacher, staff), active in (0, 1) |
| loans | copy_id, member_id, loaned_on, due_on, returned_on, renewals, fine_cents, fine_paid_cents, issued_by | copy_id and member_id FK, renewals 0..2, fine_paid_cents <= fine_cents, due_on >= loaned_on, returned_on empty or >= loaned_on, UNIQUE index on copy_id where returned_on is empty |
| payments | loan_id, amount_cents, paid_on, user_id | loan_id FK, amount_cents > 0. Append only |
| audit | ts, user_id, action, entity | append only |
| login_attempts | username, fails, locked_until | |

Relations: book 1-N copies, copy 1-N loans, member 1-N loans, loan 1-N payments, user 1-N loans (issued_by).
Indexes: books(title), books(category), copies(book_id, status), members(name), loans(member_id, returned_on), loans(due_on) for open loans, payments(loan_id), plus the unique keys.
Money is stored as integer cents. Dates are `YYYY-MM-DD` text, which sorts correctly.

## Rules kept in the database and the API
- One open loan per copy: the partial unique index refuses a second one. The API also claims the copy with `UPDATE copies SET status='loaned' WHERE status='available'`, so two librarians scanning the same book cannot both win. If the loan insert fails, the claim is undone.
- Fine = whole days late x 1.00, fixed when the book is returned. Payments are one conditional UPDATE (`fine_paid_cents + amount <= fine_cents`), so a fine can never be overpaid, even with two clicks.
- A member with unpaid fines or overdue books cannot borrow. Limits: student 3, teacher 8, staff 5. Loan period 14 days (1 to 30). Renewals: 2, 14 days each, not when overdue.
- Returning, renewing and copy status changes are conditional updates (`WHERE returned_on = ''`, `WHERE renewals = <old>`, `WHERE status = <old>`), so a double click or two screens cannot apply twice.
- A copy on loan cannot be marked lost or retired. A member with books out cannot be disabled. Back-dated loans (paper register) are allowed up to 60 days, never in the future.
- Setup (first admin) needs `SETUP_KEY`, compared in constant time. At least one active admin is always kept.

## API (all under /api, JSON, bearer token)
setup-status, setup, login, password | users | books, books/:id, books/:id/copies, copies/:id, categories | members, members/:id | loans, loans/:id/return, loans/:id/renew, loans/:id/pay | dashboard | audit | export/:kind (books, members, loans, payments)

## Roles
admin: everything, including users and audit. staff (librarian): books, members, loans, fines. viewer: read only.
