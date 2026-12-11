# exppenses.

**Cada cèntim, al seu lloc.** Llibre de despeses compartit per una o dues persones, en català, amb servidor C++17 i SQLite. Interfície blau marí, groc i cian inspirada en `../notebox`, amb Space Grotesk i JetBrains Mono locals. Sense CDN, analítica externa ni pas de compilació del frontend.

## Què hi trobareu

- Alta, edició i eliminació de moviments; import, data, categoria i compte obligatoris; descripció, notes i fins a deu etiquetes opcionals. (L'antic tipus fixa/variable ja no es mostra ni s'exporta; la columna es conserva a la base de dades.)
- **Ingressos**: cada moviment és una despesa o un ingrés (`kind`), i cada categoria pertany a un dels dos tipus (s'hi creen Nòmina, Devolucions i ajuts i Altres ingressos). L'analítica manté els totals de despeses al nivell superior i afegeix `income` i `balance_cents`; el filtre `kind=expense|income` s'aplica a moviments, estadístiques i CSV. La migració 2 marca tots els moviments existents com a despeses.
- **Grups de categories** (un sol nivell, p. ex. Casa › Llum, Aigua…): els grups no reben moviments, només agrupen categories del mateix tipus. API `/api/taxonomy/groups`, camp `group_id` a les categories i filtre `group`. Eliminar un grup només desagrupa les seves categories. Migració 3.
- **Vehicles** (p. ex. Ford Focus i Ford Ka): una despesa pot tenir un vehicle opcional (`vehicle_id`; els ingressos no). El formulari el demana quan la categoria és d'un grup anomenat Cotxe/Vehicles/Moto. API `/api/taxonomy/vehicles`, filtre `vehicle`, `vehicles` a l'analítica (total i categories per cotxe) i columna Vehicle al CSV. Un cop l'any (de gener a març, si falta) l'app demana el quilometratge de cada cotxe: `PUT /api/vehicles/{id}/odometer/{any}` amb `{"km": n}` (o `null` per esborrar-lo). Amb les lectures de l'1 de gener de dos anys seguits, el resum anual mostra els km fets i el cost per km. Migració 5.
- **Etiqueta negativa**: el filtre `not_tag` amaga els moviments que tenen aquella etiqueta (combinable amb `tag` i la resta de filtres; afecta llista, estadístiques i CSV).
- **Transferències entre comptes**: `POST/PUT/DELETE /api/transfers` desa dues files enllaçades (`transfer_id`): una despesa al compte d'origen i un ingrés al de destinació, en categories del sistema ocultes. No compten als totals de despeses ni d'ingressos ni a l'analítica. Sense filtre de compte surten un cop (A → B); amb filtre de compte, amb el signe d'aquell compte. Filtre `kind=transfer`, columna Transferència al CSV. Migració 6.
- Gràfic d'evolució per dies, mesos o anys, amb despeses, ingressos o tots dos.
- Un únic llibre compartit: ambdues persones poden editar tots els moviments. Es conserva qui els ha creat o actualitzat, però no un historial complet de revisions.
- Imports positius en **cèntims enters**, mai aritmètica decimal per desar-los. Una moneda per base de dades: EUR per defecte; també USD, GBP o CHF. Canviar la configuració d'una base existent a una altra moneda impedeix l'arrencada; no fa conversions.
- Dates civils reals entre 1900 i 2100, inclosos anys de traspàs. La interfície comença al mes local actual; l'API sense dates utilitza l'any UTC actual.
- Cerca literal a descripció i notes, dates inclusives, categoria, compte, etiqueta i tipus: els mateixos filtres s'apliquen a moviments, estadístiques i CSV. `%` i `_` no són comodins de cerca.
- Totals, mitjana arrodonida al cèntim, evolució diària/mensual amb períodes buits a zero, distribució i comparació de fins a vint categories. Els gràfics tenen taules de valors accessibles.
- Paginació de fins a 100 moviments i ordenació per data, import, descripció, categoria o compte. L'exportació inclou **tots** els resultats filtrats, independentment de la pàgina, amb imports en cèntims i protecció contra fórmules de full de càlcul.
- Categories, comptes i etiquetes gestionables. Eliminar un element utilitzat l'arxiva; eliminar-ne un de lliure el suprimeix. Una despesa existent pot conservar una referència arxivada, però una de nova no la pot assignar. Els elements arxivats continuen disponibles als filtres i es poden reactivar.
- Versions optimistes: una edició o eliminació desactualitzada retorna `409`, sense sobreescriure les dades de l'altra persona. Tanqueu el formulari i actualitzeu abans de tornar-ho a provar.

La primera arrencada crea categories (Gas, Llum, Aigua, Oci, Alimentació, Transport, Llar, Salut i Altres) i dos comptes, però **cap despesa fictícia**.

## Arquitectura i límits

`src/config.*` valida l'entorn; `src/db.*` encapsula SQLite i les transaccions; `src/schema.hpp` conté les migracions 1 a 6 (la 4 reconstrueix `expenses` per fer la descripció opcional; la 5 afegeix vehicles i quilometratge anual; la 6, transferències); `src/validation.*` valida dades; `src/ledger.*` implementa el llibre i els filtres; `src/http.*` protegeix les rutes i serveix els assets explícits. `web/` és HTML, CSS i JavaScript sense empaquetador.

SQLite utilitza claus externes, WAL, `synchronous=FULL` i espera de bloqueig de 5 segons. Les sentències es finalitzen amb RAII; les escriptures fan `BEGIN IMMEDIATE` i rollback automàtic. Un mutex serialitza l'accés de l'aplicació a la connexió. `user_version` controla les migracions i rebutja bases de versions posteriors. Executeu una sola instància per base de dades, en un disc local que admeti WAL.

Límits: 100.000 despeses, 500 elements de cada taxonomia, 3.660 dies per consulta, import màxim de 10.000.000.000 cèntims per despesa, JSON de 32 KiB i profunditat màxima 32. La llista pagina la resposta, però actualment carrega els resultats filtrats en memòria, igual que l'analítica i el CSV: està pensat per un llibre domèstic, no per grans volums. Els noms i la cerca utilitzen el `NOCASE`/`LIKE` estàndard de SQLite (sense plegament complet d'accents o majúscules Unicode). Les longituds de text es validen en bytes UTF-8 al servidor.

