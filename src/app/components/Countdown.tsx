import { useEffect, useState } from "react";
import { remainingLabel } from "../types";

export function Countdown({ expiresAt }: { expiresAt: number }) {
  const [label, setLabel] = useState(() => remainingLabel(expiresAt));
  useEffect(() => {
    const timer = window.setInterval(() => setLabel(remainingLabel(expiresAt)), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  return <time aria-label="Thời gian còn lại của tệp">Còn {label} phút</time>;
}
