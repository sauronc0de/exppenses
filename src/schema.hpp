#pragma once
namespace app {
inline constexpr const char* migration1 = R"SQL(
CREATE TABLE categories(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 80), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE accounts(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 80), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE tags(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 80), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE expenses(
 id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL CHECK(length(date)=10),
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 1 AND 10000000000),
 description TEXT NOT NULL CHECK(length(description) BETWEEN 1 AND 240), notes TEXT NOT NULL DEFAULT '',
 category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
 account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
 type TEXT NOT NULL DEFAULT '' CHECK(type IN ('','fixed','variable')),
 version INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, updated_by TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE expense_tags(expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE, tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE RESTRICT, PRIMARY KEY(expense_id,tag_id));
CREATE INDEX expenses_date ON expenses(date,id);
CREATE INDEX expenses_category ON expenses(category_id,date);
CREATE INDEX expenses_account ON expenses(account_id,date);
CREATE INDEX expense_tags_tag ON expense_tags(tag_id,expense_id);
INSERT INTO categories(name) VALUES ('Gas'),('Llum'),('Aigua'),('Oci'),('Alimentació'),('Transport'),('Llar'),('Salut'),('Altres');
INSERT INTO accounts(name) VALUES ('Compte compartit'),('Efectiu');
CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
PRAGMA user_version=1;
)SQL";
// Migration 2: incomes. Every movement and category has a kind; existing rows stay expenses.
inline constexpr const char* migration2 = R"SQL(
ALTER TABLE categories ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense' CHECK(kind IN ('expense','income'));
ALTER TABLE expenses ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense' CHECK(kind IN ('expense','income'));
CREATE INDEX expenses_kind ON expenses(kind,date);
CREATE TRIGGER expenses_kind_insert BEFORE INSERT ON expenses
 WHEN NEW.kind IS NOT (SELECT kind FROM categories WHERE id=NEW.category_id)
 BEGIN SELECT RAISE(ABORT,'category kind mismatch'); END;
CREATE TRIGGER expenses_kind_update BEFORE UPDATE OF kind,category_id ON expenses
 WHEN NEW.kind IS NOT (SELECT kind FROM categories WHERE id=NEW.category_id)
 BEGIN SELECT RAISE(ABORT,'category kind mismatch'); END;
CREATE TRIGGER categories_kind_update BEFORE UPDATE OF kind ON categories
 WHEN EXISTS (SELECT 1 FROM expenses WHERE category_id=NEW.id AND kind<>NEW.kind)
 BEGIN SELECT RAISE(ABORT,'category kind in use'); END;
INSERT OR IGNORE INTO categories(name,kind) VALUES ('Nòmina','income'),('Devolucions i ajuts','income'),('Altres ingressos','income');
PRAGMA user_version=2;
)SQL";
// Migration 3: one level of category groups (e.g. Casa > Llum). Groups hold no movements.
inline constexpr const char* migration3 = R"SQL(
CREATE TABLE category_groups(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 80), kind TEXT NOT NULL DEFAULT 'expense' CHECK(kind IN ('expense','income')), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), version INTEGER NOT NULL DEFAULT 1);
ALTER TABLE categories ADD COLUMN group_id INTEGER REFERENCES category_groups(id) ON DELETE SET NULL;
CREATE INDEX categories_group ON categories(group_id);
CREATE TRIGGER categories_group_insert BEFORE INSERT ON categories
 WHEN NEW.group_id IS NOT NULL AND NEW.kind IS NOT (SELECT kind FROM category_groups WHERE id=NEW.group_id)
 BEGIN SELECT RAISE(ABORT,'group kind mismatch'); END;
CREATE TRIGGER categories_group_update BEFORE UPDATE OF group_id,kind ON categories
 WHEN NEW.group_id IS NOT NULL AND NEW.kind IS NOT (SELECT kind FROM category_groups WHERE id=NEW.group_id)
 BEGIN SELECT RAISE(ABORT,'group kind mismatch'); END;
CREATE TRIGGER category_groups_kind_update BEFORE UPDATE OF kind ON category_groups
 WHEN EXISTS (SELECT 1 FROM categories WHERE group_id=NEW.id AND kind<>NEW.kind)
 BEGIN SELECT RAISE(ABORT,'group kind in use'); END;