## Compilació manual (instruccions, no executades)

Requisits prèviament instal·lats: Linux, compilador C++17, CMake ≥ 3.16, fils POSIX, capçaleres/biblioteca SQLite3 i paquet CMake de nlohmann/json ≥ 3.7. `cpp-httplib` 0.18.7 ja està inclòs a `third_party/`; CMake no descarrega dependències.

Des de l'arrel del projecte, quan decidiu compilar:

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/opt/exppenses
cmake --build build --parallel
sudo cmake --install build
```

Això instal·la el binari a `/opt/exppenses/bin/exppenses` i el web a `/opt/exppenses/share/exppenses/web`. Les llicències de les fonts viatgen amb el web, i la MIT de cpp-httplib amb les llicències de l'aplicació. Vegeu `THIRD_PARTY.md`.

## Configuració

Exemple de contingut per a `/etc/exppenses.env` (també hi ha una plantilla a `deploy/exppenses.env.example`). Substituïu els logins i el nom DNS pels valors reals:

```ini
EXPPENSES_BIND=127.0.0.1
EXPPENSES_PORT=8081
EXPPENSES_ORIGIN=https://servidor.exemple.ts.net:8448
EXPPENSES_USERS=persona1@example.com,persona2@example.com
EXPPENSES_NAME_1="Laia"
EXPPENSES_NAME_2="Pau"
EXPPENSES_CURRENCY=EUR
EXPPENSES_DB=/var/lib/exppenses/expenses.sqlite
EXPPENSES_WEB=/opt/exppenses/share/exppenses/web
```

`EXPPENSES_USERS` exigeix **un o dos logins exactes**, únics i separats per coma sense espais; no són necessàriament els correus visibles al perfil. Amb un usuari, poseu només el primer login. Si manca la llista, és buida, té duplicats o conté més de dues identitats, el procés no arrenca. Els noms són opcionals (per defecte es mostra el login). No hi ha registre públic ni usuari inicial automàtic.

`EXPPENSES_ORIGIN` és obligatori: HTTPS, port correcte i **sense barra final**. Si es visita una URL diferent, les mutacions són rebutjades. El servidor només admet bind a `127.0.0.1` o `::1`; aquest desplegament utilitza `127.0.0.1:8081`.

## Servei systemd (passos manuals)

Després de compilar i instal·lar, creeu un usuari de sistema `exppenses` sense sessió interactiva. Instal·leu la configuració anterior amb propietari `root:root` i permisos `0600`. La unitat `deploy/exppenses.service` utilitza aquest usuari, crea `/var/lib/exppenses` amb permisos `0700`, aplica umask `0077` i restringeix les escriptures al directori de dades.

```sh
sudo useradd --system --home-dir /var/lib/exppenses --no-create-home --shell /usr/sbin/nologin exppenses
sudo install -m 0644 deploy/exppenses.service /etc/systemd/system/exppenses.service
sudo systemctl daemon-reload
sudo systemctl enable --now exppenses.service
sudo systemctl status exppenses.service
sudo journalctl -u exppenses.service -n 50
```

Ometeu la creació de l'usuari si ja existeix. Prepareu `/etc/exppenses.env` abans d'iniciar la unitat. `/health` respon només `{"ok":true}` sense identitat, per comprovar que el procés HTTP respon; no exposa dades ni comprova la integritat del llibre. La resta del web i de l'API està protegida, inclosos els assets i les rutes inexistents.

## Tailscale: HTTPS privat al port 8448

El dispositiu servidor ha d'estar connectat al tailnet, amb MagicDNS/HTTPS configurats. Permeteu amb les ACL/grants de Tailscale només els usuaris previstos cap al servidor al port TCP 8448. Manteniu el backend al loopback; no el publiqueu amb un altre proxy que pugui injectar identitats arbitràries.

**Només instruccions: aquesta comanda no s'ha executat durant la implementació.**

```sh
tailscale serve --bg --https=8448 http://127.0.0.1:8081
tailscale serve status
```

Obriu `https://servidor.exemple.ts.net:8448` des d'un dispositiu autenticat com un dels usuaris configurats. Utilitzeu **Serve**, no Funnel. TLS acaba a Tailscale; el salt HTTP local arriba al port 8081. El port 8448 permet conviure amb altres serveis que ja utilitzin el 443; reviseu l'estat de Serve abans de canviar-ne la configuració.

