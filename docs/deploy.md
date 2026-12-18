# Deploying Backroom for a new business

Each business runs its own copy of Backroom on its own Cloudflare account, on the free plan. There are two ways to set one up. Both end at the same place: an address such as `https://backroom.your-name.workers.dev` whose first visit opens the setup wizard.

- **The Deploy to Cloudflare button**, for someone who has never opened a terminal. About ten minutes, plus the Google setup.
- **`npm run setup`**, for someone who has cloned the repository. The same result from a terminal, and safe to run again.

Nothing in the code belongs to one business. Everything a business must supply is asked for once, below or in the wizard.

## What you need first

- **A Cloudflare account.** Sign up free at dash.cloudflare.com. The free Workers plan is enough.
- **A Google account for the owner**, the person who will run the setup wizard. Its email address is one of the answers below.
- **A Google Cloud project with a sign-in client.** [google-setup.md](google-setup.md) walks through every click, once. You get a **client ID** and a **client secret**. Make them before you deploy; the two web addresses Google asks for can be added after, once you know your Backroom's address.
- **For the button: a GitHub account.** The button copies Backroom into it.
- **For the script: Node.js 24 or newer** from nodejs.org, and Git.

## The five answers

Both ways ask for the same five things. Three are yours; two are random and only protect the app.

| Name | What to give |
| --- | --- |
| `OWNER_EMAIL` | The Google account email of the business owner. Only this account can run the first-time setup. |
| `GOOGLE_CLIENT_ID` | The client ID from your Google Cloud project. |
| `GOOGLE_CLIENT_SECRET` | The client secret that belongs to it. |
| `SESSION_KEY` | A random string of 32 characters or more that protects sign-in and PINs. The script makes it for you. |
| `TOKEN_KEY` | A second random string of 32 characters or more that locks the stored Google Calendar permission. The script makes it for you. |

For the button, make each random string with a password manager's generator (40 characters or more, letters and digits), or on a Mac or Linux with `openssl rand -hex 32`. Keep both somewhere safe.

- **A copy serves nothing with a weak key.** If `SESSION_KEY` or `TOKEN_KEY` is missing, shorter than 32 characters, or a value that was ever printed in this repository, every page says the copy is not set up yet, every request is refused with a message naming the secret, and the once-a-minute job does nothing. The repository's example file, `.dev.vars.example`, holds the five names with no values, so the button's form has nothing to fill in for you.
- **Make new ones for every copy and never reuse them from another copy.** `SESSION_KEY` also binds a database to its copy.
- Changing `SESSION_KEY` later signs everyone out, stops every PIN, and leaves the copy refusing its data until you follow **A new SESSION_KEY**, below. Changing `TOKEN_KEY` means connecting Google Calendar again.

## Way 1: the Deploy to Cloudflare button

