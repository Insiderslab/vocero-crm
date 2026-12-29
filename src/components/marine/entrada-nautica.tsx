"use client";

import { useEffect, useRef, useState } from "react";
import { MarineApp } from "./marine-app";
import { AlianzaPublica } from "./socios-public";

// Resolve fragments before mounting the crew UI, which otherwise starts a session request.
export function EntradaNautica({ view }: { view: "crew" | "legacy" }) {
  const [invitation, setInvitation] = useState<string | null>();
  const resolved = useRef(false);
  useEffect(() => {
    function resolve() {
      const fragment = window.location.hash;
      if (view === "crew" && fragment.startsWith("#alianza=")) {
        window.history.replaceState(window.history.state, "", window.location.pathname);
        setInvitation(fragment.length <= 2048 ? fragment.slice("#alianza=".length) : "");
      } else {
        setInvitation(null);
      }
    }
    if (!resolved.current) {
      resolved.current = true;
      resolve();
    }
    window.addEventListener("hashchange", resolve);
    return () => window.removeEventListener("hashchange", resolve);
  }, [view]);
  if (invitation === undefined) return <main className="p-6" role="status">Abriendo La Bambola…</main>;
  if (invitation !== null) return <AlianzaPublica key={invitation} token={invitation} />;
  return <MarineApp view={view} />;
}
