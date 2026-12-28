import { useEffect, useState } from "react";
import type { PriceCatalog } from "@/lib/api-prices";
import { isNative, native, type Config } from "@/lib/native";

export function usePriceCatalog(usageModels?: string[], pricing?: Config["pricing"]) {
  const [catalog, setCatalog] = useState<PriceCatalog>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!isNative || !pricing) return;
    let alive = true;
    native.apiPrices(usageModels ?? []).then((next) => {
      if (!alive) return;
      setCatalog(next);
      setError("");
    }, (error) => {
      if (alive) setError(String(error));
    });
    return () => { alive = false; };
  }, [usageModels, pricing]);

  return { catalog, error };
}
