"use client";

import { useEffect, useState } from "react";
import { Images, X } from "lucide-react";
import { projectsApi } from "@/lib/api";

type Reference = { title?: string; screens: { name?: string; html: string; device?: string }[] };

function documentFor(html: string) {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">${html}</body></html>`;
}

export function DesignReference({ projectId }: { projectId: string | null }) {
  const [reference, setReference] = useState<Reference | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (projectId) projectsApi.fileContent(projectId, '.design/reference.json').then((file) => {
      if (!file.content) return;
      const data = JSON.parse(file.content);
      if (!cancelled && Array.isArray(data.screens) && data.screens.some((screen: { html?: unknown }) => typeof screen.html === 'string')) setReference(data);
    }).catch(() => { /* Projects without a design reference do not show this card. */ });
    return () => { cancelled = true; };
  }, [projectId]);
  if (!reference) return null;
  const first = reference.screens.find((screen) => typeof screen.html === 'string');
  if (!first) return null;
  const width = first.device === 'desktop' ? 1280 : 390;
  const scale = first.device === 'desktop' ? 0.058 : 0.19;
  return <>
    <button type="button" onClick={() => setOpen(true)} className="mx-5 mb-2 flex shrink-0 items-center gap-3 rounded-xl border border-white/10 bg-white/[.04] p-2 text-left transition hover:bg-white/[.08]" aria-label="View original design reference">
      <span className="relative h-14 w-[74px] shrink-0 overflow-hidden rounded-md bg-white"><iframe title="Original design thumbnail" sandbox="" tabIndex={-1} srcDoc={documentFor(first.html)} style={{ width, height: 720, transform: `scale(${scale})`, transformOrigin: 'top left', pointerEvents: 'none' }} className="border-0" /></span>
      <span className="min-w-0"><span className="flex items-center gap-1.5 text-xs font-medium text-white/80"><Images size={14} /> Original design</span><span className="mt-1 block truncate text-xs text-white/40">{reference.title || 'Design reference'} · {reference.screens.length} screens</span></span>
    </button>
    {open && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4" role="dialog" aria-modal="true" aria-label="Original design reference" onClick={() => setOpen(false)}>
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#1b1c1e] text-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-4"><div><h2 className="text-sm font-semibold">Original design</h2><p className="mt-1 text-xs text-white/45">{reference.title || 'Design reference'}</p></div><button type="button" onClick={() => setOpen(false)} aria-label="Close original design" className="rounded-lg p-2 text-white/60 hover:bg-white/10 hover:text-white"><X size={18} /></button></header>
        <div className="flex gap-5 overflow-auto bg-[#dedfdd] p-6">{reference.screens.filter((screen) => typeof screen.html === 'string').map((screen, index) => { const desktop = screen.device === 'desktop'; return <div key={`${screen.name}-${index}`} className="shrink-0"><p className="mb-2 text-xs text-[#555]">{screen.name || `Screen ${index + 1}`}</p><div className={`h-[420px] overflow-hidden rounded-lg bg-white shadow-lg ${desktop ? 'w-[640px]' : 'w-[234px]'}`}><iframe title={screen.name || `Screen ${index + 1}`} sandbox="" srcDoc={documentFor(screen.html)} style={{ width: desktop ? 1280 : 390, height: 700, transform: `scale(${desktop ? 0.5 : 0.6})`, transformOrigin: 'top left', pointerEvents: 'none' }} className="border-0" /></div></div>; })}</div>
      </div>
    </div>}
  </>;
}