### Frontera de confiança

Serve elimina les capçaleres d'identitat subministrades pel client i afegeix `Tailscale-User-Login`. L'aplicació exigeix una sola capçalera i compara el seu valor interpretat pel parser HTTP amb la llista configurada, abans d'encaminar les peticions. Els noms mostrats provenen de l'entorn, no d'una capçalera del client.

**Un procés local amb accés al loopback pot falsificar aquesta capçalera.** El sistema operatiu, els comptes locals i Tailscale són de confiança; la capçalera no és una signatura criptogràfica ni un mecanisme de protecció contra un host compromès. No exposeu directament el backend. Les peticions originades en **nodes etiquetats** no reben identitat d'usuari de Serve i són rebutjades; feu servir clients associats a usuaris. La llista limita identitats, no dispositius ni persones físiques que comparteixin un compte.

Les mutacions exigeixen JSON, `Origin` exactament igual a la configuració i `X-Exppenses-Request: 1`. No hi ha CORS permissiu. Les respostes porten `Cache-Control: no-store`, CSP restringida a recursos locals, bloqueig d'iframes i `nosniff`. No es desen credencials al navegador ni s'utilitzen service workers.

Documentació oficial: [Serve i capçaleres d'identitat](https://tailscale.com/docs/features/tailscale-serve), [CLI Serve](https://tailscale.com/docs/reference/tailscale-cli/serve).

## Còpies i restauració: respecteu el WAL

No copieu només `expenses.sqlite` mentre hi hagi escriptures: les dades recents poden ser al fitxer `-wal`. Per una còpia manual simple, atureu el servei i utilitzeu l'API de còpia de SQLite, que incorpora qualsevol WAL pendent. Exemple (requereix el client `sqlite3` instal·lat):

```sh
sudo systemctl stop exppenses.service
sudo systemctl is-active exppenses.service
# Ha d'indicar inactive; no continueu si el procés encara escriu.
sudo install -d -m 0700 /var/backups/exppenses
sudo -u exppenses sqlite3 /var/lib/exppenses/expenses.sqlite ".backup '/var/lib/exppenses/backup.sqlite'"
sudo install -m 0600 /var/lib/exppenses/backup.sqlite /var/backups/exppenses/expenses-backup.sqlite
sudo sqlite3 /var/backups/exppenses/expenses-backup.sqlite 'PRAGMA integrity_check;'
# Ha de retornar ok. Conserveu també una còpia protegida de la configuració.
sudo rm /var/lib/exppenses/backup.sqlite
sudo systemctl start exppenses.service
```

Poseu noms amb data a les còpies que vulgueu conservar i traslladeu-les a un suport protegit. Per restaurar, atureu el servei, preserveu en una carpeta separada l'estat actual **amb els seus `-wal` i `-shm` si existeixen**, i instal·leu la còpia verificada com a `expenses.sqlite`, propietari `exppenses:exppenses`, permisos `0600`. No deixeu els antics fitxers laterals al costat de la base restaurada. Comproveu que la moneda de l'entorn coincideixi i inicieu el servei. No feu servir una còpia antiga amb fitxers WAL d'una altra base.

## Verificació

Comprovacions sense compilar ni executar el servidor:

```sh
node --check web/app.js
python3 tests/sqlite_semantics.py
```

La suite SQLite executa la migració real amb la biblioteca estàndard de Python i comprova imports, integritat referencial, cascades, filtre d'etiquetes sense duplicar totals, versions, rollback, identificadors no reutilitzats i cerca literal. No substitueix la compilació ni les proves del servidor C++.

Quan ja disposeu d'un **binari existent**, podeu executar manualment:

```sh
python3 tests/integration.py --binary /opt/exppenses/bin/exppenses
```

Aquesta suite crea un servidor temporal en un port loopback lliure i una base descartable. Comprova autorització, protecció de mutacions, límit de cos, dates i cèntims, filtres compartits, zeros dels gràfics, CSV, concurrència optimista i arxivament. No compila ni toca el servei de producció. Simula deliberadament les capçaleres del proxy local; no verifica Tailscale real ni el navegador.

Per l'acceptació final, proveu des del tailnet els dos usuaris admesos i un tercer rebutjat, una edició simultània, el CSV filtrat i el web en mòbil. En aquesta implementació no s'ha compilat, configurat CMake, instal·lat dependències, iniciat serveis ni executat la suite HTTP; la validació visual en navegador també queda pendent.
