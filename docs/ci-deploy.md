# CI e deploy

| Workflow | Quando | Cosa fa |
|---|---|---|
| `quality.yml` | ogni PR e ogni push su `main` | lint (app e functions), test con soglie di coverage, build, typecheck dei test delle functions, Sonar; test delle regole sugli emulatori; add-in Word; `audit-ci`; job finale `CI ok`. Nessun deploy automatico |
| `quality.yml` (schedule) | ogni lunedì alle 5 UTC | solo `audit-ci`, per le vulnerabilità nuove su codice che non cambia |
| `deploy.yml` | solo a mano (dev/prod) | verifica che Quality Checks sia verde sul commit → regole e indici → functions → hosting web app → hosting add-in Word |

Il deploy automatico su dev dopo ogni push e le anteprime delle PR sono stati tolti il 2026-12-10 (Workload Identity non ancora configurato); si recuperano da git (`preview.yml`, job `deploy-dev` in `quality.yml`) quando serviranno. Finché le variabili qui sotto non esistono, si pubblica da terminale con `firebase deploy`.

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

## Accesso a Google Cloud (una tantum)

La CI non usa chiavi JSON: GitHub ottiene un token OIDC e lo scambia con un service account tramite Workload Identity Federation. Un pool per progetto; il provider di prod accetta solo `deploy.yml` eseguito da `main`.

### Dev (`jurio-it-dev`)

```sh
PROJECT=jurio-it-dev
NUM=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
SA=github-deploy@$PROJECT.iam.gserviceaccount.com

gcloud iam workload-identity-pools create github --project=$PROJECT --location=global --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers create-oidc github --project=$PROJECT --location=global \
  --workload-identity-pool=github --display-name="GitHub" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository == 'nfcampaniolo/jurio'"

gcloud iam service-accounts create github-deploy --project=$PROJECT --display-name="Deploy da GitHub Actions"
gcloud iam service-accounts add-iam-policy-binding $SA --project=$PROJECT \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github/attribute.repository/nfcampaniolo/jurio"
```

### Prod (`jurio-it`)

Uguale, con `PROJECT=jurio-it` e questa condizione sul provider (solo `deploy.yml` lanciato da `main` nell'environment `production`):

```sh
  --attribute-condition="assertion.repository == 'nfcampaniolo/jurio' && assertion.ref == 'refs/heads/main' && assertion.environment == 'production' && assertion.job_workflow_ref.startsWith('nfcampaniolo/jurio/.github/workflows/deploy.yml@')"
```

### Ruoli del service account (in entrambi i progetti)

```sh
for role in roles/firebasehosting.admin roles/firebaserules.admin roles/datastore.indexAdmin \
  roles/cloudfunctions.admin roles/run.admin roles/eventarc.admin roles/artifactregistry.admin \
  roles/cloudscheduler.admin roles/secretmanager.viewer roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$SA" --role=$role --condition=None
done

# Le functions girano con il service account di Compute predefinito: il deploy deve poterlo "usare"
gcloud iam service-accounts add-iam-policy-binding $NUM-compute@developer.gserviceaccount.com --project=$PROJECT \
  --member="serviceAccount:$SA" --role=roles/iam.serviceAccountUser
```

Se un deploy si ferma con `Permission denied` / `missing permission`, il messaggio nomina il permesso: aggiungere il ruolo che lo contiene, prima in dev e poi in prod.

### Variabili del repository

GitHub → Settings → Secrets and variables → Actions → **Variables** (non sono segreti):

| Nome | Valore |
|---|---|
| `DEV_WIF_PROVIDER` | `projects/<NUM dev>/locations/global/workloadIdentityPools/github/providers/github` |
| `DEV_DEPLOY_SA` | `github-deploy@jurio-it-dev.iam.gserviceaccount.com` |
| `PROD_WIF_PROVIDER` | `projects/<NUM prod>/locations/global/workloadIdentityPools/github/providers/github` |
| `PROD_DEPLOY_SA` | `github-deploy@jurio-it.iam.gserviceaccount.com` |

`SONAR_TOKEN` resta un **secret**, come prima.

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
