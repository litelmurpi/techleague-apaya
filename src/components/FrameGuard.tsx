"use client";

// The landing hero frames the dashboard. Inside any frame, only its own routes may render:
// "/" and "/login" would otherwise nest the landing (and its embed) inside itself.
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { DASAR_DEMO, DEMO } from "@/components/landing/tautan";

const inDemo = (path: string) => path === DASAR_DEMO || path.startsWith(`${DASAR_DEMO}/`);

/** Runs before hydration on a full page load inside a frame. */
export const FRAME_REDIRECT_SCRIPT =
  `if(window.self!==window.top&&!(location.pathname+"/").startsWith("${DASAR_DEMO}/"))location.replace("${DEMO}")`;

const subscribe = () => () => {};

export function FrameGuard({ children }: { children: ReactNode }) {
  const framed = useSyncExternalStore(subscribe, () => window.self !== window.top, () => false);
  const pathname = usePathname();
  const router = useRouter();
  const blocked = framed && !inDemo(pathname);
  // Client-side navigation keeps the demo's in-memory session; a reload would reset it.
  useEffect(() => {
    if (blocked) router.replace(DEMO);
  }, [blocked, router]);
  return blocked ? null : children;
}