PRAGMA user_version=3;
)SQL";
// Migration 4: optional description. SQLite cannot alter a CHECK, so the table is
// rebuilt (run with foreign_keys=OFF, then verified with foreign_key_check).
// Ids, the AUTOINCREMENT high-water mark, tags, indexes and triggers are preserved.
inline constexpr const char* migration4 = R"SQL(
CREATE TEMP TABLE expenses_seq AS SELECT seq FROM sqlite_sequence WHERE name='expenses';
DROP TRIGGER categories_kind_update;
CREATE TABLE expenses_new(
 id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL CHECK(length(date)=10),
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 1 AND 10000000000),
 description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 240), notes TEXT NOT NULL DEFAULT '',
 category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
 account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
 type TEXT NOT NULL DEFAULT '' CHECK(type IN ('','fixed','variable')),
 version INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, updated_by TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 kind TEXT NOT NULL DEFAULT 'expense' CHECK(kind IN ('expense','income'))
);
INSERT INTO expenses_new(id,date,amount_cents,description,notes,category_id,account_id,type,version,created_by,updated_by,created_at,updated_at,kind)
 SELECT id,date,amount_cents,description,notes,category_id,account_id,type,version,created_by,updated_by,created_at,updated_at,kind FROM expenses;
DROP TABLE expenses;
ALTER TABLE expenses_new RENAME TO expenses;
DELETE FROM sqlite_sequence WHERE name='expenses';
INSERT INTO sqlite_sequence(name,seq) SELECT 'expenses', max(COALESCE((SELECT seq FROM temp.expenses_seq),0), COALESCE((SELECT max(id) FROM expenses),0));
DROP TABLE temp.expenses_seq;
CREATE INDEX expenses_date ON expenses(date,id);
CREATE INDEX expenses_category ON expenses(category_id,date);
CREATE INDEX expenses_account ON expenses(account_id,date);
CREATE INDEX expenses_kind ON expenses(kind,date);
CREATE TRIGGER expenses_kind_insert BEFORE INSERT ON expenses
 WHEN NEW.kind IS NOT (SELECT kind FROM categories WHERE id=NEW.category_id)
 BEGIN SELECT RAISE(ABORT,'category kind mismatch'); END;
CREATE TRIGGER expenses_kind_update BEFORE UPDATE OF kind,category_id ON expenses
 WHEN NEW.kind IS NOT (SELECT kind FROM categories WHERE id=NEW.category_id)
 BEGIN SELECT RAISE(ABORT,'category kind mismatch'); END;
CREATE TRIGGER categories_kind_update BEFORE UPDATE OF kind ON categories
 WHEN EXISTS (SELECT 1 FROM expenses WHERE category_id=NEW.id AND kind<>NEW.kind)
 BEGIN SELECT RAISE(ABORT,'category kind in use'); END;
PRAGMA user_version=4;
)SQL";
// Migration 5: vehicles. A movement can optionally belong to one vehicle (only expenses).
inline constexpr const char* migration5 = R"SQL(
CREATE TABLE vehicles(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 80), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), version INTEGER NOT NULL DEFAULT 1);
ALTER TABLE expenses ADD COLUMN vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE RESTRICT;
CREATE INDEX expenses_vehicle ON expenses(vehicle_id,date);
-- One odometer reading per vehicle and year, taken around 1 January (km at the start of that year).
CREATE TABLE vehicle_odometer(vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, year INTEGER NOT NULL CHECK(year BETWEEN 1900 AND 2100), km INTEGER NOT NULL CHECK(typeof(km)='integer' AND km BETWEEN 0 AND 10000000), updated_by TEXT NOT NULL, PRIMARY KEY(vehicle_id,year));
CREATE TRIGGER expenses_vehicle_insert BEFORE INSERT ON expenses
 WHEN NEW.vehicle_id IS NOT NULL AND NEW.kind<>'expense'
 BEGIN SELECT RAISE(ABORT,'vehicle on income'); END;
CREATE TRIGGER expenses_vehicle_update BEFORE UPDATE OF vehicle_id,kind ON expenses
 WHEN NEW.vehicle_id IS NOT NULL AND NEW.kind<>'expense'
 BEGIN SELECT RAISE(ABORT,'vehicle on income'); END;
PRAGMA user_version=5;
)SQL";
// Migration 6: transfers between accounts. A transfer is two linked movements: an expense on the
// source account and an income on the destination one, both in hidden system categories and
// excluded from spending/income totals. Deleting the transfer deletes both movements.
inline constexpr const char* migration6 = R"SQL(
CREATE TABLE transfers(id INTEGER PRIMARY KEY AUTOINCREMENT, version INTEGER NOT NULL DEFAULT 1);
ALTER TABLE categories ADD COLUMN system TEXT NOT NULL DEFAULT '' CHECK(system IN ('','transfer'));
ALTER TABLE expenses ADD COLUMN transfer_id INTEGER REFERENCES transfers(id) ON DELETE CASCADE;
CREATE INDEX expenses_transfer ON expenses(transfer_id);
INSERT OR IGNORE INTO categories(name,kind) VALUES ('Transferència enviada','expense'),('Transferència rebuda','income');
UPDATE categories SET system='transfer' WHERE (name='Transferència enviada' AND kind='expense') OR (name='Transferència rebuda' AND kind='income');
PRAGMA user_version=6;
)SQL";
}
