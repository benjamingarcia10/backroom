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
| `SESSION_KEY` | A long random string that protects sign-in and PINs. The script makes it for you. |
| `TOKEN_KEY` | A long random string that locks the stored Google Calendar permission. The script makes it for you. |

For the button, make each random string with a password manager's generator (40 characters or more, letters and digits), or on a Mac or Linux with `openssl rand -hex 32`. Keep both somewhere safe. Changing `SESSION_KEY` later signs everyone out and stops every PIN; changing `TOKEN_KEY` means connecting Google Calendar again.

## Way 1: the Deploy to Cloudflare button

1. Open the Backroom repository's page on GitHub and press **Deploy to Cloudflare** in the README.
2. Sign in to Cloudflare, or sign up, when it asks.
3. Connect your GitHub account when it asks, and keep the suggested repository name. Cloudflare copies Backroom into your GitHub account, so later updates come from there.
4. Cloudflare lists what it will create: a Worker and a D1 database, both suggested as `backroom`. On an account with no Backroom yet, keep both. For a second copy on the same account, give both a new name on this page, such as `corner-shop`. Change the database name too: if it stays `backroom`, the new copy is connected to the first copy's database and the two share every record.
5. It asks for the five answers above, each with a short description. Paste them in.
6. Press **Create and deploy**. Cloudflare builds the app, creates the database, applies every database migration (the repository's `deploy` script does that before it deploys), registers the once-a-minute schedule that sends calendar changes and prepares each day, and publishes the pages. This takes a few minutes.
7. When it finishes it shows your address, such as `https://backroom.your-name.workers.dev`.

Then go to **After either way**, below.

## Way 2: `npm run setup`

```sh
git clone https://github.com/<the repository>.git backroom
cd backroom
npm ci
npx wrangler login
npm run setup
```

`npx wrangler login` opens a browser to sign in to Cloudflare once. `npm run setup` first asks for a **name** for this copy, `backroom` if you press Enter. The name becomes the start of the address (`https://<name>.your-name.workers.dev`) and is also the database's name. Use lowercase letters, numbers and dashes, such as `corner-shop`; pass it as `npm run setup -- --name corner-shop` to skip the question. The name is given to Wrangler on the command line and to the build in `dist/`; nothing in the repository changes.

Then it reads, before it changes anything:

1. checks Node.js is 24 or newer and that `npm ci` has run;
2. checks you are signed in to Cloudflare;
3. asks Cloudflare whether a Worker with that name exists and which of the five answers it already has. If Cloudflare does not answer (no internet, a timeout, the wrong account), setup stops and changes nothing;
4. looks for the database with that name;
5. if a Worker with that name exists, asks before updating it (`--yes` answers for you). If that Worker exists but no database has its name, setup stops: it will not point a working copy at an empty database;
6. asks for the owner's email and the Google client ID and secret, each only if the Worker does not have it;
7. makes `SESSION_KEY` and `TOKEN_KEY` from random bytes, each only if Cloudflare said the Worker does not have it. A key that is set is never replaced.

Then it writes:

8. builds the app for that name;
9. makes the database if it is missing;
10. applies the database migrations (only the new ones on a later run);
11. deploys the Worker with the cron and the pages, sending only the answers that are new, through a temporary file it deletes straight after, and on Ctrl+C;
12. prints your address, the two web addresses to add in Google, and what to do next.

To see the steps without doing anything, run `npm run setup -- --dry-run`. It contacts nobody. To answer without prompts, pass `--owner-email`, `--google-client-id`, `--google-client-secret` and, to update an existing copy, `--yes`.

Running it again with the same name is safe. It reuses the database, applies only new migrations, and keeps every answer already set, so nobody is signed out and Calendar stays connected. To update Backroom later, `git pull`, then `npm run setup -- --name <your name>` again. Running it with another name makes a separate copy and never touches the first.

When setup stops, it says why and what to run next, with what Wrangler printed under it. A stop before step 8 has changed nothing.

## After either way

1. **Finish the Google client.** In the Google Cloud console, open your OAuth client and add these two **Authorized redirect URIs**, with your own address:

   ```text
   https://backroom.your-name.workers.dev/api/auth/google/callback
   https://backroom.your-name.workers.dev/api/calendar/callback
   ```

   [google-setup.md](google-setup.md), step 5, shows where. Also set the consent screen to **In production** (step 4), or Google drops the calendar permission after seven days.
2. **Open your address** and press **Continue with Google** with the owner's account. The setup wizard asks for the business name, time zone, pay period, locations, opening hours and the shifts you schedule most.
3. **Invite your team** on the People page, and send them the address. They sign in with Google.
4. **Bring in past schedules**, if you want them: [import.md](import.md).
5. **Connect Google Calendar** in Settings, if you want shifts on each person's calendar: [google-setup.md](google-setup.md), step 6.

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

   Each asks you to confirm. Read the name in the question before you answer yes. Then remove this copy's two redirect addresses from the Google OAuth client, and run `npm run build` so the next plain `npx wrangler deploy` builds the default copy again.

## Try it on your own computer first

You can walk the whole first run without any account, against a local copy:

```sh
git clone https://github.com/<the repository>.git backroom
cd backroom
npm ci
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Open the address it prints, press **Continue with Google**, and choose `owner@example.com`: a stand-in for Google on your computer plays the sign-in. The setup wizard opens, as it will on the real deployment.

## If something goes wrong

- **The button stopped at the database or the migrations.** Open the Worker in the Cloudflare dashboard to read the build log. Do not press the button again, which makes a second copy. The button connects your GitHub copy to Cloudflare, so fixing the cause and pushing any change to your copy builds and deploys again.
- **"Sign in to Cloudflare first"** from the script: run `npx wrangler login`, then `npm run setup` again.
- **"Cloudflare did not say which secrets … has"**: setup stopped before changing anything, so it would not make new keys over ones that may be set. Check your internet connection and `npx wrangler whoami`, then run it again with the same name.
- **"Cloudflare does not list the database … yet"**: a new database can take a minute to appear. Wait, then run setup again with the same name; it reuses the database.
- **"The database changes did not apply"**: nothing was deployed. Run setup again with the same name; changes that applied are skipped. If it fails the same way, the message under it names the change.
- **Google says the redirect URI does not match**: the two addresses in **After either way** are missing or have a typing difference, such as a slash at the end.
- **The first visit shows the sign-in page, not the wizard**: that is right. Sign in with the owner email; the wizard follows.

## What has and has not been proven

The build was checked on one computer without deploying anything: `wrangler deploy --dry-run` packages the Worker with its database binding, pages and cron, both for the default name and for a build made with another name; the setup script's steps run against a stand-in for Cloudflare in tests; a fresh clone migrates and opens the setup wizard locally; the rehearsal runs against a stand-in. Whether the button and the script work against a real Cloudflare account, and the real CPU times, are known only after the first real deployment. [handoff.md](handoff.md) lists each of these.
