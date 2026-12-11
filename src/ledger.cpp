#include "ledger.hpp"
#include <algorithm>
#include <limits>
#include <map>
#include <set>
#include <sstream>
namespace app {
constexpr std::int64_t maxId = 9007199254740991LL;
static void tableValid(const std::string& table) {
  if (table != "categories" && table != "accounts" && table != "tags" && table != "groups" && table != "vehicles") throw Error(404, "Taxonomia inexistent");
}
// API name -> SQL table ("groups" is an SQL keyword).
static std::string sqlTable(const std::string& table) { return table == "groups" ? "category_groups" : table; }
Filter Filter::parse(const httplib::Request& r) {
  Filter f; const std::set<std::string> allowed = {"from","to","q","category","account","tag","type","sort","direction","page","limit","compare","kind","group","vehicle","not_tag"};
  for (const auto& p : r.params) if (!allowed.count(p.first) || r.get_param_value_count(p.first) != 1) throw Error(422, "Filtre desconegut o duplicat");
  auto get = [&](const char* key, const std::string& fallback = "") { return r.has_param(key) ? r.get_param_value(key) : fallback; };
  auto year = today().substr(0,4);
  f.from = get("from", year + "-01-01"); f.to = get("to", year + "-12-31");
  validDate(f.from); validDate(f.to);
  if (f.from > f.to) throw Error(422, "L'inici ha de ser anterior al final");
  int span = 0; for (auto d = f.from; d <= f.to; d = nextDay(d)) if (++span > 3660) throw Error(422, "El període màxim és de 3.660 dies");
  f.where = " WHERE e.date >= ? AND e.date <= ?"; f.params = {f.from, f.to};
  auto q = get("q");
  if (q.size() > 240) throw Error(422, "Cerca massa llarga");
  if (!q.empty()) {
    std::string escaped; for (char c : q) { if (c == '%' || c == '_' || c == '\\') escaped += '\\'; escaped += c; }
    f.where += R"SQL( AND (e.description LIKE ? ESCAPE '\' OR e.notes LIKE ? ESCAPE '\'))SQL";
    f.params.emplace_back("%" + escaped + "%"); f.params.emplace_back("%" + escaped + "%");
  }
  for (const auto& field : {"category", "account"}) if (!get(field).empty()) {
    f.where += " AND e." + std::string(field) + "_id=?"; f.params.emplace_back(parseInt(get(field),1,maxId));
  }
  // Without an account filter a transfer is listed once (its outgoing side); with one, the side of that account.
  if (get("account").empty()) f.where += " AND NOT (e.transfer_id IS NOT NULL AND e.kind='income')";
  if (!get("group").empty()) {
    f.where += " AND e.category_id IN (SELECT id FROM categories WHERE group_id=?)"; f.params.emplace_back(parseInt(get("group"),1,maxId));
  }
  if (!get("vehicle").empty()) {
    f.where += " AND e.vehicle_id=?"; f.params.emplace_back(parseInt(get("vehicle"),1,maxId));
  }
  if (!get("not_tag").empty()) {
    f.where += " AND NOT EXISTS (SELECT 1 FROM expense_tags et WHERE et.expense_id=e.id AND et.tag_id=?)";
    f.params.emplace_back(parseInt(get("not_tag"),1,maxId));
  }
  if (!get("tag").empty()) {
    f.where += " AND EXISTS (SELECT 1 FROM expense_tags et WHERE et.expense_id=e.id AND et.tag_id=?)";
    f.params.emplace_back(parseInt(get("tag"),1,maxId));
  }
  auto type = get("type");
  if (!type.empty()) {
    if (type != "fixed" && type != "variable" && type != "none") throw Error(422, "Tipus invàlid");
    f.where += " AND e.type=?"; f.params.emplace_back(type == "none" ? "" : type);
  }
  auto kind = get("kind");
  if (!kind.empty()) {
    if (kind != "expense" && kind != "income" && kind != "transfer") throw Error(422, "Tipus de moviment invàlid");
    if (kind == "transfer") f.where += " AND e.transfer_id IS NOT NULL";
    else { f.where += " AND e.kind=? AND e.transfer_id IS NULL"; f.params.emplace_back(kind); }
  }
  const std::map<std::string,std::string> sorts = {{"date","e.date"},{"amount","e.amount_cents"},{"description","e.description COLLATE NOCASE"},{"category","c.name COLLATE NOCASE"},{"account","a.name COLLATE NOCASE"}};
  auto sort = get("sort", "date"), direction = get("direction", "desc");
  if (!sorts.count(sort) || (direction != "asc" && direction != "desc")) throw Error(422, "Ordre invàlid");
  f.order = " ORDER BY " + sorts.at(sort) + " " + direction + ", e.id " + direction;
  f.page = static_cast<int>(parseInt(get("page","1"),1,100000)); f.limit = static_cast<int>(parseInt(get("limit","25"),1,100));
  auto compare = get("compare");
  if (!compare.empty()) {
    if (compare.back() == ',') throw Error(422, "Comparació invàlida");
    std::istringstream input(compare); std::string id; std::set<std::int64_t> seen;
    while (std::getline(input,id,',')) { auto n = parseInt(id,1,maxId); if (!seen.insert(n).second || seen.size() > 20) throw Error(422, "Trieu fins a 20 categories diferents"); f.compare.push_back(n); }
  }
  return f;
}
Json Ledger::taxonomy() {
  std::lock_guard<std::mutex> lock(db_.mutex); Json result = Json::object();
  for (const std::string table : {"categories","accounts","tags","groups","vehicles"}) {
    bool kinded = table == "categories" || table == "groups", categories = table == "categories";
    Statement q(db_.raw(), "SELECT id,name,archived,version" + std::string(kinded ? ",kind" : "") + std::string(categories ? ",COALESCE(group_id,0),system" : "") + " FROM " + sqlTable(table) + " ORDER BY archived,name COLLATE NOCASE");
    result[table] = Json::array();
    while (q.step()) {
      Json item = {{"id",q.integer(0)},{"name",q.text(1)},{"archived",q.integer(2)!=0},{"version",q.integer(3)}};
      if (kinded) item["kind"] = q.text(4);
      if (categories) { item["group_id"] = q.integer(5) ? Json(q.integer(5)) : Json(nullptr); if (!q.text(6).empty()) item["system"] = q.text(6); }
      result[table].push_back(item);
    }
  }
  // Each vehicle carries its yearly odometer readings: {"2026": 120000, ...}.
  std::map<std::int64_t,Json> readings;
  { Statement q(db_.raw(),"SELECT vehicle_id,year,km FROM vehicle_odometer ORDER BY year"); while (q.step()) { auto& r = readings[q.integer(0)]; if (r.is_null()) r = Json::object(); r[std::to_string(q.integer(1))] = q.integer(2); } }
  for (auto& v : result["vehicles"]) { auto it = readings.find(v["id"].get<std::int64_t>()); v["odometer"] = it == readings.end() ? Json::object() : it->second; }
  return result;
}
Json Ledger::saveOdometer(std::int64_t vehicle, std::int64_t year, const Json& body, const std::string& user) {
  keys(body,{"km"}); if (!body.contains("km")) throw Error(422,"Falta km");
  if (year < 1900 || year > 2100) throw Error(422,"Any invàlid");
  std::lock_guard<std::mutex> lock(db_.mutex); Transaction tx(db_);
  { Statement q(db_.raw(),"SELECT 1 FROM vehicles WHERE id=?"); q.bind(1,vehicle); if (!q.step()) throw Error(404,"Vehicle inexistent"); }
  if (body["km"].is_null()) { Statement q(db_.raw(),"DELETE FROM vehicle_odometer WHERE vehicle_id=? AND year=?"); q.bindAll({vehicle,year}); q.step(); tx.commit(); return {{"vehicle_id",vehicle},{"year",year},{"km",nullptr}}; }
  auto km = integer(body,"km",0,10000000);
  Statement q(db_.raw(),"INSERT INTO vehicle_odometer(vehicle_id,year,km,updated_by) VALUES (?,?,?,?) ON CONFLICT(vehicle_id,year) DO UPDATE SET km=excluded.km,updated_by=excluded.updated_by");
  q.bindAll({vehicle,year,km,user}); q.step(); tx.commit(); return {{"vehicle_id",vehicle},{"year",year},{"km",km}};
}
Json Ledger::saveTaxonomy(const std::string& table, std::int64_t id, const Json& body) {
  tableValid(table); keys(body, {"name","archived","version","kind","group_id"}); auto name = text(body,"name",80);
  const bool categories = table == "categories", kinded = categories || table == "groups";
  const auto sql = sqlTable(table);
  if (body.contains("kind") && !kinded) throw Error(422,"Només les categories i els grups tenen tipus");
  if (body.contains("group_id") && !categories) throw Error(422,"Només les categories poden tenir grup");
  auto kind = body.contains("kind") ? text(body,"kind",8) : std::string();
  if (!kind.empty() && kind != "expense" && kind != "income") throw Error(422,"Tipus invàlid");
  // group_id: absent = keep (or none on create), null = no group, integer = that group.
  bool setGroup = body.contains("group_id"); std::int64_t group = 0;
  if (setGroup && !body["group_id"].is_null()) group = integer(body,"group_id",1,maxId);
  // Trim simple surrounding whitespace; preserve Unicode names as entered.
  name = name.substr(name.find_first_not_of(" \t\n")); name.erase(name.find_last_not_of(" \t\n")+1);
  bool archived = false;
  if (body.contains("archived")) { if (!body["archived"].is_boolean()) throw Error(422,"archived ha de ser booleà"); archived = body["archived"].get<bool>(); }
  std::lock_guard<std::mutex> lock(db_.mutex); Transaction tx(db_);
  { Statement q(db_.raw(),"SELECT id FROM " + sql + " WHERE name=? COLLATE NOCASE AND id<>?"); q.bindAll({name,id}); if (q.step()) throw Error(409,"Aquest nom ja existeix"); }
  std::string currentKind = kind.empty() ? "expense" : kind; std::int64_t currentGroup = 0;
  if (id && categories) { Statement q(db_.raw(),"SELECT system FROM categories WHERE id=?"); q.bind(1,id); if (q.step() && !q.text(0).empty()) throw Error(422,"Aquesta categoria és del sistema (transferències) i no es pot modificar"); }
  if (id) {
    auto version = integer(body,"version",1,maxId);
    if (kinded) {
      Statement k(db_.raw(),"SELECT kind" + std::string(categories ? ",COALESCE(group_id,0)" : "") + " FROM " + sql + " WHERE id=?"); k.bind(1,id);
      if (k.step()) {
        if (!kind.empty() && k.text(0) != kind) throw Error(422,"No es pot canviar el tipus d'un element existent");
        currentKind = k.text(0); if (categories) currentGroup = k.integer(1);
      }
    }
    Statement q(db_.raw(),"UPDATE " + sql + " SET name=?,archived=?,version=version+1 WHERE id=? AND version=?");
    q.bindAll({name,static_cast<std::int64_t>(archived),id,version}); q.step(); if (!db_.changes()) throw Error(409,"L'element ha canviat o s'ha eliminat. Actualitzeu la pàgina.");
  } else {
    { Statement q(db_.raw(),"SELECT count(*) FROM " + sql); q.step(); if (q.integer(0)>=500) throw Error(409,"Límit de 500 elements per taxonomia"); }
    if (kinded) { Statement q(db_.raw(),"INSERT INTO " + sql + "(name,archived,kind) VALUES (?,?,?)"); q.bindAll({name,static_cast<std::int64_t>(archived),currentKind}); q.step(); }
    else { Statement q(db_.raw(),"INSERT INTO " + sql + "(name,archived) VALUES (?,?)"); q.bindAll({name,static_cast<std::int64_t>(archived)}); q.step(); }
    id = db_.lastId();
  }
  if (categories && setGroup && group != currentGroup) {
    if (group) {
      Statement g(db_.raw(),"SELECT kind,archived FROM category_groups WHERE id=?"); g.bind(1,group);
      if (!g.step()) throw Error(422,"Grup inexistent");
      if (g.integer(1)) throw Error(422,"No es poden assignar grups arxivats");
      if (g.text(0) != currentKind) throw Error(422, currentKind == "income" ? "Trieu un grup d'ingressos" : "Trieu un grup de despeses");
      Statement u(db_.raw(),"UPDATE categories SET group_id=? WHERE id=?"); u.bindAll({group,id}); u.step();
    } else { Statement u(db_.raw(),"UPDATE categories SET group_id=NULL WHERE id=?"); u.bind(1,id); u.step(); }
  }
  Statement q(db_.raw(),"SELECT id,name,archived,version" + std::string(kinded ? ",kind" : "") + std::string(categories ? ",COALESCE(group_id,0)" : "") + " FROM " + sql + " WHERE id=?"); q.bind(1,id); q.step();
  Json result = {{"id",q.integer(0)},{"name",q.text(1)},{"archived",q.integer(2)!=0},{"version",q.integer(3)}};
  if (kinded) result["kind"] = q.text(4);
  if (categories) result["group_id"] = q.integer(5) ? Json(q.integer(5)) : Json(nullptr);
  tx.commit(); return result;
}
Json Ledger::deleteTaxonomy(const std::string& table, std::int64_t id, const Json& body) {
  tableValid(table); keys(body,{"version"}); auto version = integer(body,"version",1,maxId); const auto sql = sqlTable(table);
  std::lock_guard<std::mutex> lock(db_.mutex); Transaction tx(db_);
  { Statement q(db_.raw(),"SELECT version FROM " + sql + " WHERE id=?"); q.bind(1,id); if (!q.step()) throw Error(404,"Element inexistent"); if (q.integer(0)!=version) throw Error(409,"L'element ha canviat. Actualitzeu la pàgina."); }
  if (table == "categories") { Statement q(db_.raw(),"SELECT system FROM categories WHERE id=?"); q.bind(1,id); if (q.step() && !q.text(0).empty()) throw Error(422,"Aquesta categoria és del sistema (transferències) i no es pot eliminar"); }
  if (table == "groups") {
    // A group holds no movements: deleting it only ungroups its categories (ON DELETE SET NULL).
    Statement q(db_.raw(),"DELETE FROM category_groups WHERE id=?"); q.bind(1,id); q.step(); tx.commit(); return {{"archived",false},{"deleted",true}};
  }
  bool used;
  { Statement q(db_.raw(), table == "tags" ? "SELECT 1 FROM expense_tags WHERE tag_id=? LIMIT 1" : "SELECT 1 FROM expenses WHERE " + std::string(table == "categories" ? "category_id" : table == "vehicles" ? "vehicle_id" : "account_id") + "=? LIMIT 1"); q.bind(1,id); used = q.step(); }
  Statement q(db_.raw(), used ? "UPDATE " + sql + " SET archived=1,version=version+1 WHERE id=?" : "DELETE FROM " + sql + " WHERE id=?"); q.bind(1,id); q.step(); tx.commit(); return {{"archived",used},{"deleted",!used}};
}
void Ledger::reference(const std::string& table, std::int64_t id, bool existing) {
  Statement q(db_.raw(),"SELECT archived FROM " + table + " WHERE id=?"); q.bind(1,id);
  if (!q.step()) throw Error(422,"Referència inexistent: " + table);
  if (q.integer(0) && !existing) throw Error(422,"No es poden assignar elements arxivats");
}
Json Ledger::expense(std::int64_t id) {
  Statement q(db_.raw(),"SELECT id,date,amount_cents,description,notes,category_id,account_id,type,version,created_by,updated_by,created_at,updated_at,kind,COALESCE(vehicle_id,0),COALESCE(transfer_id,0) FROM expenses WHERE id=?"); q.bind(1,id);
  if (!q.step()) throw Error(404,"Moviment inexistent");
  Json e = {{"id",q.integer(0)},{"date",q.text(1)},{"amount_cents",q.integer(2)},{"description",q.text(3)},{"notes",q.text(4)},{"category_id",q.integer(5)},{"account_id",q.integer(6)},{"type",q.text(7)},{"version",q.integer(8)},{"created_by",q.text(9)},{"updated_by",q.text(10)},{"created_at",q.text(11)},{"updated_at",q.text(12)},{"kind",q.text(13)},{"vehicle_id",q.integer(14) ? Json(q.integer(14)) : Json(nullptr)},{"transfer_id",q.integer(15) ? Json(q.integer(15)) : Json(nullptr)},{"tags",Json::array()}};
  Statement tags(db_.raw(),"SELECT tag_id FROM expense_tags WHERE expense_id=? ORDER BY tag_id"); tags.bind(1,id); while (tags.step()) e["tags"].push_back(tags.integer(0)); return e;
}
Json Ledger::saveExpense(std::int64_t id, const Json& b, const std::string& user) {
  keys(b,{"date","amount_cents","description","notes","category_id","account_id","type","tags","version","kind","vehicle_id"});
  auto requestedKind = text(b,"kind",8,false);
  if (!requestedKind.empty() && requestedKind != "expense" && requestedKind != "income") throw Error(422,"Tipus de moviment invàlid");
  auto date = text(b,"date",10); validDate(date); auto amount = integer(b,"amount_cents",1,10000000000LL);
  auto description = text(b,"description",240,false), notes = text(b,"notes",4000,false), type = text(b,"type",8,false);
  if (type != "" && type != "fixed" && type != "variable") throw Error(422,"Tipus invàlid");
  auto category = integer(b,"category_id",1,maxId), account = integer(b,"account_id",1,maxId);
  std::set<std::int64_t> tags;
  if (b.contains("tags")) {
    if (!b["tags"].is_array() || b["tags"].size()>10) throw Error(422,"Màxim 10 etiquetes");
    for (const auto& t : b["tags"]) { auto n = integer(Json{{"id",t}},"id",1,maxId); if (!tags.insert(n).second) throw Error(422,"Etiqueta duplicada"); }
  }
  // vehicle_id: absent = keep (or none on create), null = none, integer = that vehicle.
  bool setVehicle = b.contains("vehicle_id"); std::int64_t vehicle = 0;
  if (setVehicle && !b["vehicle_id"].is_null()) vehicle = integer(b,"vehicle_id",1,maxId);
  std::lock_guard<std::mutex> lock(db_.mutex); Transaction tx(db_); Json old;
  if (id) { old = expense(id); if (!old["transfer_id"].is_null()) throw Error(422,"És una transferència: editeu-la com a transferència"); if (integer(b,"version",1,maxId) != old["version"].get<std::int64_t>()) throw Error(409,"Aquesta despesa ha canviat. Tanqueu i actualitzeu abans d'editar-la."); }
  // Without an explicit kind, an edit keeps the existing one and a new movement is an expense.
  std::string kind = !requestedKind.empty() ? requestedKind : id ? old["kind"].get<std::string>() : std::string("expense");
  reference("categories",category,id && old["category_id"] == category); reference("accounts",account,id && old["account_id"] == account);
  { Statement k(db_.raw(),"SELECT kind,system FROM categories WHERE id=?"); k.bind(1,category); k.step();
    if (!k.text(1).empty()) throw Error(422,"Les categories de transferència només es fan servir des de «Transferència»");
    if (k.text(0) != kind) throw Error(422, kind == "income" ? "Trieu una categoria d'ingrés" : "Trieu una categoria de despesa"); }
  if (!setVehicle && id && !old["vehicle_id"].is_null()) vehicle = old["vehicle_id"].get<std::int64_t>();
  if (vehicle) {
    if (kind != "expense") throw Error(422,"Els ingressos no poden tenir vehicle");
    reference("vehicles",vehicle,id && old["vehicle_id"] == vehicle);
  }
  for (auto tag : tags) { bool retained = id && std::find(old["tags"].begin(),old["tags"].end(),Json(tag)) != old["tags"].end(); reference("tags",tag,retained); }
  if (id) {
    Statement q(db_.raw(),"UPDATE expenses SET date=?,amount_cents=?,description=?,notes=?,category_id=?,account_id=?,type=?,kind=?,vehicle_id=NULLIF(?,0),updated_by=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND version=?");
    q.bindAll({date,amount,description,notes,category,account,type,kind,vehicle,user,id,integer(b,"version",1,maxId)}); q.step(); if (!db_.changes()) throw Error(409,"Conflicte de versió");
    Statement clear(db_.raw(),"DELETE FROM expense_tags WHERE expense_id=?"); clear.bind(1,id); clear.step();
  } else {
    { Statement q(db_.raw(),"SELECT count(*) FROM expenses"); q.step(); if(q.integer(0)>=100000) throw Error(409,"Límit de 100.000 moviments"); }
    Statement q(db_.raw(),"INSERT INTO expenses(date,amount_cents,description,notes,category_id,account_id,type,kind,vehicle_id,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,NULLIF(?,0),?,?)"); q.bindAll({date,amount,description,notes,category,account,type,kind,vehicle,user,user}); q.step(); id = db_.lastId();
  }
  for (auto tag : tags) { Statement q(db_.raw(),"INSERT INTO expense_tags(expense_id,tag_id) VALUES (?,?)"); q.bindAll({id,tag}); q.step(); }
  auto result = expense(id); tx.commit(); return result;
}
void Ledger::deleteExpense(std::int64_t id, const Json& b) {
  keys(b,{"version"}); auto version = integer(b,"version",1,maxId); std::lock_guard<std::mutex> lock(db_.mutex); Transaction tx(db_);
  auto old = expense(id); if (!old["transfer_id"].is_null()) throw Error(422,"És una transferència: elimineu-la com a transferència");
  if (old["version"] != version) throw Error(409,"El moviment ha canviat. Actualitzeu abans d'eliminar-lo.");
  Statement q(db_.raw(),"DELETE FROM expenses WHERE id=? AND version=?"); q.bindAll({id,version}); q.step(); tx.commit();
}
Json Ledger::transfer(std::int64_t id) {
  Statement t(db_.raw(),"SELECT version FROM transfers WHERE id=?"); t.bind(1,id); if (!t.step()) throw Error(404,"Transferència inexistent");
  Json result = {{"id",id},{"version",t.integer(0)}};
  Statement q(db_.raw(),"SELECT kind,account_id,date,amount_cents,description,notes FROM expenses WHERE transfer_id=?"); q.bind(1,id);
  while (q.step()) { result[q.text(0) == "expense" ? "from_account_id" : "to_account_id"] = q.integer(1); result["date"] = q.text(2); result["amount_cents"] = q.integer(3); result["description"] = q.text(4); result["notes"] = q.text(5); }
  return result;
}
Json Ledger::saveTransfer(std::int64_t id, const Json& b, const std::string& user) {
  keys(b,{"date","amount_cents","from_account_id","to_account_id","description","notes","version"});
  auto date = text(b,"date",10); validDate(date); auto amount = integer(b,"amount_cents",1,10000000000LL);
  auto description = text(b,"description",240,false), notes = text(b,"notes",4000,false);
  auto from = integer(b,"from_account_id",1,maxId), to = integer(b,"to_account_id",1,maxId);
  if (from == to) throw Error(422,"Trieu dos comptes diferents");
  std::lock_guard<std::mutex> lock(db_.mutex); Transaction tx(db_); Json old;
  if (id) { old = transfer(id); if (integer(b,"version",1,maxId) != old["version"].get<std::int64_t>()) throw Error(409,"Aquesta transferència ha canviat. Tanqueu i actualitzeu abans d'editar-la."); }
  reference("accounts",from,id && (old["from_account_id"] == from || old["to_account_id"] == from));
  reference("accounts",to,id && (old["from_account_id"] == to || old["to_account_id"] == to));
  std::int64_t out = 0, in = 0;
  { Statement q(db_.raw(),"SELECT id,kind FROM categories WHERE system='transfer'"); while (q.step()) (q.text(1) == "expense" ? out : in) = q.integer(0); }
  if (!out || !in) throw Error(500,"Falten les categories de transferència");
  if (id) {
    Statement v(db_.raw(),"UPDATE transfers SET version=version+1 WHERE id=? AND version=?"); v.bindAll({id,integer(b,"version",1,maxId)}); v.step(); if (!db_.changes()) throw Error(409,"Conflicte de versió");
    for (const auto& [kind, account] : {std::pair<std::string,std::int64_t>{"expense",from},{"income",to}}) {
      Statement q(db_.raw(),"UPDATE expenses SET date=?,amount_cents=?,description=?,notes=?,account_id=?,updated_by=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE transfer_id=? AND kind=?");
      q.bindAll({date,amount,description,notes,account,user,id,kind}); q.step();
    }
  } else {
    { Statement q(db_.raw(),"SELECT count(*) FROM expenses"); q.step(); if(q.integer(0)>=99999) throw Error(409,"Límit de 100.000 moviments"); }
    { Statement q(db_.raw(),"INSERT INTO transfers DEFAULT VALUES"); q.step(); id = db_.lastId(); }
    for (const auto& [kind, account, category] : {std::tuple<std::string,std::int64_t,std::int64_t>{"expense",from,out},{"income",to,in}}) {
      Statement q(db_.raw(),"INSERT INTO expenses(date,amount_cents,description,notes,category_id,account_id,type,kind,transfer_id,created_by,updated_by) VALUES (?,?,?,?,?,?,'',?,?,?,?)");
      q.bindAll({date,amount,description,notes,category,account,kind,id,user,user}); q.step();
    }
  }
  auto result = transfer(id); tx.commit(); return result;
}
void Ledger::deleteTransfer(std::int64_t id, const Json& b) {
  keys(b,{"version"}); auto version = integer(b,"version",1,maxId); std::lock_guard<std::mutex> lock(db_.mutex); Transaction tx(db_);
  auto old = transfer(id); if (old["version"] != version) throw Error(409,"La transferència ha canviat. Actualitzeu abans d'eliminar-la.");
  // ON DELETE CASCADE removes both movements (and their tags).
  Statement q(db_.raw(),"DELETE FROM transfers WHERE id=? AND version=?"); q.bindAll({id,version}); q.step(); tx.commit();
}
Json Ledger::rows(const Filter& f) {
  Statement q(db_.raw(),"SELECT e.id,e.date,e.amount_cents,e.description,e.notes,e.category_id,e.account_id,e.type,e.version,c.name,a.name,e.updated_by,e.updated_at,e.kind,COALESCE(c.group_id,0),COALESCE(g.name,''),COALESCE(e.vehicle_id,0),COALESCE(v.name,''),COALESCE(e.transfer_id,0),COALESCE(t.version,0),COALESCE(o.account_id,0),COALESCE(oa.name,''),e.created_by,e.created_at FROM expenses e JOIN categories c ON c.id=e.category_id JOIN accounts a ON a.id=e.account_id LEFT JOIN category_groups g ON g.id=c.group_id LEFT JOIN vehicles v ON v.id=e.vehicle_id LEFT JOIN transfers t ON t.id=e.transfer_id LEFT JOIN expenses o ON o.transfer_id=e.transfer_id AND o.id<>e.id LEFT JOIN accounts oa ON oa.id=o.account_id" + f.where + f.order);
  q.bindAll(f.params); Json result = Json::array(); std::map<std::int64_t,std::size_t> positions;
  while(q.step()) { positions[q.integer(0)] = result.size(); result.push_back({{"id",q.integer(0)},{"date",q.text(1)},{"amount_cents",q.integer(2)},{"description",q.text(3)},{"notes",q.text(4)},{"category_id",q.integer(5)},{"account_id",q.integer(6)},{"type",q.text(7)},{"version",q.integer(8)},{"category",q.text(9)},{"account",q.text(10)},{"updated_by",q.text(11)},{"updated_at",q.text(12)},{"kind",q.text(13)},{"group_id",q.integer(14) ? Json(q.integer(14)) : Json(nullptr)},{"group",q.text(15)},{"vehicle_id",q.integer(16) ? Json(q.integer(16)) : Json(nullptr)},{"vehicle",q.text(17)},{"transfer_id",q.integer(18) ? Json(q.integer(18)) : Json(nullptr)},{"transfer_version",q.integer(19)},{"transfer_account_id",q.integer(20) ? Json(q.integer(20)) : Json(nullptr)},{"transfer_account",q.text(21)},{"created_by",q.text(22)},{"created_at",q.text(23)},{"tags",Json::array()},{"tag_names",Json::array()}}); }
  Statement tq(db_.raw(),"SELECT et.expense_id,t.id,t.name FROM expense_tags et JOIN tags t ON t.id=et.tag_id JOIN expenses e ON e.id=et.expense_id" + f.where + " ORDER BY t.name,t.id"); tq.bindAll(f.params);
  while(tq.step()) { auto it = positions.find(tq.integer(0)); if (it != positions.end()) { result[it->second]["tags"].push_back(tq.integer(1)); result[it->second]["tag_names"].push_back(tq.text(2)); } }
  return result;
}
Json Ledger::list(const Filter& f) {
  std::lock_guard<std::mutex> lock(db_.mutex); auto all = rows(f); Json items = Json::array(); std::int64_t total = 0;
  std::int64_t income = 0;
  for(const auto& e : all) if (e["transfer_id"].is_null()) (e["kind"] == "income" ? income : total) += e["amount_cents"].get<std::int64_t>();
  auto start = static_cast<std::size_t>(f.page-1)*f.limit;
  for(auto i = start; i < all.size() && i < start + f.limit; ++i) items.push_back(all[i]);
  return {{"items",items},{"count",all.size()},{"total_cents",total},{"income_total_cents",income},{"page",f.page},{"limit",f.limit}};
}
Json Ledger::analytics(const Filter& f) {
  // Top-level totals, series and categories describe expenses (as before);
  // "income" holds the same aggregates for incomes, and balance = income - expenses.
  std::lock_guard<std::mutex> lock(db_.mutex); auto all = rows(f);
  struct Side { std::map<std::string,std::int64_t> daily, monthly; std::map<std::int64_t,std::int64_t> categories; std::int64_t total = 0, count = 0; };
  Side spent, earned;
  std::map<std::int64_t,std::string> names; std::map<std::int64_t,std::map<std::string,std::int64_t>> comparison;
  for(auto d=f.from; d<=f.to; d=nextDay(d)) { spent.daily[d]=0; spent.monthly[d.substr(0,7)]=0; }
  earned.daily = spent.daily; earned.monthly = spent.monthly;
  std::map<std::int64_t,std::int64_t> groups;
  struct Car { std::string name; std::int64_t total = 0, count = 0; std::map<std::int64_t,std::int64_t> categories; };
  std::map<std::int64_t,Car> vehicles;
  { Statement q(db_.raw(),"SELECT id,name,COALESCE(group_id,0) FROM categories ORDER BY name"); while(q.step()) { names[q.integer(0)]=q.text(1); groups[q.integer(0)]=q.integer(2); } }
  for(auto id:f.compare) { if(!names.count(id)) throw Error(422,"Categoria de comparació inexistent"); comparison[id]=spent.monthly; }
  for(const auto& e:all) {
    if(!e["transfer_id"].is_null()) continue; // moving money between own accounts is neither spending nor income
    auto n=e["amount_cents"].get<std::int64_t>(), id=e["category_id"].get<std::int64_t>(); auto date=e["date"].get<std::string>();
    Side& side = e["kind"] == "income" ? earned : spent;
    side.total+=n; ++side.count; side.daily[date]+=n; side.monthly[date.substr(0,7)]+=n; side.categories[id]+=n;
    if(comparison.count(id)) comparison[id][date.substr(0,7)]+=n;
    if(e["kind"] == "expense" && !e["vehicle_id"].is_null()) {
      auto& v = vehicles[e["vehicle_id"].get<std::int64_t>()]; v.name = e["vehicle"].get<std::string>(); v.total += n; ++v.count; v.categories[id] += n;
    }
  }
  Json vehicleList = Json::array();
  for(const auto& v:vehicles) {
    Json categories = Json::array();
    for(const auto& c:v.second.categories) categories.push_back({{"id",c.first},{"name",names.at(c.first)},{"total_cents",c.second}});
    vehicleList.push_back({{"id",v.first},{"name",v.second.name},{"count",v.second.count},{"total_cents",v.second.total},{"categories",categories}});
  }
  auto series=[](const std::map<std::string,std::int64_t>& values){ Json a=Json::array(); for(const auto& v:values) a.push_back({{"date",v.first},{"total_cents",v.second}}); return a; };
  auto cats=[&](const Side& side){ Json a=Json::array(); for(const auto& c:side.categories) a.push_back({{"id",c.first},{"name",names.at(c.first)},{"group_id",groups.at(c.first) ? Json(groups.at(c.first)) : Json(nullptr)},{"total_cents",c.second}}); return a; };
  // Average is an exact rational in cents, with an explicitly rounded display value.
  auto average=[](const Side& side){ return side.count ? (side.total + side.count/2)/side.count : 0; };
  Json comparisons=Json::array();
  for(auto id:f.compare) { std::int64_t sum=0; for(const auto& m:comparison[id]) sum+=m.second; comparisons.push_back({{"id",id},{"name",names.at(id)},{"total_cents",sum},{"monthly",series(comparison[id])}}); }
  Json income = {{"count",earned.count},{"total_cents",earned.total},{"average_cents",average(earned)},{"daily",series(earned.daily)},{"monthly",series(earned.monthly)},{"categories",cats(earned)}};
  return {{"from",f.from},{"to",f.to},{"count",spent.count},{"total_cents",spent.total},{"average_cents",average(spent)},{"average_numerator_cents",spent.total},{"average_denominator",spent.count},
          {"daily",series(spent.daily)},{"monthly",series(spent.monthly)},{"categories",cats(spent)},{"comparison",comparisons},{"income",income},{"balance_cents",earned.total-spent.total},{"vehicles",vehicleList}};
}
static std::string csvCell(std::string s) {
  // Prefix before quoting: leading whitespace/control characters cannot hide a formula.
  auto first = s.find_first_not_of(" \t\r\n");
  if ((!s.empty() && (s[0]=='\t' || s[0]=='\r' || s[0]=='\n')) || (first!=std::string::npos && std::string("=+-@").find(s[first])!=std::string::npos)) s="'"+s;
  std::string out="\""; for(char c:s) { if(c=='\"') out+='\"'; out+=c; } return out+'\"';
}
std::string Ledger::csv(const Filter& f, const std::string& currency) {
  std::lock_guard<std::mutex> lock(db_.mutex); auto all=rows(f);
  std::string out="\xEF\xBB\xBF" "Data,Descripció,Import_cèntims,Moneda,Categoria,Compte,Etiquetes,Notes,Moviment,Grup,Vehicle,Transferència\r\n";
  for(const auto& e:all) {
    std::string tags; for(const auto& t:e["tag_names"]) { if(!tags.empty()) tags+=" | "; tags+=t.get<std::string>(); }
    std::vector<std::string> cells={e["date"].get<std::string>(),e["description"].get<std::string>(),std::to_string(e["amount_cents"].get<std::int64_t>()),currency,e["category"].get<std::string>(),e["account"].get<std::string>(),tags,e["notes"].get<std::string>(),!e["transfer_id"].is_null() ? "transferència" : e["kind"] == "income" ? "ingrés" : "despesa",e["group"].get<std::string>(),e["vehicle"].get<std::string>(),
      e["transfer_id"].is_null() ? std::string() : e["kind"] == "expense" ? e["account"].get<std::string>() + " → " + e["transfer_account"].get<std::string>() : e["transfer_account"].get<std::string>() + " → " + e["account"].get<std::string>()};
    for(std::size_t i=0;i<cells.size();++i) { if(i) out+=','; out+=csvCell(cells[i]); } out+="\r\n";
  } return out;
}
}
