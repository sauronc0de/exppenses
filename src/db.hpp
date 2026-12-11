#pragma once
#include <sqlite3.h>
#include <cstdint>
#include <mutex>
#include <string>
#include <variant>
#include <vector>
namespace app {
using Value = std::variant<std::int64_t, std::string>;
class Statement {
  sqlite3_stmt* stmt_ = nullptr;
public:
  Statement(sqlite3* db, const std::string& sql);
  ~Statement();
  Statement(const Statement&) = delete;
  Statement& operator=(const Statement&) = delete;
  void bind(int index, const Value& value);
  void bindAll(const std::vector<Value>& values);
  bool step();
  std::int64_t integer(int column) const;
  std::string text(int column) const;
};
class Database {
  sqlite3* db_ = nullptr;
public:
  std::mutex mutex;
  explicit Database(const std::string& path, const std::string& currency);
  ~Database();
  Database(const Database&) = delete;
  Database& operator=(const Database&) = delete;
  sqlite3* raw() { return db_; }
  void exec(const std::string& sql);
  std::int64_t lastId() const;
  int changes() const;
};
class Transaction {
  Database& db_; bool committed_ = false;
public:
  explicit Transaction(Database& db);
  ~Transaction();
  void commit();
};
}
