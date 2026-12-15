import { asOneTrip, goesToNearest, interpret, isGrounded, isInvolved, ordinalIn, parseCommand, saysItIsGone, wantsToGo, type Command, type PlaceSuggestion } from '@evro/core';
import { get, newId, set, type ChatMessage } from '../state.ts';
import { api, ApiError } from './api.ts';
import { answerConfirmation, choosePlace, describeSituation, run, type Choosing, type Result } from './commands.ts';
import { declineSuggestion } from './navigation.ts';
import { handleHeard, speak } from './voice.ts';

/**
 * Text and voice requests. Fixed rules are tried first because they are instant
 * and work offline. A language model, if one is connected, handles the rest.
 */

type LlmMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: { id: string; name: string; input: unknown }[] }
  | { role: 'tool'; toolCallId: string; content: string };

const history: LlmMessage[] = [];
/** Places offered in the last answer, so "the second one" works. */
let offered: { which: Choosing; places: PlaceSuggestion[] } | null = null;
const MAX_STEPS = 5;
/** Commands that only find something out. The model may need the answer for its next step. */
const LOOKUPS = new Set(['searchLocation', 'findNearby', 'listIncidents', 'compareRoutes', 'getRouteInformation', 'getTrafficInformation', 'getCurrentLocation']);

const add = (from: ChatMessage['from'], text: string, extra: Partial<ChatMessage> = {}) =>
  set((s) => ({ chat: [...s.chat.slice(-60), { id: newId(), from, text, ...extra }] }));

function reply(result: Result, voice: boolean): void {
  add('app', result.text, { choices: result.choices, nearby: result.nearby, canUndo: result.canUndo });
  if (result.choices) offered = { which: result.choosing ?? 'destination', places: result.choices };
  else if (result.nearby) offered = { which: 'destination', places: result.nearby.places };
  if (!voice) return;
  // While driving, keep it to the first two sentences.
  const text = get().nav ? result.text.split(/(?<=[.?!])\s+/).slice(0, 2).join(' ') : result.text;
  // A question is waiting, so listen for the answer without another press.
  const answer = get().confirm !== null || result.choices !== undefined;
  if (result.sources.includes('google')) speak('Done. The details are on the screen.', ['app'], 'en-IN', { answer });
  else speak(text, result.sources, 'en-IN', { answer });
}

export async function ask(text: string, options: { voice?: boolean } = {}): Promise<void> {
  const voice = options.voice ?? false;
  const said = text.trim();
  if (!said || get().thinking) return;
  add('user', said);
  set({ thinking: true });
  try {
    await answer(said, voice);
  } catch (error) {
    reply({ ok: false, text: error instanceof Error ? error.message : 'That did not work. Try again.', sources: ['app'] }, voice);
  } finally {
    set({ thinking: false });
  }
}

async function answer(said: string, voice: boolean): Promise<void> {
  // A reply to a list of places: "2", "the second one".
  const pick = offered && said.split(/\s+/).length <= 4 && !/route|alternative/i.test(said) ? ordinalIn(said) : null;
  const place = pick ? offered!.places[pick - 1] : undefined;
  if (place) {
    const which = offered!.which;
    offered = null;
    return reply(await choosePlace(which, place), voice);
  }

  const suggestion = get().nav?.suggestion ?? null;
  const llm = get().config?.ai.assistant === 'ready';
  // "The second one", when routes are being offered.
  const numbered = suggestion?.options.length && said.split(/\s+/).length <= 5 ? ordinalIn(said) : null;
  const intent = numbered ? { kind: 'command' as const, command: { name: 'selectRoute' as const, input: { option: numbered } } }
    : interpret(said, { awaitingConfirmation: get().confirm !== null || suggestion !== null, lastMentionedRoute: get().lastMentionedRoute });
  switch (intent.kind) {
    case 'confirm':
    case 'cancel': {
      const yes = intent.kind === 'confirm';
      if (get().confirm) return reply(await answerConfirmation(yes), voice);
      if (yes) return reply(await run({ name: 'selectRoute', input: { option: suggestion?.options.length ? 1 : 'next' } }), voice);
      declineSuggestion();
      return reply({ ok: true, text: 'Keeping the current route.', sources: ['app'] }, voice);
    }
    case 'command': {
      // Longer wishes often hold more than one request, so the model reads those first.
      if (llm && isInvolved(said) && await converse(said, voice, true)) return;
      offered = null;
      const result = await run(intent.command);
      remember(said, intent.command, result);
      return reply(result, voice);
    }
    case 'ask': return reply({ ok: true, text: intent.text, sources: ['app'] }, voice);
    case 'unknown': break;
  }

  if (!llm) {
    return reply({ ok: false, sources: ['app'], text: `I did not understand that. Try "take me to the beach through Gajuwaka", "take the other route" or "there is a roadblock ahead". ${get().config?.hosted ? 'The online version understands set phrases only.' : 'Free conversation needs the language model. Run "npm run setup-ai" once to add it.'}` }, voice);
  }
  await converse(said, voice, false);
}

