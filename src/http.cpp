#include "http.hpp"
#include <fstream>
#include <iostream>
#include <iterator>
#include <map>
#include <thread>
#include <csignal>
#include <atomic>
#include <chrono>
#include <pthread.h>
namespace app {
static void security(httplib::Response& res) {
  // httplib 0.18.7 set_header appends rather than replaces. Hooks can run
  // more than once for the same response, including error responses.
  for (const auto* name : {"Cache-Control", "X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Permissions-Policy", "Content-Security-Policy"}) res.headers.erase(name);
  res.set_header("Cache-Control","no-store");
  res.set_header("X-Content-Type-Options","nosniff");
  res.set_header("Referrer-Policy","no-referrer");
  res.set_header("X-Frame-Options","DENY");
  res.set_header("Permissions-Policy","camera=(), microphone=(), geolocation=()");
  res.set_header("Content-Security-Policy","default-src 'none'; script-src 'self'; worker-src 'self'; manifest-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'");
}
static void respond(httplib::Response& res, const Json& j, int status=200) { res.status=status; res.set_content(j.dump(),"application/json; charset=utf-8"); }
static void fail(httplib::Response& res, int status, const std::string& message) { respond(res,{{"error",message}},status); }
static Json body(const httplib::Request& req) {
  if(req.body.empty() || req.body.size()>32768) throw Error(413,"Cos buit o massa gran (màxim 32 KiB)");
  int depth=0; bool quoted=false, escaped=false;
  for(char c:req.body) {
    if(quoted) { if(escaped) escaped=false; else if(c=='\\') escaped=true; else if(c=='\"') quoted=false; }
    else if(c=='\"') quoted=true;
    else if(c=='{' || c=='[') { if(++depth>32) throw Error(400,"JSON massa profund"); }
    else if(c=='}' || c==']') --depth;
  }
  try { auto j=Json::parse(req.body); if(!j.is_object()) throw Error(422,"Cal un objecte JSON"); return j; }
  catch(const Json::exception&) { throw Error(400,"JSON invàlid"); }
}
void serve(const Config& config, Ledger& ledger) {
  httplib::Server server;
  server.set_payload_max_length(32768);
  server.set_read_timeout(10,0); server.set_write_timeout(30,0); server.set_keep_alive_max_count(50);
  server.set_pre_routing_handler([&](const httplib::Request& req, httplib::Response& res) {
    using Result=httplib::Server::HandlerResponse;
    security(res);
    if(req.path=="/health" && (req.method=="GET" || req.method=="HEAD")) return Result::Unhandled;
    // Installers may fetch app metadata without a Tailscale user identity.
    // Only these public branding assets bypass authentication; never the shell or API.
    if((req.method=="GET" || req.method=="HEAD") &&
       (req.path=="/manifest.webmanifest" || req.path=="/icons/icon-192.png" ||
        req.path=="/icons/icon-512.png" || req.path=="/icons/icon-maskable-512.png" ||
        req.path=="/icons/apple-touch-icon.png")) return Result::Unhandled;
    if(req.get_header_value_count("Tailscale-User-Login")!=1 || !config.users.count(req.get_header_value("Tailscale-User-Login"))) {
      fail(res,403,"Accés restringit als usuaris autoritzats de Tailscale"); return Result::Handled;
    }
    if(req.method!="GET" && req.method!="HEAD") {
      if(req.method!="POST" && req.method!="PUT" && req.method!="DELETE") { fail(res,405,"Mètode no admès"); return Result::Handled; }
      if(req.get_header_value_count("Origin")!=1 || req.get_header_value("Origin")!=config.origin || req.get_header_value_count("X-Exppenses-Request")!=1 || req.get_header_value("X-Exppenses-Request")!="1") {
        fail(res,403,"Origen o capçalera de mutació invàlids"); return Result::Handled;
      }
      auto content=req.get_header_value("Content-Type");
      if(req.get_header_value_count("Content-Type")!=1 || (content!="application/json" && content!="application/json; charset=utf-8")) { fail(res,415,"Cal application/json"); return Result::Handled; }
      if(req.has_header("Content-Encoding")) { fail(res,415,"No s'admeten cossos comprimits"); return Result::Handled; }
    }
    return Result::Unhandled;
  });
  server.set_post_routing_handler([](const auto&,auto& res){security(res);});
  server.set_exception_handler([](const auto&, auto& res, std::exception_ptr ep) {
    security(res);
    try { std::rethrow_exception(ep); }
    catch(const Error& e) { fail(res,e.status,e.what()); }
    catch(const Json::exception&) { fail(res,422,"Dades JSON invàlides"); }
    catch(const std::exception& e) { std::cerr << "Error intern: " << e.what() << '\n'; fail(res,500,"Error intern. Torneu-ho a provar."); }
    catch(...) { fail(res,500,"Error intern"); }
  });
  server.set_error_handler([](const auto&, auto& res) { security(res); if(res.body.empty()) fail(res,res.status,res.status==413 ? "Cos massa gran" : "Petició no disponible"); });
  server.Get("/health",[](const auto&,auto& res){respond(res,{{"ok",true}});});
  server.Get("/api/me",[&](const auto& req,auto& res){
    auto login=req.get_header_value("Tailscale-User-Login"); Json members=Json::array();
    for(const auto& member:config.users) members.push_back({{"login",member.first},{"name",member.second}});
    respond(res,{{"login",login},{"name",config.users.at(login)},{"currency",config.currency},{"members",members}});
  });
  server.Get("/api/taxonomy",[&](const auto&,auto& res){respond(res,ledger.taxonomy());});
  server.Get("/api/expenses",[&](const auto& req,auto& res){respond(res,ledger.list(Filter::parse(req)));});
  server.Get("/api/analytics",[&](const auto& req,auto& res){respond(res,ledger.analytics(Filter::parse(req)));});
  server.Get("/api/export.csv",[&](const auto& req,auto& res){res.set_header("Content-Disposition","attachment; filename=despeses.csv"); res.set_content(ledger.csv(Filter::parse(req),config.currency),"text/csv; charset=utf-8");});
  server.Post("/api/expenses",[&](const auto& req,auto& res){respond(res,ledger.saveExpense(0,body(req),req.get_header_value("Tailscale-User-Login")),201);});
  server.Put(R"(/api/expenses/(\d+))",[&](const auto& req,auto& res){respond(res,ledger.saveExpense(parseInt(req.matches[1].str(),1,9007199254740991LL),body(req),req.get_header_value("Tailscale-User-Login")));});
  server.Delete(R"(/api/expenses/(\d+))",[&](const auto& req,auto& res){ledger.deleteExpense(parseInt(req.matches[1].str(),1,9007199254740991LL),body(req)); respond(res,{{"deleted",true}});});
  server.Post(R"(/api/taxonomy/(categories|accounts|tags|groups|vehicles))",[&](const auto& req,auto& res){respond(res,ledger.saveTaxonomy(req.matches[1].str(),0,body(req)),201);});
  server.Put(R"(/api/taxonomy/(categories|accounts|tags|groups|vehicles)/(\d+))",[&](const auto& req,auto& res){respond(res,ledger.saveTaxonomy(req.matches[1].str(),parseInt(req.matches[2].str(),1,9007199254740991LL),body(req)));});
  server.Delete(R"(/api/taxonomy/(categories|accounts|tags|groups|vehicles)/(\d+))",[&](const auto& req,auto& res){respond(res,ledger.deleteTaxonomy(req.matches[1].str(),parseInt(req.matches[2].str(),1,9007199254740991LL),body(req)));});
  server.Post("/api/transfers",[&](const auto& req,auto& res){respond(res,ledger.saveTransfer(0,body(req),req.get_header_value("Tailscale-User-Login")),201);});
  server.Put(R"(/api/transfers/(\d+))",[&](const auto& req,auto& res){respond(res,ledger.saveTransfer(parseInt(req.matches[1].str(),1,9007199254740991LL),body(req),req.get_header_value("Tailscale-User-Login")));});
  server.Delete(R"(/api/transfers/(\d+))",[&](const auto& req,auto& res){ledger.deleteTransfer(parseInt(req.matches[1].str(),1,9007199254740991LL),body(req)); respond(res,{{"deleted",true}});});
  server.Put(R"(/api/vehicles/(\d+)/odometer/(\d{4}))",[&](const auto& req,auto& res){respond(res,ledger.saveOdometer(parseInt(req.matches[1].str(),1,9007199254740991LL),parseInt(req.matches[2].str(),1900,2100),body(req),req.get_header_value("Tailscale-User-Login")));});
  // Explicit asset routes: no directory mount, traversal or unauthenticated shell.
  std::map<std::string,std::pair<std::string,std::string>> assets;
  const std::map<std::string,std::string> installFiles={
    {"manifest.webmanifest","application/manifest+json; charset=utf-8"},
    {"install.js","text/javascript; charset=utf-8"},{"sw.js","text/javascript; charset=utf-8"},
    {"icons/icon-192.png","image/png"},{"icons/icon-512.png","image/png"},
    {"icons/icon-maskable-512.png","image/png"},{"icons/apple-touch-icon.png","image/png"}
  };
  const std::map<std::string,std::string> files={{"index.html","text/html; charset=utf-8"},{"style.css","text/css; charset=utf-8"},{"app.js","text/javascript; charset=utf-8"},{"fonts/space-grotesk-400.woff2","font/woff2"},{"fonts/space-grotesk-500.woff2","font/woff2"},{"fonts/space-grotesk-600.woff2","font/woff2"},{"fonts/space-grotesk-700.woff2","font/woff2"},{"fonts/jetbrains-mono-400.woff2","font/woff2"},{"fonts/jetbrains-mono-500.woff2","font/woff2"},{"fonts/jetbrains-mono-700.woff2","font/woff2"},{"fonts/OFL-space-grotesk.txt","text/plain; charset=utf-8"},{"fonts/OFL-jetbrains-mono.txt","text/plain; charset=utf-8"}};
  for(const auto& file:files) {
    std::ifstream input(config.web+"/"+file.first,std::ios::binary);
    if(!input) throw std::runtime_error("No es pot llegir l'asset: "+file.first);
    assets.emplace("/"+file.first,std::make_pair(std::string(std::istreambuf_iterator<char>(input),{}),file.second));
  }
  for(const auto& file:installFiles) {
    std::ifstream input(config.web+"/"+file.first,std::ios::binary);
    if(!input) throw std::runtime_error("No es pot llegir l'asset: "+file.first);
    assets.emplace("/"+file.first,std::make_pair(std::string(std::istreambuf_iterator<char>(input),{}),file.second));
  }
  assets["/"]=assets.at("/index.html");
  server.Get(R"(/.*)",[&](const auto& req,auto& res){auto it=assets.find(req.path); if(it==assets.end()) throw Error(404,"Recurs inexistent"); res.set_content(it->second.first,it->second.second);});
  if(!server.bind_to_port(config.bind,config.port)) throw std::runtime_error("No es pot obrir el port loopback");
  sigset_t signals; sigemptyset(&signals); sigaddset(&signals,SIGINT); sigaddset(&signals,SIGTERM);
  std::atomic<bool> finished{false};
  std::thread shutdown([&]{
    int signal=0; sigwait(&signals,&signal);
    // stop() is a no-op before listen_internal sets is_running_. Preserve
    // signals received during startup, but also allow a failed listen to exit.
    while(!finished.load() && !server.is_running()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    if(!finished.load()) server.stop();
  });
  auto joinShutdown = [&]{ finished.store(true); pthread_kill(shutdown.native_handle(),SIGTERM); shutdown.join(); };
  std::cerr << "Exppenses escolta a " << config.bind << ':' << config.port << '\n';
  bool ok;
  try { ok=server.listen_after_bind(); }
  catch(...) { joinShutdown(); throw; }
  joinShutdown();
  if(!ok) throw std::runtime_error("Error del servidor HTTP");
}
}
