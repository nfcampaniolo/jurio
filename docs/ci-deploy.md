# CI e deploy

| Workflow | Quando | Cosa fa |
|---|---|---|
| `quality.yml` | ogni PR e ogni push su `main` | lint (app e functions), test con soglie di coverage, build, typecheck dei test delle functions, Sonar; test delle regole sugli emulatori; add-in Word; `audit-ci`; job finale `CI ok`. Nessun deploy automatico |
| `quality.yml` (schedule) | ogni lunedì alle 5 UTC | solo `audit-ci`, per le vulnerabilità nuove su codice che non cambia |
| `deploy.yml` | solo a mano (dev/prod) | verifica che Quality Checks sia verde sul commit → regole e indici → functions → hosting web app → hosting add-in Word |

Il deploy automatico su dev dopo ogni push e le anteprime delle PR sono stati tolti il 2026-12-10; si recuperano da git (`preview.yml`, job `deploy-dev` in `quality.yml`) quando serviranno. Workload Identity è attivo su **dev** dal 2026-12-18; finché non lo è anche su prod, la produzione si pubblica da terminale (vedi *Deploy da terminale*).

Da Actions la **produzione** si pubblica così: Actions → *Deploy* → *Run workflow*, branch `main`, ambiente `prod`, poi *Review deployments* → *Approve* sull'environment `production`. La conferma scritta "jurio-it" è stata tolta il 2026-12-17: la sostituisce l'approvazione. Si può pubblicare una parte sola (`rules`, `functions`, `hosting`, `word`).

### Solo commit con la CI verde

Il primo passo di `deploy.yml` cerca un'esecuzione riuscita di **Quality Checks** sullo stesso commit (push su `main`, PR o avvio manuale; l'audit del lunedì non conta perché salta lint, test e build):

- **verde** → il deploy prosegue;
- **in corso** → aspetta fino a 20 minuti, quindi si può lanciare il deploy subito dopo il merge;
- **rossa o annullata** → si ferma, con il link all'esecuzione;
- **nessuna esecuzione** (branch senza PR) → si ferma: aprire una PR, oppure Actions → *Quality Checks* → *Run workflow* su quel branch.

Per un rollback basta lanciare il deploy su un commit precedente di `main`: aveva già la CI verde. Dal terminale (`firebase deploy`) il controllo non c'è: resta per le emergenze.

### Environment GitHub (una tantum)

Il job usa l'environment `production` per prod e `development` per dev. GitHub li crea al primo uso senza regole; le regole si impostano in Settings → Environments → `production`:

- **Deployment branches and tags** → *Selected branches and tags* → `main`;
- **Required reviewers** → il proprio utente (con *Prevent self-review* disattivato, se si è da soli);
- facoltativo, **Wait timer**.

`development` può restare senza regole.

## Versioni di Node e npm

Una sola fonte, letta dalla composite action `.github/actions/setup-node` in ogni job:

- **Node**: `.nvmrc` (major 24, come il runtime delle Cloud Functions). In locale: `nvm install && nvm use`.
- **npm**: `packageManager` in `package.json` (versione esatta). La CI la installa se diversa da quella inclusa in Node. In locale: `npm install --global npm@<versione>`, oppure `corepack enable npm`.

Per aggiornare npm si cambia solo `packageManager`, dopo aver verificato `npm ci --dry-run` in `.`, `functions/` e `word/` con la nuova versione.

## Controllo obbligatorio su main

In Settings → Branches → regola di `main` → *Require status checks to pass* basta il controllo **CI ok**: dipende da tutti gli altri job di `quality.yml` e fallisce se uno di questi fallisce o viene annullato. Aggiungere o rinominare un job non richiede di cambiare la regola: basta metterlo in `needs` di `ci-ok`.

## Iter di una modifica

1. **Branch nuovo da `main`**: `git fetch origin && git switch -c <nome> origin/main`. Le PR si uniscono con *squash*: dopo il merge il vecchio branch non si riusa.
2. **PR verso `main`**: parte Quality Checks. Il merge si sblocca solo con **CI ok** verde (ruleset su `main`, nessun push diretto).
3. **Prova su dev** (facoltativa, prima del merge): Actions → *Deploy* → branch della PR, ambiente `dev`. Senza WIF: dal branch, i comandi da terminale con `-P dev`.
4. **Merge**, poi `git switch main && git pull && git branch -D <nome>`.
5. **Prod**, con Quality Checks verde sul commit del merge: Actions → *Deploy* → `main`, ambiente `prod` → *Approve*. Senza WIF: da `main` aggiornato e pulito, i comandi con `-P prod`.
6. **Rollback**: *Deploy* lanciato su un commit precedente di `main`, che ha già la CI verde.

## Deploy da terminale (emergenze, o finché WIF non è configurato)

Usa il tuo account (`firebase login`), non il service account della CI: **nessun controllo automatico**, né CI verde né branch. Prima: `git switch main && git pull && git status` (vuoto), e Quality Checks verde su quel commit.