1. Open the Backroom repository's page on GitHub and press **Deploy to Cloudflare** in the README.
2. Sign in to Cloudflare, or sign up, when it asks.
3. Connect your GitHub account when it asks, and keep the suggested repository name. Cloudflare copies Backroom into your GitHub account, so later updates come from there.
4. Cloudflare lists what it will create: a Worker and a D1 database, both suggested as `backroom`. On an account with no Backroom yet, keep both. For a second copy on the same account, see **A second copy on the same account**, below: give both a new name on this page.
5. It asks for the five answers above, each with a short description. Paste them in.
6. Press **Create and deploy**. Cloudflare builds the app, creates the database, applies every database migration (the repository's `deploy` script does that before it deploys), registers the once-a-minute schedule that sends calendar changes and prepares each day, and publishes the pages. This takes a few minutes.
7. When it finishes it shows your address, such as `https://backroom.your-name.workers.dev`.

Then go to **After either way**, below.

What the build in step 6 does, in order. It is `npm run deploy`, and it changes nothing until the checks pass:

1. It takes the Worker's name from Cloudflare's build system (`WRANGLER_CI_OVERRIDE_NAME`) when that is set, otherwise from `wrangler.jsonc`. Wrangler deploys to that same name, so the checks and the deploy always agree.
2. It asks Cloudflare whether that Worker exists and what it is bound to. On a first build Cloudflare has usually made the Worker already, with your five answers and nothing deployed. The script treats that as a copy that has not run yet.
3. It takes the database from the configuration Cloudflare wrote into your copy of the repository: by its id when one is there, otherwise by its name. If no such database exists yet, it makes it.
4. It reads whose database that is. Empty and never used, or already marked for this copy: go on. In use, or marked for another copy: stop. The build log then says to delete this Worker, press the button again and type a different database name.
5. It builds, applies the migrations, marks the database with the copy's name, and deploys.

Every later build finds the Worker's live binding and the mark, and updates in place. A button copy never needs a command typed by hand.

If Cloudflare refuses the build's own token permission for one of the reads in steps 2 to 4, and only inside Cloudflare's build, the script goes on with the database the configuration names, does not mark it, and prints "Not checked, because Cloudflare refused this build's token" with what it could not check. The copy is then protected by the Worker alone, which opens nothing in a database bound to another copy's key. A lost connection or any other failure still stops the build.

### A second copy on the same account

Give the second copy a **new database name** on Cloudflare's setup page, such as `corner-shop`, not only a new Worker name.

Three things protect the first copy if the second is pointed at its database anyway:

1. **The build stops.** `npm run deploy`, which the button runs, reads whose database it is before it changes anything. A database set up for one copy carries that copy's name, and a build for any other copy stops with "is marked as belonging to the copy called …". Nothing is migrated and nothing is deployed.
2. **The Worker refuses.** The first copy to serve a database stores a fingerprint of its own `SESSION_KEY` in it. A copy whose key does not match shows **"This copy of Backroom cannot open its database"**, refuses every request, and its once-a-minute job does nothing, so it cannot read or change the first copy's records or its Calendar connection. The first copy keeps working.
3. **The key command refuses.** `--new-session-key` (below) will not bind a database that is marked for another copy.

To fix the second copy, delete only its Worker, `npx wrangler delete <the second copy's Worker name>`, and make it again with a name and database name of its own. **Do not delete the database:** it is the first copy's.

## Way 2: `npm run setup`

```sh
git clone https://github.com/<the repository>.git backroom
cd backroom
npm ci
npx wrangler login
npm run setup
```

`npx wrangler login` opens a browser to sign in to Cloudflare once. `npm run setup` first asks for a **name** for this copy, `backroom` if you press Enter. The name becomes the start of the address (`https://<name>.your-name.workers.dev`). Use lowercase letters, numbers and dashes, such as `corner-shop`; pass it as `npm run setup -- --name corner-shop` to skip the question. The name is given to Wrangler on the command line and to the build in `dist/`; nothing in the repository changes.

**Setup never asks which database to use.** It reads that from Cloudflare, as described under **How the scripts find a copy's database**, below.

Then it reads, before it changes anything:

1. checks Node.js is 24 or newer and that `npm ci` has run;
2. prints the Cloudflare account you are signed in to and asks to go on (`--yes` answers). If your sign-in reaches several accounts, set `CLOUDFLARE_ACCOUNT_ID` to the one you mean first;
3. finds the copy and its database in Cloudflare, and checks the database is this copy's own. If Cloudflare does not answer (no internet, a timeout, the wrong account), setup stops and changes nothing. A Worker with that name that has none of Backroom's answers is some other app, and setup stops. If a Worker with that name exists, it asks before updating it (`--yes` answers for you);
4. asks for the owner's email and the Google client ID and secret, each only if the Worker does not have it;
5. makes `SESSION_KEY` and `TOKEN_KEY` from random bytes, each only if Cloudflare said the Worker does not have it. A key that is set is never replaced.

Then it writes:

6. builds the app for that name and the database it found;
7. makes the database, only for a new copy with no database of its name;
8. applies the database migrations (only the new ones on a later run) and marks the database with the copy's name, if it is not marked yet;
9. deploys the Worker with the cron and the pages, sending only the answers that are new, through a temporary file it deletes straight after, and on Ctrl+C;
10. prints your address, the two web addresses to add in Google, and what to do next.

To see the steps without doing anything, run `npm run setup -- --dry-run`. It contacts nobody. To answer without prompts, pass `--owner-email`, `--google-client-id` and, to update an existing copy, `--yes`, and set `GOOGLE_CLIENT_SECRET` in the environment. Setup takes the client secret only from there, never from the command line, which would keep it in your shell history. Put it in the environment without typing it into a command:

```sh
# macOS or Linux: paste the secret, then press Enter
read -rs GOOGLE_CLIENT_SECRET && export GOOGLE_CLIENT_SECRET
```

```powershell
# Windows PowerShell 7
$env:GOOGLE_CLIENT_SECRET = Read-Host -MaskInput 'Client secret'
```

Running it again with the same name is safe. It reuses the database, applies only new migrations, and keeps every answer already set, so nobody is signed out and Calendar stays connected. Running it with another name makes a separate copy and never touches the first.

### How the scripts find a copy's database

`npm run setup`, `npm run deploy` and `npm run rehearse` all find it the same way, and none of them asks you.

**A new copy** (no Worker of that name yet) gets a database of its own name. Setup makes it. If a database of that name is already there, setup uses it only when it is empty and no copy has used it, which is what a run that failed half way leaves behind. If it holds a business, is bound to a copy's key, is marked for another copy, or holds some other app's tables, setup stops before changing anything and tells you to choose another name. There is no way to make a new copy take over a database that is in use.

**A Worker that exists but has never run Backroom** (Cloudflare made it for the button and nothing is deployed, or its live version has no database bound) is treated the same way as a new copy. Its database is the one `wrangler.jsonc` in the folder gives it, by id when there is one and by name otherwise, and it must be empty and never used, or already marked for this copy.

**A copy that is running** uses the database its Worker is bound to. The scripts read that from Cloudflare, in this order:

1. the D1 binding called `DB` of the version Cloudflare is serving (`wrangler deployments status`, then `wrangler versions view`);
2. if that cannot be read, the database id in this folder's `wrangler.jsonc`, when that file names the same Worker. The Deploy button writes the id into the copy of the repository it makes for you, so a clone of that copy works here; the original repository has no id;
3. if neither answers, the script stops, changes nothing, and says where to look: in the Cloudflare dashboard open **Workers & Pages**, select the Worker, then **Bindings** (under **Settings** on some accounts). The D1 database listed for the binding `DB` is the one. Pass its name as `--database <that-database-name>`.

`--database` is only that last resort. When Cloudflare can be read, a `--database` that disagrees with it stops the run. It never works for a copy that has not run yet.

If `WRANGLER_CI_OVERRIDE_NAME` is set, it is the copy's name for every script, because `wrangler deploy` obeys it over `--name`. Only Cloudflare's build system sets it. Setup says so when it applies; unset it to work on another copy.

**Whose database it is** is read from the database itself. The first time a script sets a copy up on a database, it writes the copy's name into a one-row table, `database_owner`. Before any script migrates, deploys or re-binds, it reads that name:

- marked for this copy: go on;
- empty, never used and not marked: go on and mark it. A database named only with `--database` must already be marked;
- marked for another copy, or in use and not marked, or holding another app's tables: stop, having changed nothing.

### Marking a database by hand

A copy that these scripts did not set up, or a Worker you renamed in the dashboard, has a database that is in use and either not marked or marked with the old name. The scripts will not update it until you mark it yourself. Check first, in the Cloudflare dashboard, that the Worker's `DB` binding is this database (see step 3 above). Then run, with the database's name and the Worker's name:

```sh
npx wrangler d1 execute <database-name> --remote --command "INSERT INTO database_owner (id, worker) VALUES (1, '<worker-name>') ON CONFLICT (id) DO UPDATE SET worker = excluded.worker"
```

**This tells every script that the database belongs to that Worker.** If you name the wrong database, the scripts will migrate and re-bind another copy's data on your word. If the table does not exist yet, the database is older than this version: apply the migrations first with `npx wrangler d1 migrations apply <database-name> --remote` from a clone whose `wrangler.jsonc` names that database.

### Updating a copy later

`git pull`, then either `npm run setup -- --name <name>` again or `npm run deploy -- --name <name>`. Both find the copy's database from Cloudflare, so a copy made with the Deploy button whose database has another name needs no extra flag. `npm run deploy` first prints the Worker and the database it is about to migrate and deploy and where it read the database from, then builds, migrates and deploys. Without a name it updates the copy `wrangler.jsonc` names (`backroom`); but if `npm run setup` made named copies from this clone, it asks which one at a terminal, and anywhere else stops until you give `--name`. For a copy that does not exist yet it stops and points to `npm run setup`.

An exported `BACKROOM_NAME` is a name too: with `BACKROOM_NAME=corner-shop` in your environment, `npm run deploy` updates `corner-shop`. Unset it to work on the default copy.

`npx wrangler deploy` on its own does not build, and checks none of the above. It uploads whatever the last build in `dist/` was built for. Use `npm run deploy`.

### A new SESSION_KEY

Changing `SESSION_KEY` changes the copy's fingerprint, so a key changed in the dashboard or with `wrangler secret put` leaves the copy refusing everything. This section is only for a copy that was working and whose key was then changed, or whose key you want to replace. **It is not for a copy you have just made:** a new copy that cannot open its database was pointed at another copy's, and the fix is under **A second copy on the same account**.

```sh
npm run setup -- --name <this-copy-name> --new-session-key
```

`<this-copy-name>` is the Worker's name in Cloudflare. Before it changes anything, the command:

- reads from Cloudflare which database the Worker is bound to. **If Cloudflare will not say, it stops.** Neither `--database` nor `wrangler.jsonc` is enough here;
- checks the database is marked as this copy's, that it is bound to a key, and that the Worker has all five of Backroom's secrets;
- shows the copy, the database, the Cloudflare account, and the sentence "The database `X` will accept only the copy `Y` from now on; any other copy using it will be refused";
- asks you to type the copy's name, then the database's name. Nothing else answers these, and it will not run without a person at a terminal.

Then it makes a new key, binds the database to the new key's fingerprint, and installs the key on the Worker. Everyone is signed out, and every PIN and shared device must be set up again. Open the copy afterwards to check it shows the sign-in page.

If it is cut short after the database was written (an error, a lost connection, Ctrl+C), it writes back the fingerprint the database had before and says exactly which step it stopped at and whether the write-back was accepted. It does not claim to know what it cannot: when Cloudflare did not confirm a step, it says the copy "may or may not" have the key. **Running the same command again always repairs it.** Each run makes a new key and needs nothing from an earlier run, only the binding and the mark, so no failure can leave the data bound to a key that cannot be replaced.

### Binding a database to a key by hand

Only for when the command above stops because Cloudflare will not show the Worker's binding.

1. In the Cloudflare dashboard open **Workers & Pages**, select the Worker, then **Bindings**. Write down the D1 database listed for `DB`. Open that database and check it is the one with this business's data.
2. Make a new key, at least 32 characters: `openssl rand -hex 32`.
3. Work out its fingerprint. From the Backroom folder, with the key in place of `<key>`:

   ```sh
   node -e "import('./src/shared/fingerprint.ts').then(async (m) => console.log(m.rebindStatement(await m.deploymentFingerprint('<key>'))))"
   ```

   It prints one SQL statement that starts `INSERT INTO deployment`.
4. Run that statement on the database: `npx wrangler d1 execute <database-name> --remote --command "<the statement>"`.
5. Set the key on the Worker: `npx wrangler secret put SESSION_KEY --name <worker-name>`, and paste the key.

**The statement in step 4 hands the database to whoever holds that key and locks out every Worker with any other key, at once.** Run on the wrong database, it locks another business out of its own data until the same steps are done for that business's Worker. Check the database name twice.

A database made before this protection existed has no fingerprint, and the first copy to serve it claims it. On your own computer, a local database claimed under one `.dev.vars` `SESSION_KEY` refuses another; reset the claim with `npx wrangler d1 execute DB --local --command "DELETE FROM deployment"` (local only).

When setup stops, it says why and what to run next, with what Wrangler printed under it. A stop before step 6 has changed nothing.

## After either way

1. **Finish the Google client.** In the Google Cloud console, open your OAuth client and add these two **Authorized redirect URIs**, with your own address:

   ```text
   https://backroom.your-name.workers.dev/api/auth/google/callback
   https://backroom.your-name.workers.dev/api/calendar/callback
   ```

   [google-setup.md](google-setup.md), step 5, shows where. Also fill in the consent screen's **Branding** (step 3, part 8), with your address as the home page and `https://backroom.your-name.workers.dev/privacy` as the privacy policy. Then set it to **In production** (step 4), or Google drops the calendar permission after seven days.
2. **Open your address** and press **Continue with Google** with the owner's account. The setup wizard asks for the business name, time zone, pay period, locations, opening hours and the shifts you schedule most.
3. **Invite your team** on the People page, and send them the address. They sign in with Google.
4. **Bring in past schedules**, if you want them: [import.md](import.md).
5. **Connect Google Calendar** in Settings, if you want shifts on each person's calendar: [google-setup.md](google-setup.md), step 6.
6. **Check the three settings below.** They live in your Cloudflare account, so the code cannot make them.

## Three settings the code cannot make

### Build only the production branch

This is for a copy made with the button. Cloudflare builds your GitHub copy every time someone pushes to it. A push to the production branch runs `npm run deploy`, which checks the database before it changes anything. A push to any other branch runs a preview build instead. A preview build runs that branch's code with the same build token, and that token may edit every Worker on the account. On a Worker connected before Cloudflare's Worker Previews, a preview build also uploads a version that uses the live copy's database and secrets, at an address of its own, with none of the checks in `npm run deploy`.

To check it, open the Cloudflare dashboard, then **Workers & Pages**, your Worker, **Settings**, **Build**, **Branch control**:

1. **Production branch** is `main`, or the branch you deploy from.
2. **Enable Preview Builds** is cleared. Backroom does not use previews.

Let only people you trust push to your GitHub copy, on any branch.

### Limit how fast anyone can try to sign in

Backroom counts wrong PINs on a shared device and locks it after too many. It has no other limit on how many requests one visitor sends. If your copy is on your own domain, add a Cloudflare rate limiting rule for the routes that start a sign-in or check a PIN:

1. In the Cloudflare dashboard, open your domain, then **Security rules**, **Create rule**, **Rate limiting rules**.
2. Match requests whose **URI Path** contains `/api/auth/`, or equals `/api/device/unlock`.
3. Count by IP address. 20 requests in 10 seconds, then block for 10 seconds, is a safe start: a shop whose phones share one Wi-Fi address stays well under it.

The free plan allows one rate limiting rule, with a 10 second period and a 10 second block, so put both paths in the same rule.

A `workers.dev` address cannot have this rule, because rules belong to a domain on your account. There, the free Workers plan's daily request limit (100,000 requests) is the only cap, and a flood of requests can use it up for the day. Put the copy on your own domain if that matters to you.

### Serve your own domain over HTTPS only

If you put the copy on your own domain, turn on **Always Use HTTPS**: your domain in the Cloudflare dashboard, then **SSL/TLS**, **Edge Certificates**, **Always Use HTTPS**. Backroom marks its sign-in and device cookies Secure on every address but your own computer's, so a browser keeps them only over HTTPS. Over plain HTTP nobody can sign in.

## Check the deployment

`npm run rehearse` checks a deployed Backroom from a clone of the repository. It needs `npx wrangler login` on the same Cloudflare account.

```sh
npm run rehearse -- https://backroom.your-name.workers.dev
```

It checks the health answer, that every migration in this copy of the code is applied, that sign-in hands over to Google, and that the cron runs within two minutes. It reads the real CPU time of each request from Cloudflare with `wrangler tail` and prints it against the free plan's 10 ms limit and the app's own 8 ms budget.

It reads CPU times from the Worker named at the start of a `workers.dev` address. For any other address, such as your own domain, add `--worker <name>`. When it sees no CPU figure it says so and why: no Worker name, the tail could not sign in, or it saw no events.

- **`BACKROOM_SESSION`** also times the signed-in reads: the week, Today and the shift log trend. Sign in in your browser as the owner, then copy the value of the `__Host-backroom_session` cookie from the browser's developer tools (Application, Cookies). Put it in the environment without typing it into a command line, so it stays out of your shell history:

  ```sh
  # macOS or Linux: paste the value, then press Enter
  read -rs BACKROOM_SESSION && export BACKROOM_SESSION
  ```

  ```powershell
  # Windows PowerShell 7
  $env:BACKROOM_SESSION = Read-Host -MaskInput 'Session'
  ```

  `--session <value>` also works, but it lands in your shell history, and the rehearsal warns you. Sign out of that browser session when you are done, which ends the session the value belongs to.
- **`--watch 5`** prints the CPU time of everything that happens for five minutes. Use it while you save a shift, approve a trade, enter a PIN on the tablet, open Today and import a schedule file, to time the routes that change things.
- **`--writes`** adds, edits and removes one shift on 2099-12-30 to time a shift save. It runs only when the business name contains "Rehearsal", so it cannot touch a real schedule; use a rehearsal copy, below. Each write is checked. Whatever happens, it then removes every rehearsal shift it finds on that date and ends with a list of what it made and whether each thing is gone. It fails if a shift is left, and names it. The empty draft week the shift was in stays, because the app has no way to delete a week; staff never see a draft week.

It never changes anything without `--writes`.

## A rehearsal copy

To rehearse writes, or to try an update before the real copy gets it, deploy a second copy under another name on the same account, rehearse it, then delete it. The real copy is never touched, because every command names the rehearsal copy.

1. Deploy it:

   ```sh
   npm run setup -- --name backroom-rehearsal
   ```

2. In your Google OAuth client, add the two redirect addresses setup prints for this copy. Open its address, sign in with the owner email, and in the wizard call the business something with "Rehearsal" in it, such as "Rehearsal Shop".
3. Rehearse it, with `BACKROOM_SESSION` set from this copy (above):

   ```sh
   npm run rehearse -- https://backroom-rehearsal.your-name.workers.dev --writes
   ```

4. Delete it. **Deleting is permanent: the Worker and every record in its database are gone, with no undo.** Type the rehearsal copy's name in both commands, exactly. Never use `DB` or leave the name out: `wrangler d1 delete DB` would pick the database named in this clone's configuration, and `wrangler delete` with no name deletes the Worker the last build named.

   ```sh
   npx wrangler delete backroom-rehearsal
   npx wrangler d1 delete backroom-rehearsal
   ```

   Each asks you to confirm. Read the name in the question before you answer yes. Then remove this copy's two redirect addresses from the Google OAuth client. Update the live copy afterwards with `npm run deploy -- --name backroom` (or the name it has), never with a bare `npx wrangler deploy`, which uploads whatever was built last.

## Try it on your own computer first

You can walk the whole first run without any account, against a local copy:

```sh
git clone https://github.com/<the repository>.git backroom
cd backroom
npm ci
npm run db:migrate:local
npm run dev
```

`npm run dev` first makes `.dev.vars` for you, with a `SESSION_KEY` and `TOKEN_KEY` made at random on your computer; the repository holds no key to copy. Open the address it prints, press **Continue with Google**, and choose `owner@example.com`: a stand-in for Google on your computer plays the sign-in. The setup wizard opens, as it will on the real deployment.

## If something goes wrong

- **The button stopped at the database or the migrations.** Open the Worker in the Cloudflare dashboard to read the build log. Do not press the button again, which makes a second copy. The button connects your GitHub copy to Cloudflare, so fixing the cause and pushing any change to your copy builds and deploys again.
- **"Sign in to Cloudflare first"** from the script: run `npx wrangler login`, then `npm run setup` again.
- **"Cloudflare did not say which secrets … has"**: setup stopped before changing anything, so it would not make new keys over ones that may be set. Check your internet connection and `npx wrangler whoami`, then run it again with the same name.
- **"Cloudflare does not list the database … yet"**: a new database can take a minute to appear. Wait, then run setup again with the same name; it reuses the database.
- **"The database changes did not apply"**: nothing was deployed. Run setup again with the same name; changes that applied are skipped. If it fails the same way, the message under it names the change.
- **Google says the redirect URI does not match**: the two addresses in **After either way** are missing or have a typing difference, such as a slash at the end.
- **The first visit shows the sign-in page, not the wizard**: that is right. Sign in with the owner email; the wizard follows.
- **"A Worker called … exists, but the scripts could not read which database it uses"**: nothing was changed. Follow the dashboard steps in the message, which are also step 3 of **How the scripts find a copy's database**.
- **"… is marked as belonging to the copy called …"**: the copy is pointed at another copy's database. Nothing was changed. See **A second copy on the same account**.
- **"… is in use but is not marked"**: see **Marking a database by hand**.
- **"This copy of Backroom cannot open its database"**: a copy you have just made was pointed at another copy's database (**A second copy on the same account**); a copy that was working had its `SESSION_KEY` changed (**A new SESSION_KEY**).
- **"This copy of Backroom is not set up yet"**: `SESSION_KEY` or `TOKEN_KEY` is missing, shorter than 32 characters, or an example value. Set both in the Cloudflare dashboard: the Worker, then **Settings**, then **Variables and Secrets**. `npm run setup` makes a key the Worker does not have, but it keeps one that is there, so it does not replace a short one.
- **The button's build log says "Not checked, because Cloudflare refused this build's token"**: the copy was deployed without the ownership check. Open it. If it shows the sign-in page, it has its own database. If it says it cannot open its database, it was pointed at another copy's: follow **A second copy on the same account**. Later, `npm run deploy` from your own computer will say the database "is in use but is not marked"; see **Marking a database by hand**.

## What has and has not been proven

The build was checked on one computer without deploying anything: `wrangler deploy --dry-run` packages the Worker with its database binding, pages and cron, both for the default name and for a build made with another name; the setup, deploy and key-change scripts run against a stand-in for Cloudflare in tests, which answers with the shapes Wrangler's source prints; a fresh clone migrates and opens the setup wizard locally; the rehearsal runs against a stand-in. Whether the button and the script work against a real Cloudflare account, and the real CPU times, are known only after the first real deployment. [handoff.md](handoff.md) lists each of these.
