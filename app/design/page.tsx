"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, ArrowUp, GripVertical, LoaderCircle, MonitorSmartphone, Plus, Sparkles } from "lucide-react";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { apiClient } from "@/lib/api";

type Screen = { id: string; name: string; html: string; device?: "mobile" | "desktop" };
type Design = { title: string; screens: Screen[]; billingWarning?: boolean; partial?: boolean };
type Message = { role: "user" | "assistant"; text: string };
type SavedProject = { id: string; name: string; updatedAt: string };
const storageKey = "sizzer.design-studio.screens.v1";
const examples = ["A food delivery app with home, restaurant, and checkout screens", "A calm mobile banking app for freelancers", "A travel booking app for weekend escapes"];

// Generated documents are isolated in a sandbox and may not make network requests.
function isolatedDocument(html: string) {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">${html}</body></html>`;
}

function Studio() {
  const router = useRouter();
  const [design, setDesign] = useState<Design | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projects, setProjects] = useState<SavedProject[]>([]);
  const [saving, setSaving] = useState(false);
  const [sendingToBuilder, setSendingToBuilder] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const lastSaved = useRef("");
  const generation = useRef(0);
  const saveInFlight = useRef(false);
  const refreshProjects = () => apiClient.get<{ projects: SavedProject[] }>("/design/projects").then((r) => setProjects(r.data.projects)).catch(() => setError("Could not load saved designs."));
  useEffect(() => {
    try { const saved = localStorage.getItem(storageKey); if (saved) { const parsed = JSON.parse(saved); if (Array.isArray(parsed.design?.screens)) { setDesign(parsed.design); setMessages(Array.isArray(parsed.messages) ? parsed.messages : []); setProjectId(typeof parsed.projectId === "string" ? parsed.projectId : null); } } } catch { /* Ignore invalid drafts. */ }
    void refreshProjects();
    setReady(true);
  }, []);
  useEffect(() => { if (ready && design) localStorage.setItem(storageKey, JSON.stringify({ design, messages, projectId })); }, [design, messages, projectId, ready]);
  useEffect(() => {
    if (!ready || loading || !design?.screens.length || saveError || saving) return;
    const snapshot = JSON.stringify({ design, messages });
    if (snapshot === lastSaved.current) return;
    const currentGeneration = generation.current;
    const timer = window.setTimeout(async () => {
      if (saveInFlight.current) return;
      saveInFlight.current = true; setSaving(true);
      try {
        const response = projectId
          ? await apiClient.put<{ id: string }>(`/design/projects/${projectId}`, { design, messages })
          : await apiClient.post<{ id: string }>("/design/projects", { design, messages });
        if (currentGeneration !== generation.current) return;
        lastSaved.current = snapshot;
        setProjectId(response.data.id);
        void refreshProjects();
      } catch { if (currentGeneration === generation.current) setSaveError(true); }
      finally { saveInFlight.current = false; setSaving(false); }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [design, messages, projectId, ready, loading, saveError, saving]);

  async function openDesign(id: string) {
    if (loading || saving) return;
    try {
      const result = await apiClient.get<{ id: string; design: Design; messages: Message[] }>(`/design/projects/${id}`);
      generation.current++; lastSaved.current = JSON.stringify({ design: result.data.design, messages: result.data.messages });
      setDesign(result.data.design); setMessages(result.data.messages); setProjectId(id); setSelected(null); setSaveError(false);
    } catch { setError("Could not open this design. Please try again."); }
  }

  async function generate(event: React.FormEvent) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || loading) return;
    setLoading(true); setProgress("Planning your screens..."); setError(""); setMessages((current) => [...current, { role: "user", text }]); setPrompt("");
    try {
      const token = localStorage.getItem("forge_token");
      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001"}/design/generate`, {
        method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ prompt: text, screens: design?.screens }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || `Could not start generation (${response.status}).`);
      }
      if (!response.body) throw new Error("The server did not provide a generation stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let completed = false;
      const handle = (line: string) => {
        if (!line.trim()) return;
        const event = JSON.parse(line);
        if (event.type === "status") setProgress(event.message);
        if (event.type === "screen") {
          setProgress(`Screen ${event.index + 1} ready. Creating the next screen...`);
          setDesign((current) => event.index === 0 ? { title: design?.title || "Your design", screens: [event.screen] } : { title: current?.title || "Your design", screens: [...(current?.screens || []), event.screen] });
        }
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "complete") {
          const result = event.design as Design;
          completed = true; setDesign(result); setSelected(null);
          setMessages((current) => [...current, { role: "assistant", text: result.partial ? `Created ${result.screens.length} complete screen${result.screens.length === 1 ? "" : "s"}. The response stopped before the remaining screens were finished; ask for another screen to continue.` : `Created ${result.screens.length} screens. Tell me what you would like to change.` }]);
          if (result.billingWarning) setError("Screens created, but AI usage could not be recorded. Please contact support.");
        }
      };
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split("\n"); buffer = lines.pop() || "";
        for (const line of lines) handle(line);
        if (done) { if (buffer.trim()) handle(buffer); break; }
      }
      if (!completed) throw new Error("Generation stopped before completion");
    } catch (cause) {
      if (design) setDesign(design);
      setError(cause instanceof Error ? cause.message : "Could not generate screens. Please try again.");
      setPrompt(text);
    }
    finally { setLoading(false); setProgress(""); }
  }
  function newDesign() { generation.current++; lastSaved.current = ""; setProjectId(null); setDesign(null); setMessages([]); setSelected(null); setPrompt(""); setSaveError(false); localStorage.removeItem(storageKey); }
  async function buildFromDesign() {
    if (!design?.screens.length || loading || sendingToBuilder) return;
    setSendingToBuilder(true); setError("");
    try {
      const response = await apiClient.post<{ project: { id: string } }>("/design/build-project", { design });
      sessionStorage.setItem("sizzer.designHandoff", response.data.project.id);
      router.push("/dashboard");
    } catch { setError("Could not send the design to the builder. Please try again."); setSendingToBuilder(false); }
  }
  function moveScreen(id: string, targetIndex: number) {
    setDesign((current) => {
      if (!current) return current;
      const from = current.screens.findIndex((screen) => screen.id === id);
      if (from < 0 || targetIndex < 0 || targetIndex >= current.screens.length || from === targetIndex) return current;
      const screens = [...current.screens];
      const [item] = screens.splice(from, 1);
      screens.splice(targetIndex, 0, item);
      return { ...current, screens };
    });
  }

  return <main className="flex h-dvh flex-col overflow-hidden bg-[#e5e6e5] text-[#242624] md:flex-row">
    <aside className="flex max-h-[44dvh] w-full shrink-0 flex-col border-b border-white/10 bg-[#222323] text-white md:max-h-none md:w-[340px] md:border-b-0 md:border-r">
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-white/10 px-5"><Link href="/dashboard" aria-label="Back to dashboard" className="text-white/60 hover:text-white"><ArrowLeft size={19} /></Link><div className="min-w-0 flex-1"><div className="text-sm font-semibold">Design Studio</div><div className="truncate text-xs text-white/45">{design?.title || "New design"}</div></div><button type="button" onClick={newDesign} disabled={loading || saving} aria-label="New design" className="rounded-lg p-2 text-white/60 hover:bg-white/10 disabled:opacity-30"><Plus size={19} /></button></header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-6">{projects.length > 0 && <div><p className="mb-2 text-xs text-white/45">Saved designs</p><div className="space-y-1">{projects.map((project) => <button key={project.id} type="button" onClick={() => void openDesign(project.id)} disabled={loading || saving} className={`block w-full truncate rounded-lg px-3 py-2 text-left text-sm hover:bg-white/10 disabled:opacity-40 ${projectId === project.id ? "bg-white/10 text-white" : "text-white/60"}`}>{project.name}</button>)}</div></div>}<div className="rounded-2xl bg-white/[.07] p-4 text-sm leading-6 text-white/80">Describe your app or website. I’ll create UI screens for you to explore on the canvas.</div>{messages.map((message, index) => <div key={index} className={`rounded-2xl p-4 text-sm leading-6 ${message.role === "user" ? "ml-5 bg-white/10 text-white" : "mr-5 text-white/65"}`}>{message.text}</div>)}{loading && <p aria-live="polite" className="text-sm text-white/45">{progress}</p>}</div>
      <form onSubmit={generate} className="m-4 shrink-0 rounded-2xl border border-white/15 bg-[#292a2a] p-3"><label htmlFor="design-prompt" className="sr-only">Describe your design</label><textarea id="design-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} placeholder={design ? "Ask for changes..." : "Describe the app you want to design..."} className="w-full resize-none bg-transparent p-1 text-sm text-white outline-none placeholder:text-white/40" /><div className="flex items-center justify-between"><span className="text-xs text-white/35">{design ? "Describe a design change" : "Generate UI screens"}</span><button disabled={!prompt.trim() || loading} aria-label="Generate screens" className="grid h-9 w-9 place-items-center rounded-full bg-white text-[#222] disabled:opacity-40">{loading ? <LoaderCircle size={17} className="animate-spin" /> : <ArrowUp size={17} />}</button></div>{error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}</form>
    </aside>
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-black/5 px-4 sm:px-6"><div className="min-w-0 truncate"><span className="text-sm font-medium text-[#555c56]">{design?.title || "Your canvas"}</span><span className="ml-3 hidden text-xs text-[#939a94] sm:inline">{design ? saving ? "Saving..." : saveError ? "Not saved to account" : projectId && JSON.stringify({ design, messages }) === lastSaved.current ? "Saved to your account" : "Changes pending" : "UI design studio"}</span>{saveError && <button type="button" onClick={() => setSaveError(false)} className="ml-2 text-xs underline">Retry save</button>}</div><div className="flex shrink-0 items-center gap-4"><span className="hidden items-center gap-2 text-xs text-[#818a82] lg:flex"><MonitorSmartphone size={16} /> {loading ? "Designing..." : "Screen designs"}</span>{design && <button type="button" onClick={() => void buildFromDesign()} disabled={loading || sendingToBuilder} className="rounded-lg bg-[#283d32] px-4 py-2 text-sm font-medium text-white hover:bg-[#3b5847] disabled:opacity-40">{sendingToBuilder ? "Opening builder..." : "Build this design"}</button>}</div></header>
      {!design && !loading ? <div className="flex flex-1 flex-col items-center justify-center px-6 text-center"><div className="grid h-14 w-14 place-items-center rounded-2xl bg-white text-[#68816d] shadow-sm"><Sparkles size={24} /></div><h1 className="mt-5 text-2xl font-semibold tracking-tight">Bring your idea to the canvas</h1><p className="mt-2 max-w-sm text-sm leading-6 text-[#777e78]">Describe your product and generate a set of visual interface screens.</p><div className="mt-6 flex max-w-xl flex-wrap justify-center gap-2">{examples.map((example) => <button key={example} type="button" onClick={() => setPrompt(example)} className="rounded-full border border-[#cfd4cf] bg-white/50 px-4 py-2 text-xs text-[#606b61] hover:bg-white">{example}</button>)}</div></div> : <div className="flex min-h-0 flex-1 items-start gap-12 overflow-auto px-10 py-12">{design?.screens.map((screen, index) => <div key={screen.id} className={`shrink-0 ${screen.device === "desktop" ? "w-[768px]" : "w-[390px]"} ${dragged === screen.id ? "opacity-50" : ""}`} onDragOver={(event) => { if (dragged) event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); if (dragged) moveScreen(dragged, index); setDragged(null); }}><div className="mb-3 flex min-h-8 items-center gap-2 text-sm text-[#737a73]"><button type="button" draggable onDragStart={(event) => { setDragged(screen.id); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", screen.id); }} onDragEnd={() => setDragged(null)} aria-label={`Drag ${screen.name} to reorder`} title="Drag to reorder" className="cursor-grab rounded p-1 hover:bg-white/60 active:cursor-grabbing"><GripVertical size={17} /></button><span className="text-xs text-[#a1a7a1]">{String(index + 1).padStart(2, "0")}</span><button type="button" onClick={() => setSelected(screen.id)} className={`min-w-0 flex-1 truncate text-left ${selected === screen.id ? "font-semibold text-[#28372e]" : "hover:text-[#28372e]"}`}>{screen.name}</button><button type="button" onClick={() => moveScreen(screen.id, index - 1)} disabled={index === 0 || loading} aria-label={`Move ${screen.name} left`} className="rounded p-1 hover:bg-white/60 disabled:opacity-25"><ArrowLeft size={15} /></button><button type="button" onClick={() => moveScreen(screen.id, index + 1)} disabled={index === design.screens.length - 1 || loading} aria-label={`Move ${screen.name} right`} className="rounded p-1 hover:bg-white/60 disabled:opacity-25"><ArrowRight size={15} /></button></div><div className={`relative h-[700px] overflow-hidden rounded-lg bg-white shadow-[0_10px_30px_rgba(0,0,0,.08)] ${selected === screen.id ? "ring-2 ring-blue-500" : ""}`}><iframe title={screen.name} sandbox="" srcDoc={isolatedDocument(screen.html)} className={screen.device === "desktop" ? "h-[1167px] w-[1280px] origin-top-left scale-[0.6] border-0" : "h-full w-full border-0"} />{dragged && <div className="absolute inset-0" />}</div></div>)}{loading && <div className="w-[390px] shrink-0"><div className="mb-3 text-sm text-[#737a73]" aria-live="polite">{progress}</div><div className="flex h-[700px] flex-col gap-5 rounded-lg bg-white/70 p-8 shadow-sm motion-safe:animate-pulse"><div className="h-4 w-1/3 rounded bg-[#dfe4df]" /><div className="mt-10 h-8 w-3/4 rounded bg-[#dfe4df]" /><div className="h-4 w-2/3 rounded bg-[#e8ebe8]" /><div className="mt-8 h-44 rounded-xl bg-[#e8ebe8]" /><div className="h-16 rounded-xl bg-[#e8ebe8]" /><div className="h-16 rounded-xl bg-[#e8ebe8]" /></div></div>}</div>}
    </section>
  </main>;
}
export default function DesignPage() { return <AuthGuard><Studio /></AuthGuard>; }
