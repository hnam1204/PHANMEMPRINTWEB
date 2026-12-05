import { useEffect, useState } from "react";
import { remainingLabel } from "../types";

const listeners = new Set<() => void>();
let ticker: number | null = null;

function subscribeSecondTick(listener: () => void): () => void {
  listeners.add(listener);
  if (ticker === null) {
    ticker = window.setInterval(() => {
      for (const callback of listeners) callback();
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && ticker !== null) {
      window.clearInterval(ticker);
      ticker = null;
    }
  };
}

export function Countdown({ expiresAt }: { expiresAt: number }) {
  const [label, setLabel] = useState(() => remainingLabel(expiresAt));
  useEffect(() => {
    setLabel(remainingLabel(expiresAt));
    return subscribeSecondTick(() => setLabel(remainingLabel(expiresAt)));
  }, [expiresAt]);
  return <time aria-label="Thời gian còn lại của tệp">Còn {label} phút</time>;
}
