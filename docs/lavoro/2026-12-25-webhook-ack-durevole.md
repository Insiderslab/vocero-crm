# Registro — Webhook Meta → CRM: 2xx solo dopo il salvataggio (2026-12-25)

## Mandato
Owner (Stefano), tramite il coordinatore: stabilizzare il percorso **diretto** webhook ufficiale
Meta → Heili CRM, **senza provider terzi neppure temporanei**; WAPI resta congelato e separato
(la PR wapi #8 è solo una fonte di schemi, nessun merge né attivazione). Test in ambiente isolato
con payload sintetici: destinatario temporaneamente indisponibile, ritentativo dopo riavvio, stesso
`wa_message_id` una sola volta, isolamento tra organizzazioni, zero invii esterni. Correzione minima
con test, revisione indipendente e diff; nessun force-push, merge, deploy o permesso nuovo.

## Ambiente
Container isolato, PostgreSQL 16 locale (`127.0.0.1:5433`, database `vocero_golden`), dipendenze
dal lockfile (`pnpm install --frozen-lockfile`). Nessun `.env` reale, nessun token, numero o
conversazione reale: solo le fixture sintetiche dei golden; `fetch` intercettato dall'arnés, ogni
host esterno bloccato e registrato. Base: `origin/main` @ `c5c4d37`.

## Difetto riprodotto (su `main` @ `c5c4d37`)
`src/server/channels/core/webhook.ts` rispondeva `200 {"received":true}` e solo dopo, in `after()`,
salvava gli eventi. Meta riconsegna un evento solo se non riceve un 2xx, quindi:

1. **Database temporaneamente indisponibile durante il salvataggio** → il CRM rispondeva comunque
   200 e il messaggio era **perso per sempre** (l'errore finiva solo nel log).
2. **Riavvio del processo subito dopo la risposta** (deploy, crash, OOM) → il lavoro in coda in
   memoria spariva; Meta aveva già avuto il 200 → **messaggio perso**.

Test `tests/golden/webhook-durability.golden.test.ts` sul codice di `main`: 2 falliti su 4
(«expected 200 to be ≥ 500», «expected 0 to be 1»); idempotenza e isolamento già corretti.

## Correzione (minima)
- Gli eventi si elaborano **prima** di rispondere: il 200 arriva solo a evento salvato.
- Se l'elaborazione fallisce per un **errore temporaneo del database** → **500**: Meta riconsegna;
  la riconsegna è sicura per l'idempotenza su `wa_message_id`.
- Un **errore permanente** (dati che non entreranno mai: identità mancante, conflitto, copia
  dell'account in errore) resta **200 con l'errore nel log**, come prima: ritentare non servirebbe e
  Meta, con 5xx continui, può disattivare il webhook. Lo fissano tre golden esistenti
  (`channels-fake`, `migration`, `revisione-pr14`), invariati.
- Classificazione in `src/server/channels/core/transient-error.ts` (`isTransientStoreError`, una
  sola fonte): SQLSTATE classi `08` (connessione) e `53` (risorse) tranne `08P01`/`53400`
  (deterministici), codici `57P01/57P02/57P03` (arresto/avvio), `57014` (annullata), `40001`,
  `40P01` (serializzazione, deadlock), `55P03` (lock non ottenuto), `25006` (sola lettura durante un
  failover); codici di rete del driver e di Node (`ECONNREFUSED`, `ENOTFOUND`, `EHOSTUNREACH`,
  `CONNECTION_CLOSED`…), seguendo `.cause`. postgres-js 3.4.9 mette `.code` sull'errore lanciato;
  drizzle-orm 0.38.4 non lo avvolge (verificato in `node_modules` dalla revisione).
- I gestori che assorbivano gli errori per non fermare il lotto ora **rilanciano solo quelli
  temporanei**: eco (`ingest.ts`), storico della coexistence per filo e rubrica della app
  (`coexistence.ts`). Gli errori permanenti restano assorbiti come prima.
- Costo: l'elaborazione è fatta di scritture sul database; il turno dell'agente IA è già pianificato
  a parte (`scheduleAgentTurn`) e i download degli allegati partono in background: la risposta a
  Meta non aspetta reti esterne.

## Rischio residuo (riprodotto, NON corretto qui)
Se il guasto arriva **dopo** l'inserimento della riga del messaggio (es. l'aggiornamento della
conversazione fallisce), la riconsegna di Meta trova il messaggio già presente e si ferma
(«duplicato»): restano `unread_count = 0` e `last_inbound_at = NULL`, quindi la finestra di 24 ore
risulta chiusa e l'agente non parte. Prova (sonda non versionata, guasto con trigger su `UPDATE
conversation`): primo invio 500, riconsegna 200, 1 messaggio, non letti 0, `last_inbound_at` NULL.
Correzione proposta (pacchetto successivo): ingestione del messaggio in **una transazione** (il
messaggio e i suoi effetti si salvano insieme o per niente). Tocca gli helper che oggi usano
`getDb()` (`resolveContact`, `getOrCreateConversation`, `onLeadActivity`): non è una correzione
minima e va revisionata a parte.

## Revisione indipendente (subagente, sola lettura)
Confermato: nessun 2xx prima della fine dell'elaborazione (salvo JSON illeggibile e account
sconosciuto, per scelta); lotto parziale ripreso senza doppioni; stati dei messaggi monotoni;
isolamento tra organizzazioni. Trovato e **corretto** in questo ramo:
1. ALTO — echi, storico e rubrica assorbivano anche gli errori temporanei → 200 e evento perso
   (provato con sonda). Ora rilanciano; test e sabotaggio dedicati.
2. MEDIO — classificazione: aggiunti `25006` e i codici di rete mancanti; tolti i falsi positivi
   `08P01`, `53400`.
3. Test: «zero chiamate esterne» ora pretende **nessuna** richiesta registrata (prima lasciava
   passare le GET a Graph); aggiunti lotto parziale, eco, storico e tabella del classificatore.
4. Commento della route aggiornato.

Confermato e **non corretto** (pacchetti successivi):
- il rischio residuo dopo l'inserimento (sopra), che la revisione giudica ALTO;
- BASSO: lo stato dei modelli (`templates.ts`) non è monotono: una riconsegna tardiva di un evento
  vecchio può sovrascrivere uno stato più recente;
- BASSO: latenza: nessuna chiamata di rete attesa prima della risposta, ma uno storico molto grande
  o un database irraggiungibile (`connect_timeout` 30 s) possono superare il tempo di Meta → Meta
  ritenta (nessuna perdita, solo ritardo);
- gli allegati: l'errore del record dell'allegato arriva dopo il salvataggio del messaggio, quindi
  rilanciarlo non servirebbe (la riconsegna viene scartata come doppione); resta com'è.

## WAPI PR #8: solo fonte di schemi (WAPI resta congelato e separato)
Letta in sola lettura (`Insiderslab/wapi`, `refs/pull/8/head` @ `97fbaa9`), nessun merge né attivazione.
Schemi utili per Heili, in ordine:
1. **Effetti separati dalla deduplica** (registro delle consegne per evento in WAPI): «già inserito»
   non vuol dire «fatto». In Heili la via più semplice è la **transazione** dell'ingestione (rischio
   residuo sopra), con `publish` e turno dell'agente dopo il commit.
2. **Evento grezzo salvato prima del 200** (inbox durevole con lease): grande (migrazione, worker,
   cron) e aggiunge latenza; variante piccola da valutare: salvare il payload solo per gli errori
   **permanenti**, così si può rielaborare a mano invece di perderlo nel log.
3. **Test di sabotaggio automatici** (rompere una guardia e pretendere il rosso): piccolo, utile.
4. Ritentativi con backoff, dead-letter, rotte operative, purge: servono solo con il punto 2.

Difetti notati in WAPI #8 (fonte, non da correggere qui): nessuna deduplica all'arrivo (una
riconsegna di Meta diventa un evento nuovo e viene inoltrata due volte), motivo d'errore perso nel
DB (`processing_failed` sempre), circa 10 eventi al minuto, purge solo manuale, eventi non firmati
accettati fuori produzione senza segreto.

Rischio segnalato dalla stessa lettura, **non verificato** in Heili: il turno dell'agente è
pianificato con un timer in memoria (`src/server/ai/pipeline.ts`); se il processo muore entro
`AGENT_COALESCE_MS` dal salvataggio, quel turno può perdersi (il messaggio resta salvato).

## Coordinamento
Pacchetto `.coordinamento/pacchetti/webhook-ack-durevole.json`. `coordina.mjs verifica` segnalava
`tests/unit/` come dichiarata da `modalita-ascolto` (branch `claude/ascolto-orbit`, in revisione):
tolta dal perimetro, nessun file di `tests/unit/` toccato. Dopo la revisione il perimetro include
anche `ingest.ts`, `coexistence.ts`, `transient-error.ts` e la route; `claude/ascolto-orbit` non li
tocca (verificato con `git diff --stat`).

## Comandi e numeri
| Comando | Esito |
|---|---|
| `tsc --noEmit` | pulito |
| `eslint src tests/golden/webhook-durability.golden.test.ts` | pulito |
| `vitest run tests/unit` | 99 file, 1683 verdi (invariati) |
| golden su PostgreSQL 16 vero, prima (`main`) | 24 file, 270 verdi |
| golden su PostgreSQL 16 vero, dopo | 25 file, 299 verdi (29 nuovi); istantanee `__golden__` invariate |
| `next build` | ok |

## Sabotaggi
| Sabotaggio | Esito |
|---|---|
| codice di `main` (elaborazione in `after()` dopo il 200) | 2 test nuovi falliscono |
| `isTransientStoreError` sempre falso | fallisce «5xx se il CRM non salva» |
| `isTransientStoreError` sempre vero | falliscono 4 test (il nuovo caso permanente e i 3 golden esistenti) |
| elaborazione non attesa (`void …`) | 5 test falliscono |
| eco che assorbe gli errori temporanei (`ingest.ts`) | fallisce il test dell'eco |
| storico che assorbe gli errori temporanei (`coexistence.ts`) | fallisce il test dello storico |

## Non verificato
- Comportamento reale di Meta (tempi e numero dei ritentativi, soglia di disattivazione del
  webhook): nessuna chiamata a Meta in questo lavoro.
- Nessun deploy: la produzione resta com'è finché l'owner non decide.
