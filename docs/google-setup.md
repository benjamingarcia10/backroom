# Set up Google for Backroom

This page is for the owner of the business. It takes about fifteen minutes, once. You need a Google account and the web address of your Backroom, such as `https://backroom.your-name.workers.dev`. Below, that address is written as `YOUR-ADDRESS`.

Google needs to know about your Backroom for two things:

- **Sign-in.** Everyone signs in to Backroom with their Google account.
- **Google Calendar.** If you switch on Google Calendar sync, each person gets a calendar with their shifts in it, which they can see on their phone. They cannot change it. Changes you make to the schedule usually reach their calendar within a minute or two.

Both use the same Google project, made once below.

## 1. Make a Google Cloud project

1. Open [console.cloud.google.com](https://console.cloud.google.com) and sign in with the Google account the business uses.
2. At the top left, click the project picker (it may say "Select a project"), then **New project**.
3. Name it `Backroom`. Leave the rest as it is. Click **Create**.
4. When it is made, make sure the project picker at the top shows `Backroom`.

## 2. Switch on the Google Calendar API

Skip this part if you will not use Google Calendar sync. You can come back later.

1. In the search box at the top, type `Google Calendar API` and pick it from the results.
2. Click **Enable**.

## 3. Describe the app for the consent screen

This is the screen people see when Backroom asks for permission.

1. In the menu on the left, open **APIs & Services**, then **OAuth consent screen**. Google may call this part **Google Auth Platform**. Click **Get started** if you see it.
2. **App name:** your business name and Backroom, such as `Corner Shop Backroom`.
3. **User support email:** your own email.
4. **Audience:** choose **External**. (Choose Internal only if every person who signs in has an address in your own Google Workspace domain.)
5. **Contact information:** your email again. Agree to the policy and click **Create**.
6. Open **Data access** (or **Scopes**) and click **Add or remove scopes**. Tick these, or paste them into the box at the bottom of the list:
   - `openid`
   - `.../auth/userinfo.email`
   - `https://www.googleapis.com/auth/calendar.app.created`
   - `https://www.googleapis.com/auth/calendar.acls`

   The last two are for Calendar sync only. The first lets Backroom make calendars and change only the calendars it made. The second lets it share those calendars with your team. Backroom never asks to see or change any other calendar in your account.
7. Click **Update**, then **Save**.
8. Open **Branding** (or **Edit app** on the **OAuth consent screen** summary). Google will not publish the app in step 4 until these are filled in:
   - **Application home page:** `YOUR-ADDRESS`
   - **Application privacy policy link:** `YOUR-ADDRESS/privacy`. Every Backroom has this page. It says what Backroom keeps and that your business is the one to ask about it.
   - **Authorized domains:** click **Add domain** and type the last part of `YOUR-ADDRESS`, without `https://` or the first name. For `https://backroom.your-name.workers.dev` that is `your-name.workers.dev`. For your own domain, such as `https://backroom.example.com`, it is `example.com`.

   Click **Save**.

   If Google refuses a `workers.dev` address as an authorized domain, put the copy on your own domain and use that address here and in step 5. Cloudflare calls this a **Custom Domain** for your Worker, and [deploy.md](deploy.md#serve-your-own-domain-over-https-only) says what to switch on. We have not yet confirmed whether Google accepts `workers.dev` here.

## 4. Set the app to "In production"

**Do not skip this step if you use Calendar sync.**

1. Open **Audience** (or the **OAuth consent screen** summary).
2. Under **Publishing status** it says **Testing**. Click **Publish app**, then **Confirm**. It now says **In production**. If Google says a home page or privacy policy is required, go back to step 3, part 8.

Why: while the app is in **Testing**, Google cancels Backroom's permission to your calendars after **7 days**. The calendars would then stop updating every week until you connect again. **In production** keeps the permission until you take it back.

You do not need to send the app to Google for verification. It is your own private app, used by your own team.

## 5. Make the sign-in client

1. Open **Clients** (or **Credentials**, then **Create credentials**, then **OAuth client ID**).
2. **Application type:** **Web application**. **Name:** `Backroom`.
3. Under **Authorized redirect URIs**, click **Add URI** twice and paste these two lines, with your own address in place of `YOUR-ADDRESS`:

   ```
   YOUR-ADDRESS/api/auth/google/callback
   YOUR-ADDRESS/api/calendar/callback
   ```

   For example `https://backroom.your-name.workers.dev/api/calendar/callback`. No slash at the end. The first is for sign-in, the second for Calendar sync.
4. Click **Create**. Google shows a **Client ID** and a **Client secret**. Copy both. These are the `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` the deploy button asks for. If you have already deployed, set them in the Cloudflare dashboard under your Worker, **Settings**, **Variables and Secrets**.

## 6. Connect Google Calendar in Backroom

1. Sign in to Backroom as an owner. Open **Settings**.
2. Under **Features**, switch on **Google Calendar sync**. A **Google Calendar** card appears.
3. Click **Connect Google account**.
4. Choose the Google account that should own the calendars. Use the business's account, not a personal one: it will hold one calendar per person.
5. **You will see "Google hasn't verified this app".** This is expected for a private app like yours. Click **Advanced**, then **Go to (your app name) (unsafe)**. The word "unsafe" only means Google has not reviewed the app; it is the app you just made yourself.
6. Google lists what Backroom asks for: to make secondary calendars and manage them, and to share them. **Leave every box ticked** and click **Continue**.
7. You are back in Settings. The card says the calendar is connected. Within a few minutes each person on the team gets an email from Google saying a calendar was shared with them, and the card shows them as **Linked**.

Each person can then open Google Calendar on their phone or computer and find a calendar named after your business and themselves. Only published weeks appear. Draft weeks never do.

## What the states on the card mean

- **Linked.** The person's calendar is made, shared with them and up to date.
- **Waiting.** Changes are on their way. Backroom sends up to 15 changes every minute, and tries again by itself when Google has a hiccup. Nothing to do.
- **Needs attention: Google would not share with this address.** The person's email is probably not a Google account. Ask them for a Google address. In People, remove them and invite them again with that address. Removing someone deletes their calendar, so their events leave Google. Their shifts stay in the schedule under their old, removed name. The new invitation is a new person with a new calendar and no shifts yet: in the schedule, move their upcoming shifts to the new person, and each published one then appears in the new calendar.
- **Needs attention, with another reason.** Backroom tried a change about ten times over about four hours, and Google refused it each time. (When Google is simply down, nothing shows as Needs attention: Backroom keeps trying at least hourly and sends everything once Google is back.) The line under the person's name says what to do. Most often it is **Resync every calendar**, which tries every stopped change again. A line above the list counts the stopped changes, including any for people who have left.
- **Google stopped accepting the app's access.** The permission was taken back, or the app was left in Testing for more than seven days. Check step 4, then press **Reconnect Google account**. No change is lost: everything made in the meantime is sent once you reconnect.

**Resync every calendar** rebuilds every calendar from the schedule and tries every stopped change again. Use it if someone deleted their calendar. Renaming the business, changing its time zone, or renaming a location or changing its address needs no Resync: Backroom resends the upcoming shifts by itself. Events of shifts that are already over keep the old details.

## If you change TOKEN_KEY

Backroom stores the Google permission encrypted with the `TOKEN_KEY` secret. If you change that secret, Backroom can no longer read the stored permission, and the card asks you to reconnect. Nothing is lost: changes made in the meantime wait, no shift is deleted, and once you press **Reconnect Google account** and connect the same account, Backroom checks every person's calendar and every published shift from the last four weeks and resends what is needed.

## If you connect a different Google account

Connecting another account while one is connected (with **Reconnect Google account** and a different choice) makes new calendars in the new account and shares them again. The old account's calendars stay where they were, still shared with your staff and no longer updated, so staff would see two schedules. Backroom cannot delete them, because it no longer has access to that account.

The calendar card shows a notice naming the old account. To clear it:

1. Open Google Calendar signed in as the old account.
2. Under **My calendars**, find each calendar named after your business and a person. Open its **Settings and sharing** and choose **Delete**.
3. Back in Backroom, press **I deleted them** on the notice.

If you disconnected first and then connected another account, no notice appears: step 2 of **How to disconnect** below already covers those calendars.

## How to disconnect

1. In Backroom, open **Settings**, **Google Calendar**, and click **Disconnect**, then confirm. Backroom stops sending changes and gives its permission back to Google.
2. The calendars stay in the Google account, still shared. To remove them, open Google Calendar as that account, find each calendar under **My calendars**, open its **Settings and sharing**, and choose **Delete**.
3. To be sure the permission is gone, open [myaccount.google.com/permissions](https://myaccount.google.com/permissions) as that account. Backroom should not be listed. If it is, click it and choose **Remove access**.
