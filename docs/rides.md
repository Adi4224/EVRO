# Recorded rides

EVRO records every ride by itself. After about 100 varied rides, they are used to compare models that predict how long a stretch of road takes. Nothing is trained yet.

## What is recorded

| | |
|---|---|
| Positions | Once a second: time, place, accuracy, speed and direction, exactly as the phone measured them |
| Vehicle | The one chosen in EVRO. It can be corrected later under **Rides**. |
| Routes offered | Each route there was to choose from, with the time it was expected to take, also those nobody drove |
| What happened | Start, wrong turns, suggested reroutes and the answers to them |
| Your corrections | What really held you up, where you said so |

Simulated drives are never recorded. Neither is anything from TomTom or Google, because their terms do not allow it.

## When a ride begins and ends

A ride begins once the vehicle has clearly moved: over 12 km/h for a few seconds, and at least 60 m. It ends after eight minutes without driving, and the walk away from the vehicle is cut off. Rides under 500 m or two minutes are dropped.

## Traffic or a signal

Each ride is laid over the roads of OpenStreetMap. The vehicle counts as held up when it stays below 35% of the speed the road allows for at least 15 seconds. Where no limit is known, a usual speed for that kind of road is used, such as 50 km/h on a main road. The reason is then chosen like this:

1. **Signal or crossing**: it stood within 45 m before, or 15 m after, a signal on the map or a crossing with a proper road.
2. **Traffic**: everything else, and also a wait at a crossing of more than three minutes or in a queue longer than 200 m. One change of a signal does not explain those.
3. **Stop**: it stood in one place for more than four minutes, away from any crossing. This is probably fuel or tea, so it does not count as traffic.

Small lanes do not count as crossings. They join main roads every 50 m or so, and then nothing would ever be traffic. The first and last 100 m of a ride are left out.

The positions are always kept, so these rules can change later. Raise `SLOW_RULES` in [rides.ts](../packages/core/src/rides.ts), and every phone works out its rides again and sends the new result.

**Not known yet:** whether these numbers suit the roads of Visakhapatnam. They were chosen by reasoning and tested on made-up drives. The corrections below show how often they are right.

## Correcting a label

Only someone who was there knows what held them up. Open a ride under **Rides** and tap a delay. The map marks the place, and EVRO asks what it was: traffic, a signal or crossing, a stop, or something else, such as a speed breaker.

- If EVRO was right, tap the same answer anyway. Only then does it count as checked.
- Tapping the chosen answer again takes it back.

The list then counts how many of the checked delays EVRO got right. Its own answer is never overwritten: the database keeps it in `slow` and yours in `answers`, so the two can be compared for the paper. An answer belongs to a time, not to an entry in the list, so it stays valid when the rules change.

Answers also work without a connection, on the phone that recorded the ride, and are sent later. Answers from a phone and a computer are put together.

**What this cannot show:** delays that EVRO did not notice at all. They are not in the list.

## Where rides are kept

First on the phone, also without a connection. Once someone is signed in and online, they go to the team's database and stay on the phone as well. Each account sees only its own rides, and the database itself enforces that. A ride of 20 minutes takes about 60 KB, so the free 500 MB hold several thousand.

## Setting up the team database

This takes about ten minutes and needs a free [Supabase](https://supabase.com) account.

1. Make a new project. Choose Mumbai as the region.
2. Open **SQL Editor** and run each file in [supabase/migrations](../supabase/migrations), one at a time, in the order of their names.
3. Under **Authentication**, open the sign-in settings and turn off **Allow new users to sign up**. The address of EVRO is public, so otherwise anyone could make an account.
4. Under **Authentication > Users**, add each person of the team with an email and a password.
5. Under **Project Settings > API Keys**, copy the project URL and the **publishable** key. Put them into `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, in `.env` on this computer and under **Environment Variables** in Vercel. Deploy again afterwards.

Never use the secret key there. EVRO refuses to start with one, because everyone who opens the app would receive it.

Supabase pauses a free project after about a week without use. Rides then wait on the phones until it is resumed.

As soon as a database is set up, EVRO records only for people who are signed in. Rides from before that go to the first account that signs in on that phone.

## In a browser and in the Android app

| | Browser | Android app |
|---|---|---|
| Records while EVRO is on the screen | Yes | Yes |
| Records with the screen off or another app open | No. Browsers stop GPS then. | Yes |
| Starts by itself while EVRO is closed | No | Yes, when the phone notices that it is in a vehicle |

The app needs Android 10 or newer and these permissions: location all the time, physical activity, notifications, and running without battery limits. **Rides** shows what is missing. While it measures, a notification is visible.

### Installing the app

Send the newest `EVRO-….apk` from `apps/web/android` to the phone and open it there. Android asks once whether the app you opened it with may install apps. The app talks to the online version, so that has to be up to date first.

Then open EVRO, go to **Rides** and press **Allow**. For location, choose **Allow all the time**.

### Building the app

This needs Java 21 and the Android SDK 37 with build tools 37.0.0. On the computer it was first built on, both are in the folder `android-build` of the user. In PowerShell, from the project folder:

```
$env:JAVA_HOME = "$HOME\android-build\jdk"
npm run build:android -w @evro/web
cd apps/web/android
.\gradlew.bat assembleDebug
```

On another computer, first write the place of the SDK into `apps/web/android/local.properties`, as `sdk.dir=C\:/path/to/sdk`.

The app is then in `app/build/outputs/apk/debug`. It is signed with a key that Android's tools made on this computer, in `.android/debug.keystore` in the user's folder. Keep a copy of that file: a phone accepts an update only if it is signed with the same key. Otherwise EVRO has to be removed first, and rides that were not sent yet are lost with it.

### What only a real phone can show

The app builds, and Google's checker finds no errors in it. It has not run on a phone yet. These need a test drive:

- How long the phone takes to notice a ride while EVRO is closed. Android usually needs a minute or two, so the beginning of such a ride is missing. Opening EVRO before setting off avoids that.
- Whether the maker of the phone stops the app anyway. Xiaomi, Oppo, Vivo and Realme have their own setting for this, often called "Autostart".
- Whether a motorbike is recognised as a vehicle.
- How much battery an hour of recording takes.