```sh
# Ordine: regole → functions → web app → add-in. Sempre -P dev oppure -P prod.
firebase deploy --only firestore:rules,firestore:indexes,storage -P prod
firebase deploy --only functions -P prod                  # una sola: --only functions:<nomeExport>
npm run build:prod && firebase deploy --only hosting:app -P prod
cd word && npm run deploy:prod && cd ..                  # dev: npm run deploy:dev
```

- Mai `--only hosting` da solo: pubblica anche l'add-in. Mai `--force` sulle functions.
- In `.firebaserc` il progetto `default` è **dev** (dal 2026-12-17): un comando senza `-P` non tocca la produzione. Il progetto *attivo* scelto con `firebase use` ha però la precedenza: tenere `firebase use dev` (controllo: `firebase use`).

## Accesso a Google Cloud: Workload Identity (una tantum)

La CI non usa chiavi JSON: GitHub ottiene un token OIDC e lo scambia con un service account tramite Workload Identity Federation. Il tuo accesso da terminale resta invariato: WIF aggiunge la strada GitHub, non toglie la tua.

Scelte di sicurezza:

- **un pool per progetto**: il provider di dev non può dare accesso a prod;
- **repository riconosciuto dagli ID numerici** (`repository_id`, `repository_owner_id`), non dal nome: un repository ricreato con lo stesso nome non passa;
- **solo `deploy.yml` avviato a mano** (`event_name == 'workflow_dispatch'`), sia in dev sia in prod; in prod in più solo da `main` e solo con la versione di `deploy.yml` presente su `main`;
- **service account legato all'environment GitHub**: quello di prod si usa solo dall'environment `production`, che chiede l'approvazione;
- **ruoli minimi**, mai `owner`/`editor`, mai chiavi; `iam.serviceAccountUser` solo sul service account con cui girano le functions;
- `google-github-actions/auth` fissata allo SHA del commit.

Prima **dev**, provato con *Deploy* → `dev` → `rules`; solo dopo **prod**. I comandi si lanciano dal Mac con `gcloud` autenticato come Owner del progetto.

### 1. Variabili

```sh
# Dev
PROJECT=jurio-it-dev
ENV_NAME=development
# Prod (dopo aver provato dev)
# PROJECT=jurio-it
# ENV_NAME=production

NUM=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
SA=github-deploy@$PROJECT.iam.gserviceaccount.com
BUCKET=$PROJECT.firebasestorage.app   # bucket predefinito di Storage (VITE_FIREBASE_STORAGE_BUCKET)
REPO_ID=1131312178     # nfcampaniolo/jurio
OWNER_ID=150174713     # nfcampaniolo

# Security Token Service: senza, lo scambio del token di GitHub fallisce
gcloud services enable sts.googleapis.com iamcredentials.googleapis.com --project=$PROJECT
```

### 2. Pool e provider

```sh
gcloud iam workload-identity-pools create github --project=$PROJECT --location=global \
  --display-name="GitHub Actions"
```

Condizione per **dev**:

```sh
COND="assertion.repository_id == '$REPO_ID' && assertion.repository_owner_id == '$OWNER_ID' \
&& assertion.event_name == 'workflow_dispatch' && assertion.environment == 'development' \
&& assertion.job_workflow_ref.startsWith('nfcampaniolo/jurio/.github/workflows/deploy.yml@')"
```

Condizione per **prod**:

```sh
COND="assertion.repository_id == '$REPO_ID' && assertion.repository_owner_id == '$OWNER_ID' \
&& assertion.event_name == 'workflow_dispatch' && assertion.environment == 'production' \
&& assertion.ref == 'refs/heads/main' \
&& assertion.job_workflow_ref == 'nfcampaniolo/jurio/.github/workflows/deploy.yml@refs/heads/main'"
```

Provider (uguale per entrambi):

```sh
gcloud iam workload-identity-pools providers create-oidc github --project=$PROJECT --location=global \
  --workload-identity-pool=github --display-name="GitHub" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.environment=assertion.environment" \
  --attribute-condition="$COND"
```

### 3. Service account legato all'environment

```sh
gcloud iam service-accounts create github-deploy --project=$PROJECT \
  --display-name="Deploy da GitHub Actions"

gcloud iam service-accounts add-iam-policy-binding $SA --project=$PROJECT \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github/attribute.environment/$ENV_NAME"
```

### 4. Ruoli

