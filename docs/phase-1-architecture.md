# Architecture and plan

Date: 15 December 2026. Status: phases 2 to 6 are built, except where the next section says otherwise.

## As built

The rest of this document is the original plan. Where the two differ, this section is right.

| Plan | What was built |
|---|---|
| Google version first, open version in Phase 4 | Open version first. It needs no key, can speak directions, and can route around closures. |
| `@vis.gl/react-google-maps` | Not used. Both maps sit behind one small adapter that talks to each map library directly. |
| Valhalla in Docker | Public Valhalla service by default. `VALHALLA_URL` points to your own. |
| Hosted Supabase | The same database structure and access rules run in a PostgreSQL and PostGIS database inside the server (PGlite), stored in `.data/`. |
| Sign-in and a dispatcher role | Not built. The app accepts connections from the same computer only, and a roadblock report takes effect at once. |
| A language model from a paid service | Two open-source models on the same computer, for language and for speech. A paid service can still be set. |
| Browser speech recognition | Used only when the local speech model is missing. |
| One deployment for everyone | Two ways to run it: complete on your own computer, or online for phones, without storage and language model. |
| Google Places calls from the browser | Made by the server, so the browser key needs only the Maps JavaScript API. |
| Environment names starting with `VITE_` | Replaced. See [.env.example](../.env.example). |
| Playwright browser tests | Not set up. The interface was checked by hand in a browser. |
| Clearing the road ahead and clearance timing, authority notifications | Not built. Their tables exist. |
| Phase 7: message queue, MQTT, LoRa frames and simulator | Not built. Reports made offline are queued in the browser and sent later. |

Added beyond the plan: stops on the way, changing the route in the middle of a trip, "undo", a 3D map with flyovers at their height, five vehicles, twelve kinds of nearby places, signs for places on the map, speed limits and the current speed, light and dark mode, and a practice mode with a simulated vehicle.

### What has been checked

- 174 automated tests pass. They cover scoring, incident matching, navigation, commands, road levels, vehicles, nearby places, speed and speed limits, the online version, both routing services' response formats, server permissions and the database.
- The database rules passed a separate set of 57 checks on PostgreSQL with PostGIS. They have not run on a hosted Supabase project.
- The open version was used in a browser on desktop and phone sizes, in light and dark: search, map picking, routes, layers, a full simulated trip to arrival, leaving the route, recalculating, reporting, a closure detour, eight roadblocks at once, stops, losing the connection, and reloading mid-trip.
- Speed and limits were checked on a simulated trip and with made-up GPS positions along the beach road, with and without a speed from the device. The limits were compared with the police list at NAD, the beach road, the port road flyover, the bypass and Anandapuram.
- The online version was driven in a phone-sized Chrome with moving, made-up GPS: directions, speed warning, a spoken roadblock with a detour, undo, a lost connection and a reload in the middle of the trip.
- The local language model handled 20 sentences in everyday speech sensibly, in 0.2 to 1.5 seconds each.
- Voice was tested with recorded, computer-made speech played into the microphone input of a real Chrome, also very quiet and with noise.
- Drives over and under the NAD flyover in Visakhapatnam showed the vehicle on the right level, with the right sign and spoken hint, by day and night. Other flyovers were not compared with the real place.
- The 3D map ran at 85 to 140 frames per second during a trip on an AMD Radeon 780M, which is a built-in graphics chip. With nothing moving, it draws nothing.

### What has not been checked

- The Google version with a working key. Only its missing-key and wrong-key messages were tried.
- Real GPS movement, a real person speaking into a real microphone, and how Hindi sounds. The test computer has no Hindi voice.
- A real phone. Phone sizes were checked in a desktop browser.
- Real driving. The refresh, deviation and suggestion thresholds are still starting values.

## The original plan

The ten deliverables from the brief are numbered 1 to 10 below.

## Findings that change the plan

The brief asks for Google Maps Platform and for several things that Google's terms or APIs do not allow. I read the terms (main terms last modified 26 August 2026, service terms 9 December 2026). This is an engineer's reading, not legal advice.

