import type { LucideIcon } from 'lucide-react';
import { Construction } from 'lucide-react';
import { Card, Empty } from '../components';

/** A reserved route: the shell shows its title, the page says what will live here. */
export function Placeholder({ title, description, icon: Icon = Construction }: { title: string; description: string; icon?: LucideIcon }) {
  return <div className="flex flex-col gap-4">
    <p className="m-0 text-body text-muted">{description}</p>
    <Card className="grid min-h-[420px] place-items-center p-8">
      <Empty icon={Icon} title="Not available yet"
        body={`${title} has a reserved place in the console. It will be added without changing how messages are classified, answered or routed.`}/>
    </Card>
  </div>;
}
