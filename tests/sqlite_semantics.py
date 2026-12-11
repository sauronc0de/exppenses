"""Checks the actual migration with Python's SQLite; does not run/build the C++ app."""
import pathlib
import re
import sqlite3
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
MIGRATIONS = re.findall(r'R"SQL\((.*?)\)SQL"', (ROOT / "src/schema.hpp").read_text(), re.S)
SQL = MIGRATIONS[0]


class SQLiteSemantics(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = sqlite3.connect(str(pathlib.Path(self.temp.name) / "test.sqlite"))
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript(SQL)

    def tearDown(self):
        self.db.close()
        self.temp.cleanup()

    def expense(self, cents=101):
        return self.db.execute(
            "INSERT INTO expenses(date,amount_cents,description,category_id,account_id,created_by,updated_by) "
            "VALUES ('2024-02-29',?,'Prova',1,1,'a','a')", (cents,)
        ).lastrowid

    def test_seed_no_expenses_and_durability_settings(self):
        self.assertEqual(self.db.execute("SELECT count(*) FROM expenses").fetchone()[0], 0)
        self.assertTrue({'Gas', 'Llum', 'Aigua', 'Oci'}.issubset(
            {row[0] for row in self.db.execute("SELECT name FROM categories")}))
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone()[0], 1)
        self.assertEqual(self.db.execute("PRAGMA journal_mode").fetchone()[0], 'wal')
        self.assertEqual(self.db.execute("PRAGMA synchronous").fetchone()[0], 2)

    def test_exact_integer_constraints(self):
        for bad in (0, -1, 1.25, 10000000001):
            with self.assertRaises(sqlite3.IntegrityError):
                self.expense(bad)
        self.expense(101)
        self.expense(202)
        self.assertEqual(self.db.execute("SELECT sum(amount_cents) FROM expenses").fetchone()[0], 303)

    def test_foreign_keys_and_tag_cascade(self):
        eid = self.expense()
        self.db.execute("INSERT INTO tags(name) VALUES ('Casa')")
        self.db.execute("INSERT INTO expense_tags VALUES (?,1)", (eid,))
        for table in ('categories', 'accounts', 'tags'):
            with self.assertRaises(sqlite3.IntegrityError):
                self.db.execute(f"DELETE FROM {table} WHERE id=1")
        self.db.execute("DELETE FROM expenses WHERE id=?", (eid,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM expense_tags").fetchone()[0], 0)

    def test_exists_filter_does_not_multiply_amounts(self):
        eid = self.expense(303)
        self.db.executemany("INSERT INTO tags(name) VALUES (?)", [('A',), ('B',)])
        self.db.executemany("INSERT INTO expense_tags VALUES (?,?)", [(eid, 1), (eid, 2)])
        result = self.db.execute(
            "SELECT count(*),sum(e.amount_cents) FROM expenses e WHERE EXISTS "
            "(SELECT 1 FROM expense_tags et WHERE et.expense_id=e.id AND et.tag_id=?)", (1,)
        ).fetchone()
        self.assertEqual(result, (1, 303))

    def test_optimistic_update_and_rollback(self):
        eid = self.expense()
        self.db.commit()
        self.db.execute("BEGIN IMMEDIATE")
        changed = self.db.execute("UPDATE expenses SET amount_cents=202,version=version+1 WHERE id=? AND version=1", (eid,)).rowcount
        stale = self.db.execute("UPDATE expenses SET amount_cents=999,version=version+1 WHERE id=? AND version=1", (eid,)).rowcount
        self.assertEqual((changed, stale), (1, 0))
        self.db.rollback()
        self.assertEqual(self.db.execute("SELECT amount_cents,version FROM expenses WHERE id=?", (eid,)).fetchone(), (101, 1))

    def test_deleted_ids_are_never_reused(self):
        old = self.expense()
        self.db.execute("DELETE FROM expenses WHERE id=?", (old,))
        self.assertGreater(self.expense(), old)

    def test_actual_search_clause_literal_wildcards(self):
        # Extract the SQL as C++ passes it to SQLite: raw literals prevent the
        # C++ apostrophe escape from silently removing the LIKE escape character.
        source = (ROOT / 'src/ledger.cpp').read_text()
        clause = re.search(r'f\.where \+= R"SQL\((.*?)\)SQL";', source, re.S).group(1)
        self.expense()
        self.db.execute("UPDATE expenses SET description='100%_literal',notes=?", ('path\\file',))
        for term, expected in [('%_', 1), ('\\', 1), ('missing', 0), ('Prova', 0)]:
            escaped = ''.join(('\\' if c in '%_\\' else '') + c for c in term)
            count = self.db.execute('SELECT count(*) FROM expenses e WHERE 1=1' + clause,
                                    (f'%{escaped}%', f'%{escaped}%')).fetchone()[0]
            self.assertEqual(count, expected, term)


    def test_migration_2_keeps_rows_as_expenses_and_enforces_kind(self):
        eid = self.expense(404)
        self.db.commit()
        self.db.executescript(MIGRATIONS[1])
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(self.db.execute("SELECT kind,amount_cents FROM expenses WHERE id=?", (eid,)).fetchone(), ('expense', 404))
        self.assertEqual(self.db.execute("SELECT count(*) FROM categories WHERE kind='expense'").fetchone()[0], 9)
        income = self.db.execute("SELECT id FROM categories WHERE name='Nòmina' AND kind='income'").fetchone()[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE expenses SET category_id=? WHERE id=?", (income, eid))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO expenses(date,amount_cents,description,category_id,account_id,kind,created_by,updated_by) "
                            "VALUES ('2024-01-01',1,'x',1,1,'income','a','a')")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE categories SET kind='income' WHERE id=1")
        self.db.execute("INSERT INTO expenses(date,amount_cents,description,category_id,account_id,kind,created_by,updated_by) "
                        "VALUES ('2024-01-01',2000,'Sou',?,1,'income','a','a')", (income,))


    def test_migration_3_groups_keep_kind_and_ungroup_on_delete(self):
        self.db.executescript(MIGRATIONS[1])
        self.db.executescript(MIGRATIONS[2])
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone()[0], 3)
        gid = self.db.execute("INSERT INTO category_groups(name) VALUES ('Casa')").lastrowid
        income_gid = self.db.execute("INSERT INTO category_groups(name,kind) VALUES ('Feina','income')").lastrowid
        self.db.execute("UPDATE categories SET group_id=? WHERE name='Llum'", (gid,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE categories SET group_id=? WHERE name='Aigua'", (income_gid,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE category_groups SET kind='income' WHERE id=?", (gid,))
        self.db.execute("DELETE FROM category_groups WHERE id=?", (gid,))
        self.assertIsNone(self.db.execute("SELECT group_id FROM categories WHERE name='Llum'").fetchone()[0])


    def test_migration_4_rebuild_keeps_ids_tags_sequence_and_rules(self):
        first, second = self.expense(101), self.expense(202)
        self.db.execute("INSERT INTO tags(name) VALUES ('Casa')")
        self.db.execute("INSERT INTO expense_tags VALUES (?,1)", (second,))
        self.db.execute("DELETE FROM expenses WHERE id=?", (second,))
        third = self.expense(303)
        self.db.execute("INSERT INTO expense_tags VALUES (?,1)", (third,))
        self.db.commit()
        self.db.executescript(MIGRATIONS[1])
        self.db.executescript(MIGRATIONS[2])
        self.db.execute("PRAGMA foreign_keys=OFF")
        self.db.executescript("BEGIN;" + MIGRATIONS[3] + "COMMIT;")
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.db.execute("PRAGMA foreign_keys=ON")
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone()[0], 4)
        self.assertEqual(self.db.execute("SELECT id,amount_cents,kind FROM expenses ORDER BY id").fetchall(),
                         [(first, 101, 'expense'), (third, 303, 'expense')])
        self.assertEqual(self.db.execute("SELECT expense_id FROM expense_tags").fetchall(), [(third,)])
        new = self.db.execute("INSERT INTO expenses(date,amount_cents,description,category_id,account_id,created_by,updated_by) "
                              "VALUES ('2024-01-01',5,'',1,1,'a','a')").lastrowid
        self.assertGreater(new, third)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE expenses SET description=? WHERE id=?", ('x' * 241, new))
        income = self.db.execute("SELECT id FROM categories WHERE kind='income'").fetchone()[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE expenses SET category_id=? WHERE id=?", (income, new))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE categories SET kind='income' WHERE id=1")
        self.db.execute("DELETE FROM expenses WHERE id=?", (third,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM expense_tags").fetchone()[0], 0)
        self.assertEqual({r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='expenses'")},
                         {'expenses_date', 'expenses_category', 'expenses_account', 'expenses_kind'})

    def test_migration_5_vehicles_odometer_and_rules(self):
        first = self.expense(101)
        self.db.commit()
        self.db.executescript(MIGRATIONS[1])
        self.db.executescript(MIGRATIONS[2])
        self.db.execute("PRAGMA foreign_keys=OFF")
        self.db.executescript("BEGIN;" + MIGRATIONS[3] + "COMMIT;")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript("BEGIN;" + MIGRATIONS[4] + "COMMIT;")
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone()[0], 5)
        self.assertEqual(self.db.execute("SELECT vehicle_id FROM expenses WHERE id=?", (first,)).fetchone()[0], None)
        car = self.db.execute("INSERT INTO vehicles(name) VALUES ('Ford Focus')").lastrowid
        self.db.execute("UPDATE expenses SET vehicle_id=? WHERE id=?", (car, first))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE expenses SET vehicle_id=999 WHERE id=?", (first,))
        income = self.db.execute("SELECT id FROM categories WHERE kind='income'").fetchone()[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE expenses SET kind='income',category_id=? WHERE id=?", (income, first))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("DELETE FROM vehicles WHERE id=?", (car,))
        self.db.execute("INSERT INTO vehicle_odometer VALUES (?,2026,120000,'a')", (car,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO vehicle_odometer VALUES (?,2026,1,'a')", (car,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO vehicle_odometer VALUES (?,2027,-5,'a')", (car,))
        self.db.execute("UPDATE expenses SET vehicle_id=NULL WHERE id=?", (first,))
        self.db.execute("DELETE FROM vehicles WHERE id=?", (car,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM vehicle_odometer").fetchone()[0], 0)

    def test_migration_6_transfers_cascade(self):
        self.db.commit()
        self.db.executescript(MIGRATIONS[1]); self.db.executescript(MIGRATIONS[2])
        self.db.execute("PRAGMA foreign_keys=OFF")
        self.db.executescript("BEGIN;" + MIGRATIONS[3] + "COMMIT;")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript("BEGIN;" + MIGRATIONS[4] + "COMMIT;")
        self.db.executescript("BEGIN;" + MIGRATIONS[5] + "COMMIT;")
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone()[0], 6)
        cats = dict(self.db.execute("SELECT kind,id FROM categories WHERE system='transfer'").fetchall())
        self.assertEqual(set(cats), {'expense', 'income'})
        t = self.db.execute("INSERT INTO transfers DEFAULT VALUES").lastrowid
        for kind, account in (('expense', 1), ('income', 2)):
            self.db.execute("INSERT INTO expenses(date,amount_cents,category_id,account_id,kind,transfer_id,created_by,updated_by) VALUES ('2024-01-01',5,?,?,?,?,'a','a')", (cats[kind], account, kind, t))
        self.db.execute("DELETE FROM transfers WHERE id=?", (t,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM expenses").fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