| The brief asks for | What stands in the way |
|---|---|
| Spoken turn-by-turn directions and spoken ETAs | Terms 3.2.3(a)(iv) bar using Google Maps content with text-to-speech. 3.2.3(c)(vi) specifically rules out turning driving times into speech. |
| Use by real ambulances | Terms 3.2.1(c)(i) bar uses where a failure could reasonably be expected to cause death or serious injury. Ambulances are not named, but live emergency use plausibly falls under it. |
| Cached routes for poor connectivity | 3.2.3(b) bars caching except where listed. For the Routes API, only coordinates are listed, for up to 30 days. |
| Research use of route and traffic data | 3.2.3(c)(vii) bars using Google content to train, test or validate machine-learning models. |
| Routing around a reported closure | The Routes API has no "avoid this area" input. Google's own alternatives can be re-ranked, but a detour cannot be forced. |
| "What's causing the delay?" | Google returns where traffic is slow, not why. Causes can only come from our own incident data. |
| An in-vehicle system | 3.2.3(f) bars applications embedded in a vehicle. A phone or tablet in a mount is a different case from a dashboard system. |
| Mixing providers on one map | 3.2.3(e) bars using Google services with or near a non-Google map in the same application. |

### Recommended way through

Build one codebase that can be deployed with either of two map profiles, chosen by configuration:

| | `google` profile | `open` profile |
|---|---|---|
| Map, routing, data | Google Maps, Routes API, Places | MapLibre, Valhalla, OpenStreetMap |
| Live traffic | Yes | No. Accepts speeds that we supply. |
| Spoken directions | No. On-screen only. | Yes. Valhalla generates English and Hindi instructions. |
| Forced detour around a closure | No | Yes, by excluding an area |
| Storing routes, offline use, model training | No | Yes, under the OpenStreetMap licence (attribution and share-alike) |
| Best for | Traffic-aware planning and demos | Voice navigation, LoRa and the routing research |

The profile is fixed per deployment rather than switched inside the app, which keeps clear of 3.2.3(e).

Phases 2 and 3 are the same either way, so this choice does not delay them. Phase 4 adds the `open` profile, because that is where voice first needs it.

Other routes to voice plus live traffic, if you need both in one app:

- Written permission from Google.
- Google's Navigation SDK, which is for native Android and iOS apps, not the web.
- Another commercial provider such as Mappls, TomTom or HERE. I have not checked their terms.

**Before any trial in a real ambulance**, get a written answer from Google or use the `open` profile. This applies however the software is built.

## 1. Audit

**Existing code:** none. This folder was created empty for this project, so there is nothing to reuse or preserve.

A separate "Final Year Project" folder on the Desktop contains a framework paper and a route navigation notebook. It was not opened and nothing here is based on it.

**Tools on this computer:**

| Tool | State |
|---|---|
| Node.js 24.18, npm 11.16, Git 2.53 | Ready |
| Python 3.13 | Ready, not needed yet |
| Docker 29.9 | Installed but not running. Needed in Phase 4 for Valhalla. |
| Supabase CLI | Not installed. Can be added as a project dependency. |

## 2. Technology stack

| Part | Choice | Why |
|---|---|---|
| Language | TypeScript throughout | One set of types shared by the browser, server and routing engine |
| Web app | React and Vite | The app is one full-screen map. It gains nothing from server-rendered pages. |
| Server | Node.js and Fastify | Hides API keys. Also a long-running process, which MQTT and a LoRa gateway will need. |
| Google map | `@vis.gl/react-google-maps` | React components over the Maps JavaScript API |
| Open map | MapLibre GL | Renders OpenStreetMap vector tiles |
| App state | Zustand | Usable outside React, so voice and navigation do not depend on the interface |
| Validation | Zod | Checks provider responses, LLM tool calls and radio messages at the edges |
| Database | Supabase (PostgreSQL, PostGIS, Auth, Realtime) | As requested |
| Tests | Vitest and Playwright | Logic tests and browser tests |
| Repository | npm workspaces | Already installed, no extra tool |

