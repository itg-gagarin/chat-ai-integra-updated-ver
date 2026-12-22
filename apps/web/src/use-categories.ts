import { useQuery } from '@tanstack/react-query';
import { BUILT_IN_CATEGORIES, type Category } from './categories';
import { api } from './lib';

/**
 * Every category there is, in the policy's order: live, archived, and those only a draft has.
 * The same query key everywhere, so one publish refreshes every screen.
 */
export function useCategories(): readonly Category[] {
  const query = useQuery({
    queryKey: ['categories'],
    queryFn: () => api<{ data: Category[] }>('/categories'),
    staleTime: 5 * 60_000,
  });
  return query.data?.data ?? BUILT_IN_CATEGORIES;
}
