import { Icon } from '@/components/ui/Icon';
import type { GuideIdea } from '@/types/ai';

/** Blok panduan upcycle + catatan keamanan. */
export function GuideBlock({ title, ideas, safety }: { title?: string; ideas?: GuideIdea[]; safety?: string }) {
  return (
    <div className="guide">
      <h3>{title || ''}</h3>
      {(ideas || []).map((g, i) => (
        <div className="g-idea" key={i}>
          <b>{g.name}</b>
          <span className="fine">{g.meta}</span>
          <ol>{g.steps.map((s, j) => <li key={j}>{s}</li>)}</ol>
        </div>
      ))}
      {safety ? (
        <div className="warn-box">
          <Icon name="warn" />
          <span><b>Keamanan:</b> {safety}</span>
        </div>
      ) : null}
    </div>
  );
}
