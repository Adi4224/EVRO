# Decision log

Each entry records a major choice, why it was made, and what it costs. All are from 15 December 2026. Add new entries at the end. If a decision changes, mark the old one as replaced instead of editing it.

## 1. Two map profiles, fixed per deployment

**Decision:** one codebase runs with either a `google` or an `open` (OpenStreetMap) profile, chosen in configuration.

**Why:** Google offers live traffic but bars spoken directions, route storage and model training. The open profile allows those but has no live traffic. Google also bars use with or near a non-Google map in the same application, so users cannot switch profiles inside the app.

**Cost:** two map adapters and two routing adapters to maintain. No single deployment has both live traffic and spoken directions.

## 2. A separate, long-running server

**Decision:** a Node.js server sits between the browser and all paid or secret services.

**Why:** it protects keys, limits spending, and can hold the permanent connections that MQTT and a LoRa gateway need.

**Cost:** one more thing to host than a purely serverless design.

## 3. Shared logic knows nothing about Google, browsers or databases

**Decision:** scoring, incident matching and navigation maths live in `packages/core`, with no outside dependencies on those services.

**Why:** this is the part the research will change and measure. It must be testable without a network, and the same code must give the same answer in the browser and on the server.

**Cost:** each provider's response has to be converted to our own format.

## 4. Route cost is measured in seconds

**Decision:** the scoring engine adds delays and penalties in seconds instead of combining weighted scores from 0 to 1.

**Why:** every part has a physical meaning, can be shown to a user, and can be calibrated against recorded trips.

**Cost:** some risks, such as an uncertain report, must be expressed as an equivalent delay. That is a judgement until there is data.

## 5. All actions go through one command bus

**Decision:** buttons, voice and the assistant issue the same checked commands. Confirmation is enforced there.

**Why:** the assistant cannot do anything the interface cannot, and cannot skip a confirmation. Navigation does not depend on the assistant.

**Cost:** a little more structure for simple buttons.

## 6. Every fact carries its source and age

**Decision:** routes, ETAs, incidents and positions are labelled with where they came from and when.

**Why:** one mechanism meets several requirements: telling live data from cached, reported and simulated data, stopping Google content from being spoken, and separating internet data from LoRa data.

**Cost:** slightly larger data structures everywhere.

## 7. The database enforces the trust rules

**Decision:** who can verify an incident, what counts as simulated, and who sees vehicle positions are database rules, not just interface behaviour.

**Why:** a modified client, a bug or a forged radio message should not be able to create a verified closure.

**Cost:** rule changes need a database migration.

## 8. Messages are independent of how they travel

**Decision:** incident and alert messages have one format and one de-duplicating queue. Internet, MQTT and LoRa are interchangeable carriers.

**Why:** the same closure may arrive twice by different paths, and devices may be offline when it is reported.

**Cost:** message content must fit the smallest carrier, about 26 bytes for a LoRa incident.

## 9. The open version comes first and is the default

**Decision:** build and test with MapLibre, Valhalla and OpenStreetMap first. The Google version is a setting, not the starting point.

**Why:** the project needs spoken directions, forced detours around closures, and route data that can be stored and studied. Google's terms or API rule out all three. The open version also runs without a key or a bank card.

**Cost:** no live traffic. Times use typical road speeds, and satellite photos are coarse.

## 10. The database runs inside the server for now

**Decision:** use PGlite, which is PostgreSQL in the server process, with the same migration file that Supabase would run.

**Why:** the app starts with one command and no account, and the access rules are still enforced by the database.

**Cost:** one computer and one running copy at a time. Moving to Supabase needs a connection change and real sign-in.

## 11. Roles without sign-in, on one computer only

*Replaced in part by decision 14: there is no dispatcher role any more.*

**Decision:** the person picks driver or dispatcher in Settings. The server accepts connections from the same computer only.

**Why:** it makes the whole report, verify and detour sequence testable now, without a half-finished login.

**Cost:** anyone at the computer can be a dispatcher. Sign-in must come before any shared or hosted use.

## 12. Simulated data is a separate mode

**Decision:** simulated drives and reports exist only in practice mode, carry a permanent label in the database, and never appear among real ones.

**Why:** the full trip can be tested and demonstrated without pretending that anything simulated is real.

**Cost:** every screen that shows incidents or vehicles has to respect the mode.

## 13. Fixed commands before the language model

