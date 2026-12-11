#include "config.hpp"
#include <cstdlib>
#include <regex>
#include <sstream>
#include <stdexcept>
namespace app {
static std::string env(const char* key, std::string fallback = "") {
  const char* p = std::getenv(key); return p ? p : fallback;
}
Config Config::load() {
  Config c;
  c.bind = env("EXPPENSES_BIND", c.bind);
  if (c.bind != "127.0.0.1" && c.bind != "::1") throw std::runtime_error("EXPPENSES_BIND ha de ser loopback");
  auto port = env("EXPPENSES_PORT", "8081");
  if (!std::regex_match(port, std::regex("[0-9]{1,5}"))) throw std::runtime_error("Port invàlid");
  c.port = std::stoi(port);
  if (c.port < 1 || c.port > 65535) throw std::runtime_error("Port invàlid");
  c.origin = env("EXPPENSES_ORIGIN");
  if (!std::regex_match(c.origin, std::regex("https://[A-Za-z0-9.-]+(:[0-9]{1,5})?")))
    throw std::runtime_error("EXPPENSES_ORIGIN obligatori: origen HTTPS exacte, sense barra final");
  c.currency = env("EXPPENSES_CURRENCY", "EUR");
  // All supported currencies have two fractional digits, matching integer cents.
  if (c.currency != "EUR" && c.currency != "USD" && c.currency != "GBP" && c.currency != "CHF")
    throw std::runtime_error("Moneda admesa: EUR, USD, GBP, CHF");
  c.database = env("EXPPENSES_DB", c.database); c.web = env("EXPPENSES_WEB", c.web);
  auto allowed = env("EXPPENSES_USERS");
  if (allowed.empty() || allowed.back() == ',') throw std::runtime_error("Cal configurar un o dos usuaris exactes");
  std::istringstream stream(allowed); std::string login; int i = 0;
  while (std::getline(stream, login, ',')) {
    if (++i > 2 || login.empty() || login.size() > 254 || login.find_first_of(" \t\r\n") != std::string::npos || c.users.count(login))
      throw std::runtime_error("EXPPENSES_USERS: un o dos logins únics, sense espais");
    std::string name = env(i == 1 ? "EXPPENSES_NAME_1" : "EXPPENSES_NAME_2", login);
    if (name.empty() || name.size() > 120) throw std::runtime_error("Nom invàlid");
    c.users.emplace(login, name);
  }
  return c;
}
}