Next.js was considered. It would hide the keys equally well, but its usual serverless hosting does not suit permanent MQTT or gateway connections.

## 3. System architecture

```mermaid
flowchart TB
  subgraph web["Browser: apps/web"]
    UI["Panels, bottom sheets, map controls"]
    VOICE["VoiceService<br/>listen, speak, interrupt"]
    BUS["Command bus<br/>the only way to change anything"]
    STORE["App state"]
    MAP["MapService<br/>Google or MapLibre adapter"]
    LOC["LocationService<br/>GPS"]
    NAV["NavigationService<br/>progress, deviation, ETA"]
  end

  subgraph core["Shared logic: packages/core"]
    SCORE["Route-scoring engine"]
    MATCH["Incident-to-route matching"]
    TYPES["Types, interfaces, data labels"]
  end

  subgraph server["Server: apps/server"]
    ROUTE["RoutingService"]
    AI["AIAssistantService"]
    INC["IncidentService"]
    EMG["EmergencyRoutingService"]
    COMM["CommunicationService"]
  end

  subgraph outside["External services"]
    GOOGLE["Google Routes and Places"]
    VAL["Valhalla<br/>self-hosted"]
    LLM["LLM provider"]
    DB[("Supabase<br/>PostgreSQL and PostGIS")]
  end

  subgraph future["Phase 7 and later"]
    MQTT["MQTT broker"]
    GW["LoRa gateway"]
    NODE["ESP32 nodes and vehicles"]
  end

  UI --> BUS
  VOICE --> BUS
  BUS --> STORE
  STORE --> MAP
  STORE --> UI
  LOC --> NAV
  NAV --> STORE
  NAV --> MATCH
  BUS --> ROUTE
  BUS --> INC
  UI -- "chat text" --> AI
  AI -- "requested actions" --> BUS
  ROUTE --> GOOGLE
  ROUTE --> VAL
  ROUTE --> SCORE
  SCORE --> MATCH
  EMG --> ROUTE
  EMG --> COMM
  INC --> DB
  DB -- "live updates" --> STORE
  AI --> LLM
  COMM --> INC
  COMM -.-> MQTT
  MQTT -.-> GW
  GW -.-> NODE
```

Four rules hold this together:

1. **One command bus.** Buttons, voice and the assistant all issue the same commands. The assistant can only request a command. Our code checks it, asks for confirmation when needed, and runs it.
2. **Every fact is labelled.** Each ETA, route and incident carries its source, age and status (live, cached, reported, verified or simulated). The interface shows the label.
3. **Speech is checked.** The voice module refuses to speak anything labelled as Google content. It can always speak our own incident alerts and command confirmations.
4. **Failures stay contained.** Navigation never calls the assistant. Common voice commands such as "start navigation" are matched by fixed rules, so they work when the LLM is down.

### Route updates while driving

| Trigger | Action |
|---|---|
| Every 3 minutes while navigating and visible | Refresh traffic and ETA |
| An incident is reported or verified near the route ahead | Re-score at once, then request new routes |
| Off-route for 3 GPS fixes in a row by more than 50 m, or twice the GPS accuracy if larger | Offer to recalculate |
| An alternative saves at least 2 minutes and at least 10% | Suggest it, at most once every 3 minutes. Never switch automatically. |
| A map layer or style changes | No route request |

These thresholds are starting values and will need tuning on real drives.

### Route scoring

Every route gets a cost in seconds, so each part can be explained to the user:

```
cost = T_free + β × (T_traffic − T_free) + Σ penalty(severity) × confidence(status) × e^(−age/τ)
```

- `T_traffic − T_free` is the delay caused by traffic.
- `β` is how much of that delay an ambulance with sirens actually suffers. It stays at 1, meaning no advantage, until you have measured data to justify a lower value.
- `confidence` is low for an unverified report and high for a verified one.
- A route through a verified full closure is marked unavailable instead of being given a penalty.

| Preference | Ranked by |
|---|---|
| Fastest | `T_traffic` |
| Shortest | Distance |
| Least congested | `T_traffic ÷ T_free` |
| Most reliable | Disabled until enough of our own trips are recorded on those roads |
| Emergency priority | The full cost above, labelled experimental |