**Decision:** typed and spoken requests go through fixed rules first. A language model, if set up, gets only what the rules do not understand. If an action fails, or the model states a number the app did not give it, the app shows its own text instead.

**Why:** the commands a driver needs keep working when the model is slow, wrong or offline.

**Cost:** the rules must be extended by hand when people phrase common requests in new ways.

## 14. A roadblock report takes effect at once

**Decision:** there is no confirmation by a dispatcher. A reported roadblock closes the road for routing immediately, and the app offers ways around it. The report still shows that it is unverified.

**Why:** this is a project with one person at the screen, and the wait got in the way.

**Cost:** a wrong report diverts traffic until someone removes it. A real service needs a check, and the database keeps the fields for it.

## 15. Open-source models on this computer

**Decision:** Qwen3.5 4B understands free sentences and Qwen3-ASR 1.7B turns speech into text. Both run through llama.cpp as separate processes next to the server. Another service can still be set in `.env`.

**Why:** no key, no cost per request, no audio sent to others, and it works in browsers that have no speech recognition. Browser speech recognition was also the reason why voice input failed.

**Cost:** a 5 GB download, and several GB of memory while running. Slow without a usable graphics chip.

## 16. Speech is recognised twice when needed

**Decision:** the first pass runs without hints. Names from the map that sound like what was heard are then given as hints for a second pass.

**Why:** a general model does not know names such as Sabbavaram. Giving it a list of names from the start made it hear names that nobody said.

**Cost:** a little more waiting after a sentence with place names.

## 17. Stops are part of the trip

**Decision:** a trip has an ordered list of stops, which can be set by voice, text or hand, also while driving. A named area such as a suburb counts as passed on the way through. An exact place has to be reached.

**Why:** "through Gajuwaka" means the town, not its centre point.

**Cost:** the free routing service returns few alternatives for trips with stops, so the app asks for more by leaving out parts of the first route.

## 18. How a way around a block is found

**Decision:** a report is moved onto its road, and a small area around that point is closed. Candidates are tried in this order: from here in the direction of travel, from here turning round, and from the last junction behind the vehicle. Every part comes from the routing service.

**Why:** the service closes a whole stretch of road between two junctions. A vehicle already on that stretch has no route at all unless it first goes back. A larger area closed side streets too and hid good detours.

**Cost:** up to about ten seconds at one request a second. Past the last turning on a one-way road, the app says that it found no way. Closed areas are squares, at most 20, because the service accepts 100 corner points in total.

## 19. 3D without another library

**Decision:** MapLibre draws hills and buildings. Vehicles, barriers and the destination beam are a small drawing layer of our own, about 500 lines, with shapes defined in code. Raised roads came later, see 22.

**Why:** a full 3D library would add several hundred kilobytes for a few simple objects. Vehicles are drawn at a steady size on the screen, because a real-size ambulance is too small to see.

**Cost:** new objects have to be built from simple shapes in code. The Google version has tilt and buildings but not these objects.

## 20. The database recovers from a damaged file

**Decision:** the server keeps a copy of the database and uses it if the files are damaged, for example after the computer loses power. The damaged files are kept.

**Why:** this happened once during development.

**Cost:** changes since the last copy may be lost.

## 21. Listening on more than one microphone

**Decision:** the first recording opens all microphones that are safe to open, and the one that hears the voice best is used and remembered. Later, the others are tried only if the remembered one hears nothing for 1.5 seconds. Wireless headsets and inputs that carry the computer's own sound are used only if they are the standard one or chosen by hand.

**Why:** on the test computer the standard microphone was a headset input with nothing behind it. It delivered a flat, near-silent signal, so voice input failed although the built-in microphone worked.

**Cost:** for a moment, several microphones are in use. Their sound is compared and discarded, and only the chosen one is recognised.

## 22. Roads at their own level

**Decision:** flyovers, bridges and ramps are raised in 3D. Their heights are computed in a background thread from the map tiles that are on the screen anyway: which road is a bridge, its level, and what it crosses. The route, the vehicle and the directions use the same heights.

**Why:** on a flat map, a route over a flyover and one below it look the same. That is the one place where a driver must not be in doubt. OpenStreetMap rarely has heights in metres, but it has levels almost everywhere.

**Cost:** heights are plausible, not measured: at least 6.5 m above a road and 7.5 m above a railway, with ramps of a sensible slope. They are drawn taller than that from further away, so that they can be seen. A deck above the route is see-through, because it would hide the vehicle.

