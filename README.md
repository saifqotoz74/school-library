# School Library

A library desk for a school: the catalogue, every physical copy, members, loans, returns, renewals and late fines.

## What it does
- Real backend (Node, no dependencies) and a real database (Turso/libSQL in production, SQLite for tests and local use).
- Login with roles: admin, staff (librarian) and viewer (read only). Several users at once. Lockout after 5 wrong passwords.
- Catalogue: books with ISBN check, category and shelf. Each copy has its own barcode (B0007-01). Copies can be marked lost, found or retired.
- Check out by member number and barcode. Case-insensitive, scanner friendly. Limits per member type, 14 day loans, two renewals.
- One copy can only be on one loan. Two desks cannot lend the same book.
- Returns calculate the late fine (1.00 per day). Partial payments, never more than owed. Members with unpaid fines or overdue books cannot borrow.
- Desk screen: books out, overdue, due today, fines owed, copies on shelf, most borrowed.
- Member page with books out, fines and history. Book page with copies and loan history.
- Audit trail (admin) and CSV export of books, members, loans and fine payments.
- Works on phone screens (checked at 390x844, no horizontal scroll).

## Run
```
npm test            # API and database tests on in-memory SQLite
node server.js      # local, SQLite file dev.db
```
Production: set `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET` and `SETUP_KEY`, deploy on Vercel. The first account needs the setup key, so a stranger cannot claim admin.

Design and schema are in [DESIGN.md](DESIGN.md).

## Limits
- No barcode scanner or label printing. Barcodes are typed or scanned into the field by a keyboard-style scanner.
- Fine rate, loan days and limits are fixed in `lib/app.js`, not editable in the UI.
- No reservations or holds, no e-books. Times are UTC, dates are plain days.
