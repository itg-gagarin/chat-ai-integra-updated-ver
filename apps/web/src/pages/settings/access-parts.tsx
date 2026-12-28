import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { CategoryPill, Toggle } from '../../components';
import { api, cn } from '../../lib';
import { teamsWithin, toggleDepartmentAccess, toggleTeam, type Access } from './admin-users';
import type { Destination, PicResponse } from './pic-types';
import { t } from '../../i18n/t.ts';

/** The PIC list, which also names the teams of every department. Shared with the PICs tab by its key. */
export const usePics = () => useQuery({ queryKey: ['pic'], queryFn: () => api<PicResponse>('/pic') });

/** One choice out of a short list of teams. */
export function TeamChip({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick(): void; children: React.ReactNode }) {
  return <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}
    className={cn('inline-flex min-h-7 items-center gap-1.5 rounded-pill border px-2.5 text-small transition-colors duration-fast focus-visible:shadow-focus focus-visible:outline-none max-lg:min-h-9',
      on ? 'border-transparent bg-tint-strong font-medium text-on-tint' : 'border-hairline bg-card text-ink', !disabled && !on && 'hover:bg-hover')}>
    {on && <Check size={13} aria-hidden="true"/>}{children}
  </button>;
}

/** What an account sees: a whole department by its code, or the teams it is limited to by their names. */
export function AccessPills({ access, desks }: { access: Access; desks: readonly Destination[] }) {
  return <span className="flex flex-wrap gap-1.5">{access.departments.flatMap((code) => {
    const teams = teamsWithin(access.teams, code);
    return teams.length ? teams.map((team) => <CategoryPill key={team} code={code} title={code}>{desks.find((desk) => desk.routing_key === team)?.label ?? team}</CategoryPill>)
      : [<CategoryPill key={code} code={code}/>];
  })}</span>;
}

/**
 * Departments with the teams inside them. A department switched on is all its teams, until some are
 * chosen. `whole`: the role sees whole departments, so the teams are only shown.
 */
export function AccessPicker({ offered, desks, value, whole, disabled, onChange }: {
  offered: readonly string[]; desks: readonly Destination[]; value: Access; whole: boolean; disabled?: boolean; onChange(next: Access): void;
}) {
  return <div className="flex flex-col rounded-md border border-hairline">
    {offered.map((code) => {
      const on = value.departments.includes(code);
      const own = desks.filter((desk) => desk.category === code && (desk.assignable || value.teams.includes(desk.routing_key)))
        .sort((left, right) => Number(right.kind === 'general') - Number(left.kind === 'general') || left.label.localeCompare(right.label));
      const keys = own.map((desk) => desk.routing_key);
      const chosen = on ? teamsWithin(value.teams, code) : [];
      return <div key={code} className="flex flex-col gap-2 border-b border-hairline px-3 py-2.5 last:border-b-0 sm:flex-row sm:gap-3">
        <span className="shrink-0 sm:w-44 sm:pt-1"><Toggle checked={on} disabled={disabled} label={<CategoryPill code={code}/>} onChange={(next) => onChange(toggleDepartmentAccess(offered, value, code, next))}/></span>
        <span role="group" aria-label={t('Teams of {0}', code)} className="flex min-w-0 flex-wrap items-center gap-1.5">
          {whole || own.length < 2 ? <span className="text-small text-muted sm:pt-1">{own.map((desk) => desk.label).join(', ')}</span>
            : <><TeamChip on={on && !chosen.length} disabled={disabled} onClick={() => onChange(toggleDepartmentAccess(offered, value, code, true))}>{t('All teams')}</TeamChip>
              {own.map((desk) => <TeamChip key={desk.routing_key} on={chosen.includes(desk.routing_key)} disabled={disabled}
                onClick={() => onChange(toggleTeam(offered, value, code, keys, desk.routing_key))}>{desk.label}</TeamChip>)}</>}
        </span>
      </div>;
    })}
  </div>;
}