`β`, the penalties and `τ` are the research variables. Calibrate them from your own GPS traces, not from Google estimates.

## 4. Modules

```
apps/web/        MapService, LocationService, NavigationService, VoiceService, interface
apps/server/     RoutingService, TrafficService, AIAssistantService, IncidentService,
                 EmergencyRoutingService, CommunicationService
packages/core/   Types, interfaces, scoring, matching, navigation maths. No Google, browser or database code.
supabase/        Database migrations
docs/            This document and the decision log (decisions.md)
```

| Module | Responsibility | Replaceable part |
|---|---|---|
| MapService | Draw the map, layers, markers and routes | Google or MapLibre adapter |
| RoutingService | Get routes and convert them to our own format | `RoutingProvider` |
| TrafficService | Delay and congestion per route, with its age | Follows the routing provider |
| LocationService | GPS, permission, accuracy warnings | Browser GPS, later LoRa or a hardware GPS |
| NavigationService | Progress, next turn, deviation, refresh timing | None |
| VoiceService | Speech input and output | Browser speech, later OpenAI Realtime |
| AIAssistantService | Conversation and tool requests | `LlmProvider` |
| IncidentService | Report, verify, expire | None |
| EmergencyRoutingService | Priority, cleared paths, clearance timing | Scoring strategy |
| CommunicationService | Send, receive, de-duplicate, retry | `Transport` |
| LoRaIntegrationAdapter | Convert radio frames to messages | Phase 7: interface and simulator only |

The two interfaces that matter most for the research:

```ts
interface RoutingProvider {
  readonly id: 'google' | 'valhalla';
  readonly capabilities: {
    liveTraffic: boolean;
    excludeAreas: boolean;       // can it route around a closure?
    speakableInstructions: boolean;
    storableRoutes: boolean;
  };
  computeRoutes(request: RouteRequest, signal: AbortSignal): Promise<Route[]>;
}

interface Transport {
  readonly kind: 'internet_api' | 'websocket' | 'mqtt' | 'lora' | 'store_forward';
  readonly maxPayloadBytes: number;
  send(message: OutboundMessage): Promise<DeliveryReceipt>;
  onMessage(handler: (message: InboundMessage) => void): () => void;
}
```

### Assistant actions

| Runs immediately | Asks for confirmation first |
|---|---|
| Search, get location, nearby hospitals, route and traffic information, change layer, calculate routes, start navigation | Report an incident |
| Select a route, set origin or destination, when not navigating | The same actions while navigating |
| | Stop navigation |

Confirmation is enforced by the command bus, not by the prompt, so a confused model cannot skip it. Distances, times and incident status in replies are filled in by our code from tool results. The model never writes those numbers itself.

## 5. Database

The full proposal is in [the migration file](../supabase/migrations/20261215000000_initial_schema.sql). It has 15 tables:

| Group | Tables |
|---|---|
| People and vehicles | `profiles`, `authorities`, `emergency_vehicles`, `vehicle_assignments`, `vehicle_locations` |
| Incidents | `incidents`, `incident_events`, `road_obstructions` |
| Routes | `route_sessions`, `route_options`, `route_events` |
| Alerts and messages | `emergency_alerts`, `authority_notifications`, `comm_messages` |
| Settings | `system_config` |

The database itself enforces the safety rules:

- A reporter cannot mark an incident verified or change its source.
- A verified incident always records who verified it and when, and each status change is logged.
- Simulated data cannot have its label removed.
- Google routes cannot be stored, and Google coordinates are deleted after 30 days.
- Drivers see only their own vehicle. Dispatchers, authorities and administrators see all.
- Anonymous visitors see nothing.

I applied it to an in-memory PostgreSQL with PostGIS and ran 53 checks, mostly on these rules. All passed. It has not been run on a real Supabase project yet.

## 6. API keys and services

