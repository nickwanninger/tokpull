import { memo, useId, useMemo } from "react";
import { Swatch } from "@/components/dashboard/panel";
import { harnessColor } from "@/lib/colors";
import { PROVIDER_ICONS } from "@/lib/provider-icons";
import {
  harnessIconId,
  providerForCreator,
  providerForModel,
  PROVIDERS,
  type IconId,
  type Provider,
  type ProviderId,
} from "@/lib/providers";
import { cn } from "@/lib/utils";

/**
 * Scope internal SVG IDs (`id`, `url(#...)`, `href="#..."`) per instance so
 * gradients, masks, and filters do not collide when multiple icons render.
 */
function scopeSvgIds(svg: string, prefix: string): string {
  if (!svg.includes("id=")) return svg;
  const ids = new Set<string>();
  for (const match of svg.matchAll(/\bid="([^"]+)"/g)) ids.add(match[1]);
  if (!ids.size) return svg;
  let out = svg;
  for (const id of ids) {
    const scoped = `${prefix}-${id}`;
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out
      .replace(new RegExp(`\\bid="${escaped}"`, "g"), `id="${scoped}"`)
      .replace(new RegExp(`url\\(#${escaped}\\)`, "g"), `url(#${scoped})`)
      .replace(new RegExp(`(href|xlink:href)="#${escaped}"`, "g"), `$1="#${scoped}"`);
  }
  return out;
}

const TINTABLE_COLOR_ICONS = new Set<ProviderId>([
  "anthropic",
  "google",
  "gemma",
  "deepseek",
  "qwen",
  "alibaba",
  "zhipu",
  "minimax",
  "perplexity",
  "bedrock",
  "nvidia",
  "allenai",
  "baidu",
  "stepfun",
  "lg",
  "upstage",
  "databricks",
  "snowflake",
  "arcee",
  "inclusionai",
  "tii",
  "deepcogito",
  "essentialai",
  "baichuan",
  "internlm",
  "fireworks",
  "sambanova",
  "novita",
  "hyperbolic",
  "featherless",
  "venice",
  "fal",
  "anyscale",
]);

const SvgIcon = memo(function SvgIcon({
  icon,
  color,
  overrideFill,
  className,
}: {
  icon: IconId;
  color?: string;
  overrideFill?: boolean;
  className?: string;
}) {
  const reactId = useId();
  const prefix = reactId.replace(/[^a-zA-Z0-9_-]/g, "");
  const markup = useMemo(() => scopeSvgIds(PROVIDER_ICONS[icon], prefix), [icon, prefix]);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-full",
        overrideFill && "[&_path]:fill-current",
        className,
      )}
      style={color ? { color } : undefined}
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
});

function providerIconColor(provider: Provider): string | undefined {
  if (!provider.monochrome) return undefined;
  return provider.inkIcon ? undefined : provider.color;
}

/** Render the brand icon for a known provider ID. */
export function ProviderIcon({
  provider,
  color,
  overrideFill,
  className,
}: {
  provider: ProviderId;
  color?: string;
  overrideFill?: boolean;
  className?: string;
}) {
  const meta = PROVIDERS[provider];
  return (
    <SvgIcon
      icon={provider}
      color={color ?? providerIconColor(meta)}
      overrideFill={overrideFill}
      className={className}
    />
  );
}

function FallbackDot({ color, className }: { color: string; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex size-3.5 shrink-0 items-center justify-center", className)}>
      <Swatch color={color} className="size-2" />
    </span>
  );
}

/** Render the provider icon for a model ID, or a swatch if unrecognized. */
export function ModelIcon({
  model,
  color,
  tint = false,
  className,
  fallback = true,
}: {
  model?: string | null;
  color?: string;
  /** Tint the icon with `color` when it represents a specific chart series shade. */
  tint?: boolean;
  className?: string;
  fallback?: boolean;
}) {
  const provider = model ? providerForModel(model) : undefined;
  if (provider) {
    const isVariant = tint && !!color && color !== provider.color;
    const tintedColor = isVariant && (provider.monochrome || TINTABLE_COLOR_ICONS.has(provider.id)) ? color : undefined;
    const overrideFill = isVariant && !provider.monochrome && TINTABLE_COLOR_ICONS.has(provider.id);
    return (
      <ProviderIcon
        provider={provider.id}
        color={tintedColor}
        overrideFill={overrideFill}
        className={className}
      />
    );
  }
  if (!fallback) return null;
  return <FallbackDot color={color ?? "var(--series-other)"} className={className} />;
}

/** Render the provider icon for an Artificial Analysis creator name. */
export function CreatorIcon({
  creator,
  color,
  className,
}: {
  creator: string;
  color?: string;
  className?: string;
}) {
  const provider = providerForCreator(creator);
  if (provider) return <ProviderIcon provider={provider.id} className={className} />;
  return <FallbackDot color={color ?? "var(--series-other)"} className={className} />;
}

const HARNESS_MONOCHROME = new Set(["codex", "opencode", "hermes"]);

/** Render the icon for a tokpull harness, or a colored swatch if none exists. */
export function HarnessIcon({
  harness,
  color,
  className,
}: {
  harness: string;
  color?: string;
  className?: string;
}) {
  const icon = harnessIconId(harness);
  if (icon) {
    const tint = HARNESS_MONOCHROME.has(icon) ? (color ?? harnessColor(harness)) : undefined;
    return <SvgIcon icon={icon} color={tint} className={className} />;
  }
  return <FallbackDot color={color ?? harnessColor(harness)} className={className} />;
}
