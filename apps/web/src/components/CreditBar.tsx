// One glanceable budget bar: "8/60 AI credits used" with a fill that
// turns amber under 20% left and red at zero. Used wherever a per-agent
// or project budget is shown (inspector, usage page).
import { creditsLabel } from '../labels';

export default function CreditBar({ used, budget, held }: {
  used: number; budget?: number | null; held?: number;
}) {
  if (budget == null) {
    return (
      <div className="dim">
        {used} {creditsLabel()} used — no budget set (uncapped)
        {held ? ` · ${held} held for running work` : ''}
      </div>
    );
  }
  const left = Math.max(0, budget - used);
  const pct = budget > 0 ? Math.min(100, Math.round((used / budget) * 100)) : 100;
  const tone = left <= 0 ? 'hot' : left <= budget * 0.2 ? 'warn' : '';
  return (
    <div>
      <div className="row-line">
        <b>{used}</b>/{budget} {creditsLabel()} used
        {held ? <span className="dim"> · {held} held</span> : null}
        <span className="grow" />
        <span className="dim">{left} left</span>
      </div>
      <div className="meter"><div className={`meter-fill ${tone}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}