| Service | Needed from | What to create |
|---|---|---|
| Google Cloud project with an Indian billing account | Phase 2 | Enable Maps JavaScript API, Places API (New), Routes API and Geocoding API |
| Browser key | Phase 2 | Restrict to your website addresses, and to Maps JavaScript and Places |
| Server key | Phase 3 | Restrict to Routes and Geocoding, and to the server's IP address once hosted |
| Map ID, vector type | Phase 2 | Needed for the new markers. Tilt and rotation need a vector map. |
| Supabase project | Phase 6, earlier if you want sign-in | Project URL, publishable key, secret key |
| LLM provider key | Phase 5 | Any provider that supports tool calling |
| OpenAI Realtime key | Optional, after Phase 5 | Only for natural spoken conversation |

You need to create the accounts and keys yourself. Put them in a `.env` file copied from [.env.example](../.env.example), and never in chat or in Git. Set a daily quota on each Google API and a budget alert before first use.

The browser key is always visible to visitors. Its restrictions are what protect it.

## 7. Implementation sequence

| Phase | Result | Finished when | My build time |
|---|---|---|---|
| 2. Core map | Map, search, GPS, markers, layers, desktop and mobile layouts | Start and destination can be set in every way the brief lists, and changing layers never clears them | 20 to 30 min |
| 3. Routing | All returned routes, comparison cards, preferences, scoring engine | Scoring tests pass and real routes match what Google returns | 15 to 25 min |
| 4. Navigation | Live progress, deviation, refresh, `open` profile, spoken directions | A replayed GPS trace triggers the right turns, deviation and suggestions | 30 to 45 min |
| 5. Assistant | Text and voice commands, tool calling, confirmations | Every example command in the brief works, and navigation works with the LLM off | 20 to 30 min |
| 6. Emergency | Incident reporting and review, map markers, incident-aware scoring | A verified closure changes the recommendation live on a second device | 15 to 25 min |
| 7. Future links | Message queue, MQTT adapter, LoRa frame format, simulator | Simulated radio messages reach the map, clearly marked as simulated | 15 to 25 min |

These are rough estimates of my own working time, from the expected amount of code plus testing. They leave out your reviews, account setup, building the Valhalla road graph, hardware work and road testing. Road testing and approvals will set the real calendar.

## 8. API limits and costs

### Google prices

Per 1,000 requests after the free monthly allowance, in US dollars:

| Request type | India: free, then | Global: free, then |
|---|---|---|
| Map load | 70,000, then $2.10 | 10,000, then $7.00 |
| Place details, Essentials | 70,000, then $1.50 | 10,000, then $5.00 |
| Nearby search, Pro (hospitals) | 35,000, then $9.60 | 5,000, then $32.00 |
| Routes with traffic, Pro | 35,000, then $3.00 | 5,000, then $10.00 |
| Routes with traffic colours on the line, Enterprise | 7,000, then $4.50 | 1,000, then $15.00 |

Indian prices need an Indian billing account and mostly Indian usage.

**Example:** a 30-minute trip refreshed every 3 minutes uses 11 route requests. At the Pro level, the free allowance covers about 3,180 such trips a month in India, or about 450 at global limits. Requesting traffic colours every time would cut that to about 640 and 90. So the app will use the Pro level by default and request colours only when the user asks for them.

### Other limits

- **Alternatives:** Google's guide says up to three besides the main route, while its API reference says up to three in total. The app shows whatever is returned. Adding a waypoint removes all alternatives.
- **Shortest route:** available as an experimental option that may choose dirt roads. The app will warn about this.
- **Emergency vehicles:** I found no ambulance mode in the Routes API. ETAs are for ordinary cars.
- **Traffic layer:** it displays traffic but has no documented way for code to read it.
- **45° imagery:** removed from the Maps JavaScript API in May 2026, so satellite view will not have it. Heatmap and Drawing libraries are also gone.
- **Hospitals:** Places does not tell us about emergency capability or free beds. The app will rank hospitals by driving time, not straight-line distance, and will not imply that they can accept a patient.
- **Supabase free plan:** 500 MB database, 200 simultaneous live connections, 2 million live messages a month. Projects pause after a week without activity.
- **Browser GPS:** stops or slows when the screen locks or the tab is hidden. The app will keep the screen awake. Reliable background tracking needs a native app later.
- **Secure connection:** GPS and microphone access need HTTPS on any device other than the development computer.
- **Speech recognition:** some browsers do not support it. Chrome normally sends audio to a server, so it needs internet. Quality in Telugu and Hindi must be tested before it is promised.
- **LoRa:** see below.