/** Written down the way the model works, as a tool call. A model that reads only words starts to answer with words. */
function remember(said: string, { name, input }: Command, result: Result): void {
  const id = `rule-${newId()}`;
  history.push(
    { role: 'user', content: said },
    { role: 'assistant', content: '', toolCalls: [{ id, name, input }] },
    { role: 'tool', toolCallId: id, content: JSON.stringify({ ok: result.ok, result: result.text }) },
    { role: 'assistant', content: result.text, toolCalls: [] },
  );
}

/** Returns false if the model could not be used and `quiet` is set, so fixed rules can take over. */
async function converse(said: string, voice: boolean, quiet: boolean): Promise<boolean> {
  history.push({ role: 'user', content: said });
  const results: Result[] = [];
  const facts = [describeSituation(), said];
  for (let step = 0; step < MAX_STEPS; step++) {
    let turn;
    try {
      turn = await api.assistant({ situation: describeSituation(), messages: trimmed() });
    } catch (error) {
      if (step === 0) history.pop();
      if (quiet && step === 0) return false;
      const message = error instanceof ApiError ? error.message : 'The assistant could not answer.';
      reply(results.at(-1) ?? { ok: false, text: `${message} Buttons and simple commands still work.`, sources: ['app'] }, voice);
      return true;
    }
    // Stops chosen earlier would be lost in a new trip, so it is only put together without them.
    if (get().via.length === 0) turn.toolCalls = asOneTrip(turn.toolCalls);
    history.push({ role: 'assistant', content: turn.text, toolCalls: turn.toolCalls });
    if (turn.toolCalls.length === 0) {
      const last = results.at(-1);
      const sources = results.flatMap((r) => r.sources);
      // The app's own words win if the action failed, or if the model mentions a
      // number it was never given. A model may otherwise claim success or invent facts.
      const text = last?.ok !== false && turn.text && isGrounded(turn.text, [...facts, ...results.map((r) => r.text)]) ? turn.text : results.map((r) => r.text).join(' ') || 'I do not have reliable information about that.';
      const shown = [...results].reverse().find((r) => r.choices || r.nearby);
      reply({ ok: true, text, sources: sources.length ? sources : [get().config?.profile === 'google' ? 'google' : 'app'], choices: shown?.choices, choosing: shown?.choosing, nearby: shown?.nearby, canUndo: results.some((r) => r.canUndo) }, voice);
      return true;
    }
    const before = results.length;
    for (const call of turn.toolCalls) {
      const command = parseCommand(call.name, call.input);
      // "Where is the nearest one?" must not change the trip.
      if (!('error' in command) && command.name === 'findNearby') command.input.goToNearest = goesToNearest(said) || (command.input.goToNearest === true && wantsToGo(said));
      const result: Result = 'error' in command ? { ok: false, text: 'The app cannot do that.', sources: ['app'] }
        : command.name === 'clearIncident' && !saysItIsGone(said) ? { ok: false, text: 'The report stays. Say "the roadblock is gone" to remove it.', sources: ['app'] }
        : await run(command);
      results.push(result);
      history.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify({ ok: result.ok, result: 'error' in command ? command.error : result.text, ...(result.choices && { places: result.choices.map((c) => `${c.name}, ${c.detail}`) }) }) });
      if (result.awaitingConfirmation) {
        // Unanswered tool calls are not allowed in the history, so answer the rest.
        for (const rest of turn.toolCalls.slice(turn.toolCalls.indexOf(call) + 1)) history.push({ role: 'tool', toolCallId: rest.id, content: '{"ok":false,"result":"Skipped. Waiting for the user to confirm."}' });
        reply(result, voice);
        return true;
      }
    }
    // The app already said what it did, so there is no need to wait for the model to repeat it.
    const fresh = results.slice(before);
    if (fresh.every((r) => r.ok) && turn.toolCalls.every((c) => !LOOKUPS.has(c.name))) {
      const shown = [...fresh].reverse().find((r) => r.choices || r.nearby);
      const text = fresh.map((r) => r.text).join(' ');
      history.push({ role: 'assistant', content: text, toolCalls: [] });
      reply({ ok: true, text, sources: fresh.flatMap((r) => r.sources), choices: shown?.choices, choosing: shown?.choosing, nearby: shown?.nearby, canUndo: fresh.some((r) => r.canUndo) }, voice);
      return true;
    }
  }
  reply(results.at(-1) ?? { ok: false, text: 'That took too many steps. Try a simpler request.', sources: ['app'] }, voice);
  return true;
}

/** Recent history, cut where a user message starts so tool calls stay paired. */
function trimmed(): LlmMessage[] {
  const recent = history.slice(-40);
  return recent.slice(Math.max(0, recent.findIndex((m) => m.role === 'user')));
}

handleHeard((text) => void ask(text, { voice: true }));
