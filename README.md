# EVRO - Emergency Vehicle Route Optimization

A web app that plans, compares and follows routes for ambulances, fire trucks and police trucks, and for cars and bikes. It leads around reported roadblocks, gives spoken directions in English or Hindi, shows the trip on a 3D map with flyovers and bridges at their height, and understands typed or spoken requests in your own words.

**This is a research prototype. Do not rely on it in a real emergency.** See [Limits](#limits).

## Run it

You need Node.js 24 or newer and an internet connection. No key or account is needed.

```powershell
npm install
npm run dev
```

Open <http://localhost:5173>.

To talk to it in your own words, download the two open-source models once (about 5 GB). They run on your computer, so your voice never leaves it, and they need no key:

```powershell
npm run setup-ai
```

| Command | What it does |
|---|---|
| `npm run dev` | Starts the app for development |
| `npm start` | Builds and starts the finished version |
| `npm run build:hosted` | Builds the online version, as Vercel does |
| `npm run setup-ai` | Downloads the language and speech models, and continues if it was interrupted |
| `npm test` | Runs the automated tests |
| `npm run typecheck` | Checks the types |

Only one copy can run at a time, because both would use the same local database in `.data/`. Delete that folder while the app is stopped to start with an empty one.

## Try it without driving

1. Open Settings and turn on **Practice mode**.
2. Choose a start and a destination, then press **Start practice drive**. The vehicle is simulated, the map and routes are real.
3. Press the warning triangle and report a road closure ahead, or say "there is a roadblock ahead".

The app looks for ways around it at once and offers them. Nothing changes until you choose one or say "yes", and "undo" brings the last route back. Practice reports are stored apart from real ones and are labelled everywhere.

### Things to say or type

- "I want to go to the beach from where I am, but make sure the route goes through Sabbavaram, then Gajuwaka and Scindia"
- "Hey, I changed my mind, let's take the other route" (also in the middle of a trip)
- "Can we stop at a petrol bunk on the way?", "skip Scindia"
- "There is a roadblock ahead", then "yes", "the second one" or "keep this route"
- "Go back to the original route", "undo", "how long is left?"
- "Where is the nearest police station?", "take me to the nearest petrol pump", "where can I fix a flat tyre?"
- "Switch to the bike", "I am in the fire truck now"
- "What is the speed limit here?", "how fast am I going?", "hide the shop icons", "show speed limits"

### If it does not hear you

- **Use Chrome or Edge.** The preview window inside Claude blocks the microphone and GPS for every page. EVRO shows a button there that opens it in your own browser.
- **Press "Allow"** when the browser asks for the microphone. If you blocked it earlier, use the icon to the left of the web address.
- **The usual microphone may be silent,** for example when headphones without a microphone are plugged in. EVRO then listens on the others and keeps the one that hears you. You can also choose one in Settings, under Voice.

## On your phone

A phone gives EVRO its position only over HTTPS, so for a real drive it has to be online. The online version runs on [Vercel](https://vercel.com). Import the repository there with `apps/web` as the root directory. [vercel.json](apps/web/vercel.json) has the rest, and no keys are needed. Each push to `main` then updates it. Without a push, `npx vercel deploy --prod` does the same from this folder.

On the phone, open the address, allow location and microphone, and choose **Add to home screen** in the browser's menu. Keep EVRO on the screen while driving: browsers stop GPS for pages in the background. EVRO keeps the screen on during a trip.

| | On your computer | Online |
|---|---|---|
| Routes, 3D map, speed limits, places, directions | Yes | Yes |
| GPS on a phone | No | Yes |
| Reported incidents | Stored in the local database | Stay in the browser of that phone |
| Log of trips | Yes | No |
| Recorded rides | On the device, and in the team's database once one is set up | The same |
| Requests in your own words | Yes, with the local models | Set phrases only, such as those above |
| Speech recognition | On your computer | By the browser, which usually sends the recording to its maker |

Anyone with the address can use the online version. It holds no keys and no data of yours. Positions are sent only to work out routes, names and places.

## Recorded rides

EVRO records every real ride by itself, and shows under **Rides** where time was lost to traffic and where to signals. The rides are for training a model of driving times later. In a browser this works only while EVRO is on the screen. An Android app that also records in the background is in `apps/web/android`. It builds, but has not been tried on a phone yet.

[docs/rides.md](docs/rides.md) explains what is stored, how traffic is told from a signal, and how to set up the team's database and accounts.

## Vehicles and nearby places

Choose the vehicle at the top of the panel, or say it. Each one has its own model on the map, and the routes are worked out again for it.

| Vehicle | What its routes take into account |
|---|---|
| Ambulance, police truck | Roads for cars, and their height and width |
| Fire truck | Roads for trucks, and its height, width, length and weight |
| Car | Roads for cars, and its height and width |
| Bike, modelled on the black TVS Ronin 225 | Roads for motorcycles |

**Find the nearest** looks for hospitals, police stations, fire stations, petrol pumps, pharmacies, blood banks, mechanics, tyre shops, EV charging, ATMs, public toilets and restaurants. Results are ordered by driving time. Choose one to go there, or press **+** to stop there on the way.

## Places on the map

From street level on, signs show restaurants, cafés, petrol pumps, schools and colleges, police and fire stations, pharmacies, banks, hotels, shops, stations and more. Services have a blue sign and sights a brown one, as beside Indian roads: temples, churches, mosques, museums, monuments, parks. Zoom in to see more of them.

Tap a sign to see its name, and choose **Go here**, **Stop here on the way** or **Start here**. Turn the signs off under **Map type and layers**, or say "hide the places".

## Speed and speed limits

While you drive, your speed stands at the bottom of the screen beside the limit of the road you are on. It turns red when you are over it. This needs GPS or a running trip, and works without a route too.

On the map, each limit is a round sign:

| Sign | Meaning | Source |
|---|---|---|
| Red ring | A recorded speed limit | In Visakhapatnam, the order of the city police in force since 1 December 2026. Elsewhere, OpenStreetMap. |
| Grey ring | Nobody has recorded a limit. The number is the most the law allows your vehicle on such a road. | National notification S.O. 1522(E) of 2018 |

The Visakhapatnam limits are in [limits-visakhapatnam.json](apps/server/data/limits-visakhapatnam.json). Add another city with a file like it.

## The 3D map

Flyovers, bridges and ramps stand above the roads they cross. The route and the vehicle run on the right level, and a flyover above your route turns see-through. Before one, the sign and the voice tell you to take the flyover or to stay below it. The flat map keeps the sign and the voice.

Nothing on the map is animated. When nothing moves, nothing is drawn.

Hills, buildings, vehicles, barriers and the destination are in 3D too. Press **3D** beside the map for a flat one. Building heights come from OpenStreetMap and are estimates where nobody has entered them. Hills are drawn a third higher than they are, so that they can be seen.

## Two versions of the map

Set `MAP_PROFILE` in `.env`. Copy [.env.example](.env.example) to `.env` first.

| | `open` (default) | `google` |
|---|---|---|
| Key needed | No | Yes, with billing |
| Live traffic | No. Times use typical road speeds. | Yes |
| Spoken directions | Yes, English and Hindi | No. Google's terms do not allow it. |
| 3D hills and raised flyovers | Yes | No |
| Speed limits | Yes | No |
| Places on the map | Yes | Google's own |
| Vehicle size in the route | Yes | No. Bikes get their own routes. |
| Detour around a roadblock | Yes | Only if Google happens to return a route that avoids it |
| Tested | Yes | **Not with a working key** |

### To use the Google version

1. In Google Cloud Console, create a project and turn on billing.
2. Enable Maps JavaScript API, Routes API, Places API (New) and Geocoding API.
3. Create two keys. Restrict the browser key to your website address and Maps JavaScript API. Restrict the server key to the other three APIs.
4. Set a daily quota for each API and a budget alert.
5. Put the keys in `.env`, set `MAP_PROFILE=google`, and restart.

### Language models

Fixed commands such as "take me to the nearest hospital" always work, even without a model. `npm run setup-ai` adds Qwen3.5 4B for free sentences and Qwen3-ASR 1.7B for speech. A graphics card or a recent built-in graphics chip makes them quick.

To use another model, set `LLM_MODEL`, and if needed `LLM_BASE_URL` and `LLM_API_KEY`. Either way, the model can only ask for the same actions the buttons offer, and the app checks each one.

## Where things are

```
packages/core/   Scoring, incident matching, navigation, commands. No network or browser code.
apps/server/     Keys, map services, database, live updates
apps/web/        The app itself
supabase/        Database structure and access rules
docs/            Architecture and decision log
```

- [Architecture, and what was built](docs/phase-1-architecture.md)
- [Decision log](docs/decisions.md)

## Limits

- **Times are for ordinary traffic.** No service used here has a mode for emergency vehicles, and the `open` version has no live traffic.
- **Flyover heights are worked out, not measured.** The map says which road lies above which, not by how many metres. A flyover that is missing in OpenStreetMap is missing here, and footbridges stay flat.
- **The sign on the road always wins.** Speed limits can be out of date or missing. Those for Visakhapatnam come from a [news report](https://www.thehansindia.com/news/cities/visakhapatnam/city-police-fix-new-speed-limits-on-major-roads-to-prevent-accidents-1149657) about the police order, not from the order itself, and one stretch of NH 26 is left out because its ends could not be placed. EVRO does not assume that emergency vehicles may go faster.
- **Your speed is as good as your GPS.** Laptops without GPS usually show none.
- **Vehicle sizes are typical values.** Low bridges and weight limits count only where the map has them. Do not trust a route to fit a real fire truck.
- **A roadblock has no level.** A report below a flyover closes the flyover there too.
- **Nearby places are not checked.** The map does not know which hospitals can take an emergency, and has no opening hours. Some entries are wrong. Call ahead.
- **A roadblock report takes effect at once.** Nobody checks it first, which suits a project and not a real service.
- **There is no sign-in.** The version on your computer only accepts connections from that computer, because its reports and trips are private. The online version has neither.
- **It needs the internet.** If the connection drops during a trip, the loaded route and directions continue and reports wait to be sent. New routes, searches and map areas do not work.
- **Speech is not always heard correctly,** place names least of all. The app shows what it heard. Without the local speech model it uses the browser's, and Chrome and Edge usually send that audio to their own servers. Hindi directions need a Hindi voice on the device.
- **At most 20 roadblocks** are avoided at a time, nearest first. The free routing service accepts no more.
- **The online version is for a few people.** Everyone who opens it shares one queue to the free routing service, about one request a second.
- **Public map services are for light use.** For regular use, run your own Valhalla and Photon and set their addresses in `.env`.
- **Satellite photos are coarse** in the `open` version, about 10 m per pixel, and are licensed for non-commercial use only.
- **Borders and place names come from OpenStreetMap** and may differ from official Indian maps.
- **LoRa and MQTT are not built.** The database has a place for their messages.

## Credits

Map data © OpenStreetMap contributors. Tiles by OpenFreeMap and OpenMapTiles. Routes and the speed limits of OpenStreetMap by Valhalla, hosted by FOSSGIS. Speed limits in Visakhapatnam: city police, as reported by The Hans India. Search by Photon, hosted by komoot. Satellite: Sentinel-2 cloudless by EOX (contains modified Copernicus Sentinel data). Elevation: Mapzen, on AWS Terrain Tiles. Models: Qwen, run by llama.cpp.
