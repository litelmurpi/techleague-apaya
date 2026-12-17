"use client";

// The landing hero frames /dashboard. Inside any frame, only /dashboard routes may render:
// "/" and "/login" would otherwise nest the landing (and its embed) inside itself.
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";

/** Runs before hydration on a full page load inside a frame. */
export const FRAME_REDIRECT_SCRIPT =
  "if(window.self!==window.top&&!/^\\/dashboard(\\/|$)/.test(location.pathname))location.replace('/dashboard')";

const subscribe = () => () => {};

export function FrameGuard({ children }: { children: ReactNode }) {
  const framed = useSyncExternalStore(subscribe, () => window.self !== window.top, () => false);
  const pathname = usePathname();
  const router = useRouter();
  const blocked = framed && !/^\/dashboard(\/|$)/.test(pathname);
  // Client-side navigation keeps the demo's in-memory session; a reload would reset it.
  useEffect(() => {
    if (blocked) router.replace("/dashboard");
  }, [blocked, router]);
  return blocked ? null : children;
}
