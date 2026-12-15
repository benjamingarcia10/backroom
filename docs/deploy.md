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
4. Cloudflare lists what it will create: a Worker called `backroom` and a D1 database called `backroom`. Keep both names.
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

`npx wrangler login` opens a browser to sign in to Cloudflare once. `npm run setup` then:

1. checks Node.js is 24 or newer and that `npm ci` has run;
2. checks you are signed in to Cloudflare;
3. finds the database called `backroom`, or creates it;
4. applies the database migrations (only the new ones on a later run);
5. checks which of the five answers are already set;
6. asks for the owner's email and the Google client ID and secret, each only if not set yet;
7. makes `SESSION_KEY` and `TOKEN_KEY` from random bytes, each only if not set yet;
8. builds the app;
9. deploys the Worker with the cron and the pages, sending only the answers that are new, through a temporary file it deletes straight after;
10. prints your address, the two web addresses to add in Google, and what to do next.

To see the steps without doing anything, run `npm run setup -- --dry-run`. It contacts nobody. To answer without prompts, pass `--owner-email`, `--google-client-id` and `--google-client-secret`.

Running it again is safe. It reuses the database, applies only new migrations, and keeps every answer already set, so nobody is signed out and Calendar stays connected. To update Backroom later, `git pull`, then `npm run setup` again.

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

- **`--session <value>`** also times the signed-in reads: the week, Today and the shift log trend. Sign in in your browser, then copy the value of the `__Host-backroom_session` cookie from the browser's developer tools (Application, Cookies).
- **`--watch 5`** prints the CPU time of everything that happens for five minutes. Use it while you save a shift, approve a trade, enter a PIN on the tablet and open Today, to time the routes that change things.
- **`--writes`** adds, edits and removes one shift in a draft week in 2099 to time a shift save. It runs only when the business name contains "Rehearsal", so it cannot touch a real schedule. Make a rehearsal deployment for that: deploy a second Worker the same way and call the business "Rehearsal" in its wizard.

It never changes anything without `--writes`.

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
- **Google says the redirect URI does not match**: the two addresses in **After either way** are missing or have a typing difference, such as a slash at the end.
- **The first visit shows the sign-in page, not the wizard**: that is right. Sign in with the owner email; the wizard follows.

## What has and has not been proven

The build was checked on one computer without deploying anything: `wrangler deploy --dry-run` packages the Worker with its database binding, pages and cron; the setup script's steps run against a stand-in for Cloudflare in tests; a fresh clone migrates and opens the setup wizard locally; the rehearsal runs against a stand-in. Whether the button and the script work against a real Cloudflare account, and the real CPU times, are known only after the first real deployment. [handoff.md](handoff.md) lists each of these.
