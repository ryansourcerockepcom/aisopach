// The page a signing link opens: read the document, then sign it or say no. No account, and nothing else of the
// company's is on it.

import { useEffect, useState } from "react";
import { holderCall, type SignView } from "../../corestake/server.ts";
import { printPage } from "../../exportgate.ts";
import { Disclaimer, PrintDisclaimer } from "../Disclaimer.tsx";
import { CorestakeMark } from "./Mark.tsx";
import { PaperView, SignBox } from "./Signing.tsx";
import { PRODUCT } from "./ui.tsx";

const TOKEN = /^#?([0-9a-f]{64})$/;
export const isSignPath = (l: Pick<Location, "pathname">) => l.pathname.replace(/\/$/, "") === "/sign";
const when = (s: number) => new Date(s * 1000).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });

export function SignSite() {
  const token = TOKEN.exec(location.hash)?.[1] ?? "";
  const [v, setV] = useState<SignView | null>(null);
  const [why, setWhy] = useState(token ? "" : "This address is missing its key. Open the link in the email again, or copy all of it.");
  const [busy, setBusy] = useState(false);
  const [no, setNo] = useState(false);
  const [reason, setReason] = useState("");
  useEffect(() => {
    document.title = "Sign a document";
    // The link is a key, so it should not travel on in a referrer or a search engine's index.
    for (const [name, content] of [["referrer", "no-referrer"], ["robots", "noindex"]] as const) {
      const m = document.createElement("meta");
      m.name = name;
      m.content = content;
      document.head.append(m);
    }
    if (token) holderCall<SignView>(token, { do: "paper" }).then(setV, (e: Error) => setWhy(e.message));
  }, [token]);
  const act = async (a: Record<string, unknown>) => {
    setBusy(true);
    setWhy("");
    try {
      setV(await holderCall<SignView>(token, a));
      setNo(false);
    } catch (e) {
      setWhy(e instanceof Error ? e.message : "That did not work. Try again.");
    }
    setBusy(false);
  };
  return (
    <div className="shell lrshell">
      <header className="top">
        <div className="brand">
          <CorestakeMark size={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
          <span className="product">{PRODUCT}</span>
        </div>
      </header>
      <main id="content" className="page lr lrholder">
        {!v ? (
          <div className="panel lrwait">
            <p role={why ? "alert" : undefined}>{why || "Opening the document…"}</p>
          </div>
        ) : (
          <div className="lrhp lrsignpage">
            <p className="lrdim">{v.company} asks you to sign</p>
            <h1>{v.title}</h1>
            <PaperView text={v.text} />
            <section className="panel lrcard">
              {v.signed ? (
                <>
                  <h2>Signed</h2>
                  <p className="lrok">
                    You signed as {v.signedAs} on {when(v.signed)}. {v.company} has your signature.
                  </p>
                  <button type="button" onClick={printPage}>
                    Print or save a copy
                  </button>
                </>
              ) : v.declined && !no ? (
                <>
                  <h2>You declined to sign</h2>
                  <p>{v.company} has been told. You can still change your mind and sign below.</p>
                </>
              ) : null}
              {!v.signed && !no && (
                <>
                  <h2>Sign here</h2>
                  <p className="lrdim">
                    For {v.name}
                    {v.role && `, ${v.role}`}. If that is not you, close this page and tell {v.replyTo}.
                  </p>
                  <SignBox name={v.name} busy={busy} why={why} onSign={(s) => void act({ do: "sign", ...s, agree: true, seal: v.seal })} />
                  <p className="lrdim">You may ask for a paper copy, or to sign on paper, by writing to {v.replyTo}.</p>
                  {!v.declined && (
                    <button type="button" className="lrlink" onClick={() => setNo(true)}>
                      I do not want to sign
                    </button>
                  )}
                </>
              )}
              {no && !v.signed && (
                <>
                  <h2>Tell {v.company} why, if you like</h2>
                  <textarea rows={3} aria-label="Why you are not signing" value={reason} onChange={(e) => setReason(e.target.value)} />
                  <div className="lracts">
                    <button type="button" className="danger" disabled={busy} onClick={() => void act({ do: "decline", why: reason })}>
                      Decline to sign
                    </button>
                    <button type="button" onClick={() => setNo(false)}>
                      Go back
                    </button>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
        <Disclaimer />
        <PrintDisclaimer />
      </main>
    </div>
  );
}
