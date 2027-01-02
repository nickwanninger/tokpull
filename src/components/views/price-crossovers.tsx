import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ModelIcon } from "@/components/provider-icon";
import { Empty, Panel } from "@/components/dashboard/panel";
import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { workloadRate, type Mix, type Rates } from "@/lib/api-prices";
import { money, percent } from "@/lib/format";
import { providerForModel, providerVariantColor, type ProviderId } from "@/lib/providers";

export function PriceCrossovers({ models, mix, onMix, usageMix, onRemove }: {
  models: { id: string; rates: Rates }[];
  mix: Mix;
  onMix: (mix: Mix) => void;
  usageMix?: Mix;
  onRemove: (id: string) => void;
}) {
  const providerCounts = new Map<ProviderId, number>();
  const series = models.map((model, index) => {
    const provider = providerForModel(model.id);
    let color = `var(--series-${index + 1})`;
    if (provider) {
      const count = providerCounts.get(provider.id) ?? 0;
      providerCounts.set(provider.id, count + 1);
      color = providerVariantColor(provider, count);
    }
    return { ...model, key: `price${index}`, color };
  });
  const config = Object.fromEntries(series.map(({ key, id, color }) => [key, { label: id, color }]));
  const shares = [...new Set([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, mix.output])].sort((a, b) => a - b);
  const rows: Record<string, number | null>[] = shares.map((output) => ({
    output,
    ...Object.fromEntries(series.map(({ key, rates }) => [key, workloadRate(rates, { ...mix, output })])),
  }));
  const pointCounts = series.map(({ key }) => rows.filter((row) => row[key] !== null).length);
  const sliders = [
    { key: "output", label: "Output share", max: 100 },
    { key: "read", label: "Cache read share of input", max: 100 - mix.write },
    { key: "write", label: "Cache write share of input", max: 100 - mix.read },
  ] as const;

  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button size="sm" variant="outline" className="text-xs">Compare models</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content aria-describedby={undefined} className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(48rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-none rounded-xl border bg-background shadow-xl">
          <Panel title={<Dialog.Title asChild><span>Compare models</span></Dialog.Title>} note="USD per 1M tokens" actions={
            <>
              <Button size="sm" variant="outline" className="text-xs" disabled={!usageMix} onClick={() => usageMix && onMix(usageMix)}>
                Use my token mix
              </Button>
              <Dialog.Close asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Close comparison"><X /></Button>
              </Dialog.Close>
            </>
          }>
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-3">
              {sliders.map(({ key, label, max }) => (
                <label key={key} className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                  <span className="flex justify-between gap-2"><span>{label}</span><span className="tabular text-foreground">{percent(mix[key], 1)}</span></span>
                  <input type="range" value={mix[key]} min={0} max={max} step="any" onChange={(event) => onMix({ ...mix, [key]: event.currentTarget.valueAsNumber })} className="w-full accent-primary" />
                </label>
              ))}
            </div>
            {pointCounts.some((count) => count > 0) ? (
              <ChartContainer config={config} className="mt-3 h-60 w-full aspect-auto">
                <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 21, left: 6 }}>
                  <CartesianGrid vertical={false} stroke="var(--grid)" />
                  <XAxis type="number" dataKey="output" domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} tickFormatter={(value) => percent(value, 0)} tickLine={false} label={{ value: "Output share", position: "insideBottom", offset: -12, fill: "var(--muted-foreground)" }} />
                  <YAxis width={67} tickFormatter={money} tickLine={false} axisLine={false} />
                  <ReferenceLine x={mix.output} stroke="var(--muted-foreground)" strokeDasharray="3 4" />
                  <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => `${percent(Number(payload[0]?.payload?.output), 1)} output`} formatter={(value, name) => (
                    <div className="flex w-full justify-between gap-3"><span>{config[String(name)]?.label ?? name}</span><span className="tabular font-mono">{money(Number(value))}</span></div>
                  )} />} />
                  {series.map(({ id, key, color }, index) => (
                    <Line key={key} dataKey={key} name={key} aria-label={id} type="linear" stroke={color} strokeWidth={2} dot={pointCounts[index] === 1} isAnimationActive={false} />
                  ))}
                </LineChart>
              </ChartContainer>
            ) : (
              <Empty label={models.length ? "The selected models have no rates for this mix" : "Pin models from the rate map to compare them"} />
            )}
            {series.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {series.map(({ id, key, color, rates }) => {
                  const cost = workloadRate(rates, mix);
                  return (
                    <Button key={key} variant="outline" size="xs" title={id} aria-label={`Unpin ${id}`} onClick={() => onRemove(id)} className="max-w-full">
                      <ModelIcon model={id} color={color} tint className="size-3.5" />
                      <span className="truncate">{id}</span>
                      <span className="tabular text-muted-foreground">{cost === null ? "—" : money(cost)}</span>
                      <X />
                    </Button>
                  );
                })}
              </div>
            )}
          </Panel>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