```sh
for role in roles/firebasehosting.admin roles/firebaserules.admin roles/datastore.indexAdmin \
  roles/cloudfunctions.admin roles/run.admin roles/eventarc.admin roles/artifactregistry.admin \
  roles/cloudscheduler.admin roles/secretmanager.viewer roles/serviceusage.serviceUsageConsumer \
  roles/firebasestorage.viewer; do
  gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$SA" --role=$role \
    --condition=None --quiet > /dev/null && echo "ok $role"
done

# Regole di Storage: la CLI legge il bucket predefinito. Solo su quel bucket e senza accesso ai file
# (con il solo firebasestorage.viewer l'API risponde 404 e la CLI dice, a torto, "Storage has not been set up")
gcloud storage buckets add-iam-policy-binding gs://$BUCKET \
  --member="serviceAccount:$SA" --role=roles/storage.bucketViewer > /dev/null && echo "ok bucketViewer"

# Il deploy deve poter "usare" i service account predefiniti (solo questi due):
# Compute, con cui girano le functions; App Engine, che la CLI controlla sempre prima del deploy delle functions
for runtime in $NUM-compute@developer.gserviceaccount.com $PROJECT@appspot.gserviceaccount.com; do
  gcloud iam service-accounts add-iam-policy-binding $runtime --project=$PROJECT \
    --member="serviceAccount:$SA" --role=roles/iam.serviceAccountUser > /dev/null && echo "ok actAs $runtime"
done
```

Controllo, prima di passare a GitHub: devono comparire 11 ruoli sul progetto.

```sh
gcloud projects get-iam-policy $PROJECT --flatten="bindings[].members" \
  --filter="bindings.members:serviceAccount:$SA" --format="value(bindings.role)" | sort
```

**Limite noto.** I due service account predefiniti hanno `roles/editor`. Chi può pubblicare functions può quindi pubblicare codice che gira con quei permessi: la protezione vera è a monte (PR con CI verde, solo `deploy.yml`, approvazione per prod). La correzione di fondo è un service account dedicato al runtime delle functions con i soli ruoli necessari, e togliere `editor` ai predefiniti.

Provato su dev il 2026-12-18 da Actions → *Deploy*. Se un deploy si ferma con `Permission denied` / `missing permission`, il messaggio nomina il permesso: aggiungere il ruolo che lo contiene, prima in dev e poi in prod. Dopo un mese di deploy: IAM → *Recommendations* sul service account, e togliere i permessi mai usati (probabilmente parte di `run.admin` e `artifactregistry.admin`).

### 5. Variabili del repository

GitHub → Settings → Secrets and variables → Actions → **Variables** (non sono segreti; `<NUM>` = `echo $NUM` dopo il passo 1):

| Nome | Valore |
|---|---|
| `DEV_WIF_PROVIDER` | `projects/<NUM dev>/locations/global/workloadIdentityPools/github/providers/github` |
| `DEV_DEPLOY_SA` | `github-deploy@jurio-it-dev.iam.gserviceaccount.com` |
| `PROD_WIF_PROVIDER` | `projects/<NUM prod>/locations/global/workloadIdentityPools/github/providers/github` |
| `PROD_DEPLOY_SA` | `github-deploy@jurio-it.iam.gserviceaccount.com` |

`SONAR_TOKEN` resta un **secret**. Solo i collaboratori con accesso in scrittura possono lanciare *Deploy*: tenere l'elenco in Settings → Collaborators al minimo.

### 6. Verifiche e spegnimento

```sh
# Nessuna chiave creata a mano per il service account (deve tornare vuoto)
gcloud iam service-accounts keys list --iam-account=$SA --managed-by=user --project=$PROJECT

# Gli scambi di token (dopo il primo deploy)
gcloud logging read 'protoPayload.serviceName="sts.googleapis.com"' --project=$PROJECT --limit=5 --freshness=1d

# In caso di problemi: spegne subito l'accesso da GitHub
gcloud iam workload-identity-pools providers disable github --workload-identity-pool=github \
  --location=global --project=$PROJECT
```

Errori al primo *Deploy*: `Permission denied` → manca un ruolo (passo 4); `unauthorized` / `attribute condition` → la condizione del provider (controllare `environment`, `ref`, `job_workflow_ref`).

## Anteprime: login e API (se si riattiva `preview.yml`)

Le anteprime girano su `jurio-it-dev--pr-<n>-<hash>.web.app`. Le functions di dev ammettono queste origini (`isAllowedWebAppOrigin`), ma App Check (reCAPTCHA Enterprise) e Firebase Auth controllano il dominio:

- **reCAPTCHA**: nella chiave del progetto dev disattivare la verifica del dominio (Console → Security → reCAPTCHA → chiave web → *Domain verification*). Solo dev: la chiave di prod resta legata ai domini.
- **Auth**: la CLI prova ad aggiungere il dominio del canale ai domini autorizzati; se il service account non ha il permesso, compare un avviso e il login Google sull'anteprima non funziona (email e password sì).

Senza questi due passi l'anteprima serve comunque per pagine pubbliche, layout e build.

## Variabili d'ambiente

`.env.development` e `.env.production` sono versionati: contengono solo valori `VITE_*`, che finiscono comunque nel bundle. I valori solo locali (token debug di App Check) stanno in `.env.development.local` / `.env.production.local`, ignorati da git e letti sia da Vite sia dal webpack dell'add-in.

## Regole di sicurezza

`firestore.rules`, `storage.rules` e `firestore.indexes.json` sono versionati e provati in `tests/rules/` sugli emulatori:

```sh
npm run test:rules   # serve Java 21+ e la Firebase CLI
```

Ogni modifica alle regole va accompagnata da un test (chi può e chi non può).
