import { useCallback, useEffect, useState } from "react";
import { ChannelItemPrice, SalesChannel } from "../types";

type ChannelWithPrices = SalesChannel & { itemPrices?: ChannelItemPrice[] };

export function useChannels() {
  const [channels, setChannels] = useState<ChannelWithPrices[]>([]);
  const [loading, setLoading] = useState(true);
  const refreshChannels = useCallback((signal?: AbortSignal) => {
    fetch("/api/channels", { signal, cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject(new Error("Unable to load channels")))
      .then(data => { if (!signal?.aborted && Array.isArray(data)) setChannels(data); })
      .catch(error => { if (!signal?.aborted) console.error(error); })
      .finally(() => { if (!signal?.aborted) setLoading(false); });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    refreshChannels(controller.signal);
    return () => controller.abort();
  }, [refreshChannels]);
  return { channels, loading, refreshChannels };
}
