#include "db.hpp"
#include "schema.hpp"
#include <filesystem>
#include <stdexcept>
namespace app {
static void check(int code, sqlite3* db) {
  if (code != SQLITE_OK) throw std::runtime_error(sqlite3_errmsg(db));
}
Statement::Statement(sqlite3* db, const std::string& sql) { check(sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt_, nullptr), db); }
Statement::~Statement() { sqlite3_finalize(stmt_); }
void Statement::bind(int index, const Value& value) {
  int rc;
  if (auto v = std::get_if<std::int64_t>(&value)) rc = sqlite3_bind_int64(stmt_, index, *v);
  else { const auto& s = std::get<std::string>(value); rc = sqlite3_bind_text(stmt_, index, s.data(), static_cast<int>(s.size()), SQLITE_TRANSIENT); }
  check(rc, sqlite3_db_handle(stmt_));
}
void Statement::bindAll(const std::vector<Value>& values) { int i = 1; for (const auto& v : values) bind(i++, v); }
bool Statement::step() {
  int rc = sqlite3_step(stmt_);
  if (rc == SQLITE_ROW) return true;
  if (rc == SQLITE_DONE) return false;
  throw std::runtime_error(sqlite3_errmsg(sqlite3_db_handle(stmt_)));
}
std::int64_t Statement::integer(int col) const { return sqlite3_column_int64(stmt_, col); }
std::string Statement::text(int col) const {
  auto p = sqlite3_column_text(stmt_, col); return p ? std::string(reinterpret_cast<const char*>(p), sqlite3_column_bytes(stmt_, col)) : "";
}
Database::Database(const std::string& path, const std::string& currency) {
  auto parent = std::filesystem::path(path).parent_path();
  if (!parent.empty()) std::filesystem::create_directories(parent);
  int rc = sqlite3_open_v2(path.c_str(), &db_, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nullptr);
  if (rc != SQLITE_OK) { std::string error = db_ ? sqlite3_errmsg(db_) : "SQLite open"; sqlite3_close(db_); db_ = nullptr; throw std::runtime_error(error); }
  try {
    check(sqlite3_busy_timeout(db_, 5000), db_);
    exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    Transaction tx(*this);
    int version;
    { Statement q(db_, "PRAGMA user_version"); q.step(); version = static_cast<int>(q.integer(0)); }
    if (version > 6) throw std::runtime_error("Base de dades d'una versió posterior");
    if (version == 0) exec(migration1);
    if (version < 2) exec(migration2);
    if (version < 3) exec(migration3);
    { Statement insert(db_, "INSERT OR IGNORE INTO metadata(key,value) VALUES ('currency',?)"); insert.bind(1, currency); insert.step(); }
    { Statement q(db_, "SELECT value FROM metadata WHERE key='currency'"); q.step();
      if (q.text(0) != currency) throw std::runtime_error("La moneda no coincideix amb la base de dades; no es converteixen imports automàticament"); }
    tx.commit();
    if (version < 4) {
      // Table rebuild: foreign keys must be off (a PRAGMA that only works outside a transaction),
      // otherwise DROP TABLE would cascade to expense_tags.
      exec("PRAGMA foreign_keys=OFF");
      try {
        Transaction rebuild(*this);
        exec(migration4);
        { Statement q(db_, "PRAGMA foreign_key_check"); if (q.step()) throw std::runtime_error("Migració 4: claus externes inconsistents"); }
        rebuild.commit();
      } catch (...) { exec("PRAGMA foreign_keys=ON"); throw; }
      exec("PRAGMA foreign_keys=ON");
    }
    if (version < 5) { Transaction tx5(*this); exec(migration5); tx5.commit(); }
    if (version < 6) { Transaction tx6(*this); exec(migration6); tx6.commit(); }
  } catch (...) { sqlite3_close(db_); db_ = nullptr; throw; }
}
Database::~Database() { sqlite3_close(db_); }
void Database::exec(const std::string& sql) {
  char* message = nullptr; int rc = sqlite3_exec(db_, sql.c_str(), nullptr, nullptr, &message);
  if (rc != SQLITE_OK) { std::string error = message ? message : "SQLite error"; sqlite3_free(message); throw std::runtime_error(error); }
}
std::int64_t Database::lastId() const { return sqlite3_last_insert_rowid(db_); }
int Database::changes() const { return sqlite3_changes(db_); }
Transaction::Transaction(Database& db) : db_(db) { db_.exec("BEGIN IMMEDIATE"); }
Transaction::~Transaction() { if (!committed_) { try { db_.exec("ROLLBACK"); } catch (...) {} } }
void Transaction::commit() { db_.exec("COMMIT"); committed_ = true; }
}
