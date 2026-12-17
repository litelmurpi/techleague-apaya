"use client"

import * as React from "react"

// The hero stage shows the real dashboard (src/app/dashboard) in a same-origin frame:
// its own document keeps dashboard styles apart from the landing page, and its
// demo session lives only in that frame's memory. FrameGuard keeps the frame on /dashboard.
export default function DashboardEmbed() {
  const frame = React.useRef<HTMLIFrameElement>(null)
  // Set on mount, so a page reload always starts at Ringkasan instead of a restored frame URL.
  React.useEffect(() => {
    if (frame.current) frame.current.src = "/dashboard"
  }, [])
  return (
    <div className="cnl-embed">
      <iframe
        ref={frame}
        className="cnl-embed-frame"
        title="Demo interaktif dashboard AI Headquarters, data contoh"
        // ponytail: sandbox keeps frame links from navigating the landing page; downloads stay for the poster PNG
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
      />
    </div>
  )
}
