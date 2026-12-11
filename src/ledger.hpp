#pragma once
#include "db.hpp"
#include "validation.hpp"
#include "httplib.h"
namespace app {
struct Filter {
  std::string from, to, where, order;
  std::vector<Value> params;
  std::vector<std::int64_t> compare;
  int page = 1, limit = 25;
  static Filter parse(const httplib::Request& request);
};
class Ledger {
  Database& db_;
  Json expense(std::int64_t id);
  Json transfer(std::int64_t id);
  Json rows(const Filter& filter);
  void reference(const std::string& table, std::int64_t id, bool existing);
public:
  explicit Ledger(Database& db) : db_(db) {}
  Json taxonomy();
  Json saveTaxonomy(const std::string& table, std::int64_t id, const Json& body);
  Json deleteTaxonomy(const std::string& table, std::int64_t id, const Json& body);
  Json saveOdometer(std::int64_t vehicle, std::int64_t year, const Json& body, const std::string& user);
  Json saveTransfer(std::int64_t id, const Json& body, const std::string& user);
  void deleteTransfer(std::int64_t id, const Json& body);
  Json saveExpense(std::int64_t id, const Json& body, const std::string& user);
  void deleteExpense(std::int64_t id, const Json& body);
  Json list(const Filter& filter);
  Json analytics(const Filter& filter);
  std::string csv(const Filter& filter, const std::string& currency);
};
}
