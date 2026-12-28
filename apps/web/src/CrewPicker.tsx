import { useI18n } from './i18n';
import { Icon } from './icons';
import type { Crew } from './team';

/** One driver (his hours count) or a team of two (the truck keeps rolling). */
export function CrewPicker({ value, onChange }: { value: Crew; onChange: (c: Crew) => void }) {
  const { t } = useI18n();
  return (
    <div className="segmented crewPick" role="radiogroup" aria-label={t.crewTitle}>
      {(['solo', 'team'] as Crew[]).map((c) => (
        <button key={c} type="button" role="radio" aria-checked={c === value} className={c === value ? 'on' : ''} onClick={() => onChange(c)}>
          <Icon name={c === 'solo' ? 'wheel' : 'team'} />{c === 'solo' ? t.crewSolo : t.crewTeam}
        </button>
      ))}
    </div>
  );
}
