#pragma once
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>
#include <cstdint>
namespace app {
using Json = nlohmann::json;
struct Error : std::runtime_error { int status; Error(int s, const std::string& message) : std::runtime_error(message), status(s) {} };
std::int64_t integer(const Json& j, const std::string& key, std::int64_t min, std::int64_t max);
std::string text(const Json& j, const std::string& key, std::size_t max, bool required = true);
void validDate(const std::string& s);
std::string nextDay(std::string s);
std::string today();
std::int64_t parseInt(const std::string& s, std::int64_t min, std::int64_t max);
void keys(const Json& j, std::initializer_list<const char*> allowed);
}