### LoRa capacity

A compact incident message fits in 26 bytes: type (1), message ID (4), source (2), time (4), position (8), category and severity (1), lifetime (1), hop count (1), authentication code (4).

| Spreading factor, 125 kHz | Time on air per hop |
|---|---|
| SF7 (short range, fast) | about 62 ms |
| SF10 | about 412 ms |
| SF12 (long range, slow) | about 1,650 ms |

So LoRa can carry positions and incident codes, but not map data, full routes or traffic. Messages need the authentication code, because otherwise anyone with a radio could inject a false closure. Anything received by radio enters as unverified.

India allows licence-exempt short-range devices in 865 to 868 MHz under 2021 rules. Check the power and duty-cycle limits in the official gazette before choosing hardware, because I could not confirm them.

## 9. Features that need external services

| Feature | Needs |
|---|---|
| Map, satellite and terrain, place search | Google, or a tile server in the `open` profile |
| New routes and live traffic | Google. Valhalla gives routes without live traffic. |
| Nearest hospital | Google Places, or OpenStreetMap data |
| Conversational assistant | LLM provider |
| Speech recognition | Usually the browser vendor's server |
| Sharing incidents and vehicle positions | Supabase |
| Authority notifications | Supabase, and later MQTT, SMS or similar |

## 10. Features that work locally

| Feature | Note |
|---|---|
| GPS position, speed and heading | No internet needed |
| Progress and deviation on the route already loaded | Runs in the browser |
| Route scoring and matching incidents to routes | Runs in `packages/core` |
| Fixed voice commands | Work without the LLM. Speech recognition may still need internet. |
| Spoken output | Needs a voice installed on the device |
| Queuing incident reports made offline | Sent later, and stored only once |
| Cached incidents | Shown with their age |
| Routes and maps with no internet | `open` profile only, with Valhalla and map tiles running on a nearby machine |

The app will not be described as working fully offline. With the `google` profile, losing the connection means no new map areas, routes or traffic.

## Sources

- [Google Maps Platform terms](https://cloud.google.com/maps-platform/terms) and [service-specific terms](https://cloud.google.com/maps-platform/terms/maps-service-terms)
- [India prices](https://developers.google.com/maps/billing-and-pricing/pricing-india), [global prices](https://developers.google.com/maps/billing-and-pricing/pricing) and [India eligibility](https://developers.google.com/maps/billing-and-pricing/india)
- [Routes API reference](https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes), [alternative routes](https://developers.google.com/maps/documentation/routes/alternative-routes) and [billing levels](https://developers.google.com/maps/documentation/routes/usage-and-billing)
- [Google Maps deprecations](https://developers.google.com/maps/deprecations), [advanced markers](https://developers.google.com/maps/documentation/javascript/advanced-markers/overview) and [traffic layer](https://developers.google.com/maps/documentation/javascript/trafficlayer)
- [Valhalla API](https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference), [Valhalla traffic](https://valhalla.github.io/valhalla/mjolnir/historical_traffic) and [Valhalla languages](https://github.com/valhalla/valhalla/tree/master/locales)
- [OpenStreetMap licence](https://www.openstreetmap.org/copyright)
- [Supabase prices](https://supabase.com/pricing)
- [Web Speech API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API)
- [India 865 to 868 MHz rules, 2021](https://www.thc.nic.in/Central%20Governmental%20Rules/use%20of%20low%20power%20Equipment%20in%20the%20frequency%20band%20865%20to%20868%20MHz%20for%20Short%20Range%20Devices%20Exemption%20from%20Licence%20Rules,2021.pdf)

The LoRa airtimes are calculated with the standard Semtech formula: coding rate 4/5, 8-symbol preamble, explicit header, checksum on.
