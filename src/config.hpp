#pragma once
#include <map>
#include <string>
namespace app {
struct Config {
  std::string bind = "127.0.0.1", origin, currency = "EUR", database = "data/expenses.sqlite", web = "web";
  int port = 8081;
  std::map<std::string, std::string> users;
  static Config load();
};
}
