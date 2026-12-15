import { useEffect, useRef, useState, type FormEvent } from 'react';
import { SendHorizontal, Undo2 } from 'lucide-react';
import { ask } from '../services/assistant.ts';
import { useApp } from '../state.ts';
import { MicButton } from './common.tsx';
import { NearbyList } from './Nearby.tsx';

const EXAMPLES = ['Take me to the beach, but go through Sabbavaram and then Gajuwaka', 'I changed my mind, take the other route', 'There is a roadblock ahead', 'Where is the nearest police station?', 'Switch to the bike'];

export function AssistantPanel() {
  const chat = useApp((s) => s.chat);
  const thinking = useApp((s) => s.thinking);
  const model = useApp((s) => s.config?.ai.assistant ?? 'off');
  const hosted = useApp((s) => s.config?.hosted === true);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
    // A long answer is read from its first line.
    const last = end.current?.previousElementSibling;
    if (last && last.clientHeight > (last.parentElement?.clientHeight ?? Infinity) - 60) last.scrollIntoView({ block: 'start' });
  }, [chat.length, thinking]);

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || thinking) return;
    void ask(text);
    setText('');
  };

  return (
    <section className="assistant" aria-label="Assistant">
      <div className="chat" role="log" aria-live="polite">
        {chat.length === 0 && (
          <div className="chat-start">
            <p>Ask by typing, or press the microphone and speak.</p>
            <ul>{EXAMPLES.map((x) => <li key={x}><button type="button" onClick={() => void ask(x)}>{x}</button></li>)}</ul>
            {model !== 'ready' && <p className="note">{model === 'starting' ? 'The language model is starting. Simple commands already work.' : hosted ? 'The online version understands set phrases like these. Free conversation works in the version on your computer.' : 'Simple commands work. To speak freely, run "npm run setup-ai" once and restart EVRO.'}</p>}
          </div>
        )}
        {chat.map((m) => (
          <div key={m.id} className={`bubble is-${m.from}`}>
            <p>{m.text}</p>
            {m.choices && (
              <ol className="choices">
                {m.choices.slice(0, 5).map((c, i) => <li key={c.id}><button type="button" onClick={() => void ask(String(i + 1))}><b>{i + 1}</b><span><strong>{c.name}</strong><small>{c.detail}</small></span></button></li>)}
              </ol>
            )}
            {m.nearby && <NearbyList {...m.nearby} />}
            {m.canUndo && m.id === chat.at(-1)?.id && <button type="button" className="text-button" onClick={() => void ask('undo')}><Undo2 size={17} />Undo</button>}
          </div>
        ))}
        {thinking && <div className="bubble is-app"><span className="dots" role="status" aria-label="Working on it"><i /><i /><i /></span></div>}
        <div ref={end} />
      </div>
      <form className="ask" onSubmit={send}>
        <input type="text" aria-label="Message" placeholder="Type a command or question" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="icon-button" aria-label="Send" title="Send" disabled={!text.trim() || thinking}><SendHorizontal size={20} /></button>
        <MicButton />
      </form>
    </section>
  );
}
