# Importing schedule history

This page is for the owner. It explains the one file format Backroom imports, how it reads dates and times, and what an import does to the schedule, hours and calendars.

Open it in Backroom under **Settings**, **Schedule history**, **Import from a spreadsheet**. Only the owner can import, and a shared store tablet never can.

## The standard file

Backroom imports one format, whatever spreadsheet it came from: a CSV file with a first row of column names, then **one row per shift**.

| Column | Needed | What it holds |
| --- | --- | --- |
| `date` | Yes | The day the shift starts. |
| `person` | Yes | Who worked it: their name as Backroom knows it, or their email. |
| `start` | Yes, or `times` | When the shift starts. |
| `end` | Yes, or `times` | When it ends. An end at or before the start is the next day. |
| `location` | No | Where it was worked. Rows without one go to a location you choose. |
| `note` | No | Any note for the shift, up to 200 characters. |

Your columns do not need these names. After you choose the file, the page lists your columns and you say which one is the date, which the person, and so on. Columns that already have the names above are matched for you. One column may hold both times, such as `9-5`, in place of a start and an end.

An example, with invented people:

```csv
date,person,start,end,location,note
2026-03-02,Sam Rivera,9,5,Main Street,
2026-03-02,Jo Park,2pm,10pm,Main Street,Closing
3/3/2026,jo park,10:15,3:30,,Covering
```

Save from Excel, Numbers or Google Sheets with **Save as** or **Download** and choose CSV. Commas, semicolons and tabs between columns all work, and so do quoted cells.

A file may be up to 2 MB and 5,000 rows. For more, split it, such as one year per file.

The file is read in your browser. Its rows go to Backroom 40 at a time, and Backroom reads every cell again itself.

## Dates

Backroom reads `2026-03-05`, `2026/3/5`, `3/5/2026`, `3/5/26`, `Mar 5, 2026`, `5 March 2026`, and any of these after a weekday such as `Thu` or `Thursday,`.

- **Month first or day first.** `3/5/2026` is 5 March when you choose **Month first** (the default) and 3 May when you choose **Day first**.
- **No year.** A date such as `3/5` needs the year from the box **Year for dates without one**. A file whose dates have no year and that crosses New Year must be split at the turn of the year, or given years first.
- A date that is not a real day, such as `2/30/2026`, is never guessed. Its row is listed with its row number.

## Times

Backroom reads `14:00`, `2:30 PM`, `2pm`, `2 p.m.`, `9:30`, `0900`, `noon` and `midnight`, in one cell with both times (`2-7`, `10:15-3:30`, `9 to 5`, `9:30 – 4`) or in two cells.

### How a time with no am or pm is read

A time such as `2` or `10:15` could be morning or afternoon. Backroom reads it by one rule, which the check step shows in words and lets you change:

- **The start.** From the **Mornings start at** hour to 11 is the morning, 12 is noon, and anything lower is the afternoon. With the default of 7, a start of `7` to `11` is the morning, `12` is noon and `1` to `6` is the afternoon.
- **The end.** The first time after the start that the clock shows it.
- **When one side says am or pm**, or uses the 24-hour clock (`14:00`, `07:00`), the other side is read next to it: the end is the first time after a fixed start, and the start is the last time before a fixed end.

| Written | Read as |
| --- | --- |
| `2-7` | 2:00 PM to 7:00 PM |
| `9-5` | 9:00 AM to 5:00 PM |
| `10:15-3:30` | 10:15 AM to 3:30 PM |
| `12-8` | noon to 8:00 PM |
| `6-10` | 6:00 PM to 10:00 PM, or 6:00 AM to 10:00 AM with mornings from 6 |
| `10-2pm` | 10:00 AM to 2:00 PM |
| `10pm-2am` | 10:00 PM to 2:00 AM the next day |
| `9-9` | 9:00 AM to 9:00 PM |
| `open-close` | not read: listed with its row number |

If your shop opens early, such as a bakery at 5, set **Mornings start at** to 5 and check again. The check step shows the first shifts it will add, with their times, so you can see the rule did what you meant before anything is saved.

## Names and locations

Backroom never adds a person. For each name in the file it looks, in this order, for:

1. someone whose name is written exactly the same;
2. someone whose name matches when case and extra spaces are ignored, so `jo  PARK` is Jo Park;
3. someone whose email is the value in the file.

A name that matches nobody, or more than one person, waits for you. Choose who it is, or **Skip these rows**. Three spellings of one person can all be pointed at them.

- **Someone who has left.** People who have left are in the list, marked "has left". Their past shifts import; their upcoming ones are skipped. Importing never brings anyone back or lets them sign in.
- **Someone who was never in Backroom.** Add them on the People page, then remove them, then import. Adding them makes an invitation, so they could sign in with that Google account until you remove them; do both straight away.

Locations match the same way, by name. A location that is archived takes past shifts only.

## What the check shows

Nothing is saved until you press **Import**. The check lists:

- **Shifts to add**, with the first few as Backroom read them;
- **Already in Backroom**: the person already has a shift starting at that time that day, or the file repeats an earlier row;
- **Rows it cannot read**, each with its row number and the reason;
- **Names or places to match**;
- **Skipped**: rows you chose to skip, a closed day, or an upcoming shift for someone who has left;
- **Flagged**: shifts that overlap another shift of the same person, or fall in their approved time off (or, for an upcoming shift, outside their availability). These are imported all the same, the way a manager's override is, and the schedule marks each one.

The row numbers are the spreadsheet's own: the column names are row 1.

## What an import does

- **Each shift is keyed by person, date and start.** A shift whose key is already stored is never added again, and a shift the file lists twice, however far apart, is counted and added once. Importing the same file twice adds nothing, and an import that stopped part way can be run again: it adds only what is missing.
- **Weeks.** A week that is over and had no schedule yet is made **published**, so its hours count on the Hours page. A week that is current or ahead and had no schedule starts as a **draft**: nobody sees it and its hours do not count until a manager publishes it. A week that already exists keeps its state, published or draft, and the imported shifts join it. **So a shift dated today or later in a week that is already published is seen by staff as soon as the import runs**, and is sent to Google Calendar when one is connected. The check step counts the shifts it adds three ways: *Staff see at once* (today or later, week already published), *Into draft weeks* (seen only by managers until a manager publishes), and *Past shifts as history* (published, so their hours count). You tick a box saying you know which is which before the import button appears. If a week is published while you are on the check step, the import lands by the week as it is then, and the finished screen shows the three counts again with a note that they changed.
- **Calendars.** Only an upcoming shift in a published week is sent to Google Calendar, and only while a calendar account is connected. Imported history is never queued. One thing to know: the owner's **Resync** on the Calendar card re-sends every published shift from 28 days ago on, so a Resync after an import also puts the last four weeks of imported history on calendars.
- **A closed day.** A shift on a day the location is closed, by a special day in Settings, is skipped and listed.
- **The record.** Each part of the import writes one `schedule.imported` audit record: who, when, how many shifts, the first and last date, how many were flagged and which kinds. The file itself is never stored.

## Safety

- The cells of the file are only ever shown as text, never run. The hours CSV that Backroom exports puts an apostrophe before any value that starts with `=`, `+`, `-` or `@`, so a name in a spreadsheet stays a name.
- Only the owner may import; managers, staff and shared devices are refused.

## A spreadsheet that is not one row per shift

Many schedules are drawn as blocks: a date, then the people working that day under it. Turn such a sheet into the standard file first, on your own computer.

`scripts/examples/sheet-to-csv.ts` is an example converter for **one** block layout: a year in a cell near the top, a row with a month name, then one block per day whose first row has the date as `M/D` in the first column and the weekday in the second, a person's name in the third column, a time range such as `10:15-3:30` in the fourth and hours in the fifth, with a blank row between days. It ignores note columns, handles months out of order and a year that rolls over, lists rows it cannot read with their row numbers, warns when the hours column disagrees with the times, and sends nothing anywhere.

```sh
node scripts/examples/sheet-to-csv.ts my-schedule-tab.csv --out import.csv
```

Its columns are options (`--date-column`, `--name-column`, `--times-column`, `--hours-column`, counted from 1), and `--year` and `--location` fill in what the sheet leaves out. It handles one layout and is meant to be copied and adapted for another. The app never uses it.
