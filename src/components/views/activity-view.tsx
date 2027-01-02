import type { Dataset, Filters } from "@/lib/aggregate";
import type { Update } from "@/lib/state";
import { HarnessActivity } from "@/components/dashboard/harness-activity";
import { WeeklyActivity } from "@/components/dashboard/weekly-activity";
import { WeeklyModelMix } from "@/components/dashboard/weekly-model-mix";

export function ActivityView({ ds, filters: f, update }: { ds: Dataset; filters: Filters; update: Update }) {
  return (
    <>
      <HarnessActivity ds={ds} filters={f} update={update} />
      <WeeklyActivity ds={ds} filters={f} />
      <WeeklyModelMix ds={ds} filters={f} />
    </>
  );
}