## 23. Nothing moves by itself

**Decision:** vehicles and markers are still models. The map is drawn only when the camera, the vehicle or the data changes, and movements of less than half a metre are ignored.

**Why:** flashing lights kept the graphics chip busy all the time and told the driver nothing.

**Cost:** none worth naming.

## 24. One list of vehicles, one list of places

**Decision:** five vehicles and twelve kinds of nearby places are each one list in `packages/core`. Buttons, spoken phrases, the language model's actions, search tags and routing settings all come from it.

**Why:** a new kind is then one entry, not changes in seven files.

**Cost:** the routing service has no settings for emergency vehicles. An ambulance and a police truck are routed like cars of their size, and a fire truck like a truck. On one trip of 11 km that we compared, all five got nearly the same time.

## 25. Speed limits say where they come from

**Decision:** each road gets its limit from the first source that has one: an order of the local police, kept as a data file, then OpenStreetMap. Where neither has one, the app shows the legal maximum for that vehicle and kind of road, with a grey sign instead of a red one. On streets that a police order does not name, a lower limit in OpenStreetMap wins.

**Why:** OpenStreetMap has limits for few Indian roads, about a fifth of the main ones around NAD and none around Gajuwaka, and some are older than the order of December 2026. Guessing a limit would be worse than saying that none is recorded.

**How:** the server reads the roads and their limits from the routing service, one map tile at a time, adds the police order, and keeps the result for 30 days. These requests wait until no route is being worked out, because the public server allows one request a second.

**Cost:** the order is known from a newspaper. Its stretches were traced on the map by hand. The app makes no exception for emergency vehicles, because we found no rule that gives a number.

## 26. Places look like road signs

**Decision:** places are drawn from the map tiles that are loaded anyway, with blue signs for services and brown ones for sights. What a driver looks for appears first, and the rest when zoomed in. While driving, limits are drawn on main roads only.

**Why:** the map data holds over 4,600 places in six tiles of the city, about 2 km wide each. Showing them all would hide the roads.

**Cost:** names and kinds are as good as OpenStreetMap. A courier counts as a post office there.

## 27. The online version stores nothing

**Decision:** on a web host, the same server code runs as one function without a database. Roadblocks and other reports stay in the browser and are sent along with each request for a route. Trips and positions are not recorded.

**Why:** GPS on a phone needs HTTPS, so a real drive needs an online version. Without sign-in, anyone can open it. If it stored reports, a stranger could close roads for a driver, and recorded trips would show where someone has been.

**How:** [hosted.ts](../apps/server/src/hosted.ts) starts the shared parts of the server without [local.ts](../apps/server/src/local.ts), which holds everything that needs the database. The app asks which of the two it talks to. `npm run build:hosted` writes Vercel's Build Output format.

**Cost:** reports are not shared between phones. A language model is not connected, because a key behind an open address would be used up by others. Both need sign-in first.

## 28. Rides are recorded on the phone and explained later

**Decision:** the phone stores every position as measured. What was traffic and what was a signal is worked out afterwards from those positions and the roads of OpenStreetMap, and can be worked out again.

**Why:** the rule is a first guess. If only its result were stored, every early ride would be lost to the first change.

**How:** [rides.ts](../packages/core/src/rides.ts) holds all rules and knows nothing about phones. [matching.ts](../apps/server/src/matching.ts) asks Valhalla for the roads under a ride. The app sends finished rides to Supabase directly, where row level security gives each account only its own. This replaces "trips are not recorded" in decision 27, but the web server itself still stores nothing.

**Cost:** the positions of a ride pass through the public Valhalla server, as those of every route already do. Few signals are on the map, about 75 around the city, so a crossing with a proper road counts as one too. A jam that ends at such a crossing within three minutes is then taken for a signal. Riders can therefore say what it really was. Their answers are kept next to the rule's, never in place of them, so that the rule can be judged.

## 29. The Android app is the web app in a native shell

**Decision:** Capacitor shows the same pages, and a small native part records while they are closed.

**Why:** the raised roads are drawn with code made for a browser and would have to be written again for another kind of app.

**How:** the phone's motion sensors start a visible recording service, which writes positions to a file. The app reads that file when it is opened and finds the rides in it with the same code as in a browser.

**Cost:** a ride reaches the database only when EVRO is opened after it. It is safe on the phone until then.
