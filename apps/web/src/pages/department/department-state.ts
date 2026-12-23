import type { EditablePolicy } from '../rules-policy.types';
import { LANGUAGES } from '../rules-policy.types.ts';
import { withoutBlankLines } from '../rules/rules-state.ts';
import { t } from '../../i18n/t.ts';

/** What `GET /department-settings/:code` returns: the policy with every other department taken out. */
export type DepartmentSettings = { code: string; policy: EditablePolicy; owns_misconduct: boolean; revision: string };

/** Only the department's own part travels: the shared texts come back empty and must not be sent. */
export function departmentSlice({ code, policy, owns_misconduct }: Pick<DepartmentSettings, 'code' | 'policy' | 'owns_misconduct'>) {
  const { sales_intake: intake } = policy;
  const checklist = intake?.checklists[code];
  return withoutBlankLines({
    categories: { definitions: { [code]: policy.categories.definitions[code] } },
    routing: { behaviour: { [code]: policy.routing.behaviour[code] } },
    response_policy: {
      categories: { [code]: policy.response_policy.categories[code] },
      ...(owns_misconduct && { misconduct_report: policy.response_policy.misconduct_report }),
    },
    ...(code === 'SALES' && intake
      ? { sales_intake: { enabled: intake.enabled, messages: intake.messages, fields: intake.fields } }
      : checklist ? { sales_intake: { checklists: { [code]: checklist } } } : {}),
  });
}

/** What keeps the page from being saved, in words, or null. The cards mark the fields themselves. */
export function departmentProblem({ code, policy }: Pick<DepartmentSettings, 'code' | 'policy'>): string | null {
  if (!policy.categories.definitions[code]?.summary.trim()) return t('The description is empty.');
  const checklist = policy.sales_intake?.checklists[code];
  const bad = checklist?.fields.findIndex((field) => !field.label.trim() || LANGUAGES.some((language) => !field.questions[language].trim())) ?? -1;
  if (bad >= 0) return t('Question {0} needs a name and a text in every language.', bad + 1);
  return checklist?.enabled && !checklist.fields.length ? t('Add a question, or switch the questions off.') : null;
}
