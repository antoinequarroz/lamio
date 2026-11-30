"use client";

import { ArrowRight, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { Logo } from "@/components/logo";
import { Button, Field, inputClass } from "@/components/ui";
import { api, APP_NAME, safeNext } from "@/lib/utils";

export default function LoginPage() {
  /** No account yet: the first person to arrive creates theirs and becomes admin. */
  const [setup, setSetup] = useState<boolean | null>(null);
  /** The Compte Postmelo is plugged in: it is the way in, the Lamio password stays as a spare key. */
  const [compte, setCompte] = useState(false);
  const [spare, setSpare] = useState(false);
  const [next, setNext] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // With a time limit: a request that never answers must not leave the page empty.
    const params = new URLSearchParams(window.location.search);
    setNext(params.get("next") ?? "");
    setError(params.get("erreur") ?? "");
    api<{ needsSetup: boolean; compte?: boolean }>("/api/auth/status", { signal: AbortSignal.timeout(6000) }).then(
      (s) => {
        setCompte(!!s.compte);
        setSetup(s.needsSetup);
      },
      () => setSetup(false),
    );
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(setup ? "/api/auth/setup" : "/api/auth/login", { method: "POST", json: { name, email, password } });
      // Coming from a tool of the suite ("Se connecter avec Lamio"): go on with that sign-in.
      window.location.href = safeNext(new URLSearchParams(window.location.search).get("next"));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  // Until the server says whether an account exists: the logo, rather than an empty page.
  if (setup === null)
    return (
      <div className="flex min-h-dvh items-center justify-center p-4">
        <Logo className="size-9 animate-pulse" />
      </div>
    );

  if (compte && !spare)
    return (
      <Shell>
        <div className="rise w-full rounded-[24px] border border-line bg-surface/85 p-8 shadow-dialog backdrop-blur-xl max-sm:p-6">
          <Brand />
          <h1 className="mt-6 font-display text-[34px] leading-[1.05] tracking-[-0.015em]">Bon retour</h1>
          <p className="mt-2 text-[13.5px] leading-snug text-ink-3">Connecte-toi avec ton Compte Postmelo, le même pour tous tes outils.</p>
          {error && <Problem>{error}</Problem>}
          <Button variant="primary" className="group mt-7 h-11 w-full text-[14px]" onClick={() => (window.location.href = `/api/auth/compte/start${next ? `?next=${encodeURIComponent(next)}` : ""}`)}>
            Continuer avec mon Compte Postmelo
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
          {!setup && (
            <button type="button" onClick={() => (setSpare(true), setError(""))} className="mt-4 w-full text-center text-[12.5px] text-ink-3 underline-offset-2 hover:text-ink hover:underline">
              Utiliser mon mot de passe Lamio
            </button>
          )}
        </div>
      </Shell>
    );

  return (
    <Shell>
      <form onSubmit={submit} className="rise w-full rounded-[24px] border border-line bg-surface/85 p-8 shadow-dialog backdrop-blur-xl max-sm:p-6">
        <Brand />
        <h1 className="mt-6 font-display text-[34px] leading-[1.05] tracking-[-0.015em]">{setup ? "Bienvenue" : "Bon retour"}</h1>
        <p className="mt-2 text-[13.5px] leading-snug text-ink-3">{setup ? "Crée ton compte : ce sera celui de l'administrateur." : "Connecte-toi pour retrouver ton équipe."}</p>
        <div className="mt-7 flex flex-col gap-3.5">
          {setup && (
            <Field label="Ton nom">
              <input autoFocus autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Prénom Nom" maxLength={80} className={inputClass} />
            </Field>
          )}
          <Field label="E-mail">
            <input type="email" autoFocus={!setup} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="toi@exemple.ch" className={inputClass} />
          </Field>
          <Field label="Mot de passe" hint={setup ? "10 caractères au moins." : undefined}>
            <input type="password" autoComplete={setup ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••••" className={inputClass} />
          </Field>
        </div>
        {error && <Problem>{error}</Problem>}
        <Button variant="primary" className="mt-6 h-11 w-full text-[14px]" disabled={busy || !email || !password || (setup && (!name.trim() || password.length < 10))}>
          {busy ? "Un instant…" : setup ? "Créer mon compte" : "Se connecter"}
        </Button>
        {compte && (
          <button type="button" onClick={() => (setSpare(false), setError(""))} className="mt-4 w-full text-center text-[12.5px] text-ink-3 underline-offset-2 hover:text-ink hover:underline">
            Revenir au Compte Postmelo
          </button>
        )}
      </form>
    </Shell>
  );
}

/** The page around the card: the grain, a soft violet light behind, the suite named at the bottom. */
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden p-4">
      <div aria-hidden className="pointer-events-none absolute top-[-20%] left-1/2 size-[720px] -translate-x-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_oklab,var(--accent)_22%,transparent),transparent_62%)] blur-2xl" />
      <div className="relative w-full max-w-[380px]">{children}</div>
      <p className="relative mt-6 flex items-center gap-1.5 text-[12px] text-ink-3">
        <Lock className="size-3" />
        {APP_NAME} fait partie de Postmelo · connexion chiffrée
      </p>
    </div>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex size-11 items-center justify-center rounded-[14px] border border-line bg-surface shadow-soft">
        <Logo className="size-7" />
      </span>
      <span className="text-[16px] font-semibold tracking-[-0.01em]">{APP_NAME}</span>
    </div>
  );
}

function Problem({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="mt-4 rounded-xl border border-danger/25 bg-danger/[0.07] px-3 py-2 text-[12.5px] leading-snug text-danger">
      {children}
    </p>
  );
}
