#include "http.hpp"
#include <csignal>
#include <pthread.h>
#include <sys/stat.h>
#include <iostream>
int main() {
  umask(0077);
  sigset_t signals; sigemptyset(&signals); sigaddset(&signals,SIGINT); sigaddset(&signals,SIGTERM);
  if(pthread_sigmask(SIG_BLOCK,&signals,nullptr)!=0) { std::cerr << "No es poden configurar els senyals\n"; return 1; }
  try { auto config=app::Config::load(); app::Database db(config.database,config.currency); app::Ledger ledger(db); app::serve(config,ledger); }
  catch(const std::exception& e) { std::cerr << "No s'ha pogut iniciar: " << e.what() << '\n'; return 1; }
}
