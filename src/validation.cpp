#include "validation.hpp"
#include <algorithm>
#include <charconv>
#include <ctime>
#include <iomanip>
#include <sstream>
namespace app {
std::int64_t integer(const Json& j, const std::string& key, std::int64_t min, std::int64_t max) {
  if (!j.contains(key) || !j.at(key).is_number_integer()) throw Error(422, "Enter obligatori: " + key);
  const auto& v = j.at(key);
  if (v.is_number_unsigned() && v.get<std::uint64_t>() > static_cast<std::uint64_t>(max)) throw Error(422, "Fora de rang: " + key);
  auto n = v.get<std::int64_t>(); if (n < min || n > max) throw Error(422, "Fora de rang: " + key); return n;
}
std::string text(const Json& j, const std::string& key, std::size_t max, bool required) {
  if (!j.contains(key) && !required) return "";
  if (!j.contains(key) || !j.at(key).is_string()) throw Error(422, "Text obligatori: " + key);
  auto s = j.at(key).get<std::string>();
  if (s.size() > max || (required && s.find_first_not_of(" \t\r\n") == std::string::npos)) throw Error(422, "Longitud invàlida: " + key);
  for (unsigned char c : s) if (c < 32 && c != '\n' && c != '\t') throw Error(422, "Caràcter de control invàlid");
  return s;
}
static int days(int y, int m) { static const int d[] = {31,28,31,30,31,30,31,31,30,31,30,31}; return d[m-1] + (m == 2 && y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)); }
void validDate(const std::string& s) {
  if (s.size() != 10 || s[4] != '-' || s[7] != '-') throw Error(422, "Data ISO invàlida (AAAA-MM-DD)");
  for (std::size_t i = 0; i < s.size(); ++i) if (i != 4 && i != 7 && (s[i] < '0' || s[i] > '9')) throw Error(422, "Data invàlida");
  int y = std::stoi(s.substr(0,4)), m = std::stoi(s.substr(5,2)), d = std::stoi(s.substr(8,2));
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > days(y,m)) throw Error(422, "Data inexistent o fora de 1900–2100");
}
std::string nextDay(std::string s) {
  int y = std::stoi(s.substr(0,4)), m = std::stoi(s.substr(5,2)), d = std::stoi(s.substr(8,2));
  if (++d > days(y,m)) { d = 1; if (++m > 12) { m = 1; ++y; } }
  std::ostringstream out; out << std::setfill('0') << std::setw(4) << y << '-' << std::setw(2) << m << '-' << std::setw(2) << d; return out.str();
}
std::string today() { auto now = std::time(nullptr); std::tm t{}; gmtime_r(&now, &t); char s[11]; std::strftime(s, sizeof(s), "%Y-%m-%d", &t); return s; }
std::int64_t parseInt(const std::string& s, std::int64_t min, std::int64_t max) {
  std::int64_t n = 0; auto result = std::from_chars(s.data(), s.data()+s.size(), n);
  if (s.empty() || result.ec != std::errc{} || result.ptr != s.data()+s.size() || n < min || n > max) throw Error(422, "Enter de consulta invàlid"); return n;
}
void keys(const Json& j, std::initializer_list<const char*> allowed) {
  if (!j.is_object()) throw Error(422, "Cal un objecte JSON");
  for (auto it = j.begin(); it != j.end(); ++it) if (std::none_of(allowed.begin(), allowed.end(), [&](const char* k){ return it.key() == k; })) throw Error(422, "Camp desconegut: " + it.key());
}
}
